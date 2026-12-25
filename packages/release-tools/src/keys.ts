import type { Signer } from './signer';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { canonicalJson, isObject, isTimestamp, sha256Hex } from './canonical';

/**
 * Ed25519 keys, trusted-key lists and detached signatures.
 *
 * A key is identified by its fingerprint: `ed25519:` and the first 32 hex
 * characters of the SHA-256 of the raw 32-byte public key. The trusted-keys
 * file is the customer's root of trust, installed through a controlled
 * channel; each key lists the purposes it may sign (`release`, `licence`) and
 * the window in which its signatures are accepted, which is how keys rotate.
 */

/** model_pack (M14): a signed model pack manifest, approving which model a self-hosted inference server runs. */
/** `deletion`: signed deletion certificates after a customer's exit (NFR-PO-04). */
/** `image` (M15): a signed image attestation, binding each container image digest of a release to its SBOM and build provenance. */
export type Purpose = 'release' | 'licence' | 'revocation' | 'model_pack' | 'deletion' | 'image';
export const PURPOSES: readonly Purpose[] = ['release', 'licence', 'revocation', 'model_pack', 'deletion', 'image'];

export const TRUSTED_KEYS_FORMAT = 'thyron.trusted-keys/1';
export const SIGNATURE_FORMAT = 'thyron.signature/1';

export interface TrustedKey {
  key_id: string;
  /** SPKI PEM of the Ed25519 public key. */
  public_key: string;
  purposes: Purpose[];
  /** Signatures dated before this are refused. */
  valid_from: string;
  /** Signatures dated at or after this are refused; null while the key is current. */
  valid_until: string | null;
  /** A revoked key is refused for every signature, whatever its date (use it when a key is compromised). */
  revoked?: boolean;
  comment?: string;
}

export interface TrustedKeys {
  format: typeof TRUSTED_KEYS_FORMAT;
  keys: TrustedKey[];
}

/** A detached signature. `signature` is Ed25519 over the canonical JSON of every other field. */
export interface SignatureEnvelope {
  format: typeof SIGNATURE_FORMAT;
  algorithm: 'ed25519';
  purpose: Purpose;
  key_id: string;
  signed_at: string;
  /** SHA-256 of the canonical JSON of the signed document. */
  payload_sha256: string;
  signature: string;
}

export function rawPublicKey(key: KeyObject): Buffer {
  const der = key.export({ format: 'der', type: 'spki' });
  return der.subarray(der.length - 32);
}

export function keyIdOf(publicKey: KeyObject): string {
  return `ed25519:${sha256Hex(rawPublicKey(publicKey)).slice(0, 32)}`;
}

export interface GeneratedKeyPair {
  keyId: string;
  publicKeyPem: string;
  privateKeyPem: string;
}

export function generateSigningKey(): GeneratedKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    keyId: keyIdOf(publicKey),
    publicKeyPem: publicKey.export({ format: 'pem', type: 'spki' }).toString(),
    privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  };
}

export function loadPrivateKey(pem: string): KeyObject {
  const k = createPrivateKey(pem);
  if (k.asymmetricKeyType !== 'ed25519') throw new Error('the signing key must be an Ed25519 private key');
  return k;
}

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const OID_ED25519 = Buffer.from('06032b6570', 'hex'); // 1.3.101.112 (RFC 8410)
const OID_EDWARDS25519 = Buffer.from('06092b06010401da470f01', 'hex'); // 1.3.6.1.4.1.11591.15.1 (PKCS#11 CKK_EC_EDWARDS)

/**
 * Reads an Ed25519 public key as an HSM's tools write it. The standard form is
 * PEM (SubjectPublicKeyInfo with the RFC 8410 identifier). PKCS#11 tools may
 * also write DER, a SubjectPublicKeyInfo of the generic EC type whose curve is
 * Ed25519 or edwards25519, or the bare point (an OCTET STRING of 32 bytes);
 * these are the same key, rebuilt in the standard form. Throws on anything else.
 */
export function ed25519PublicKeyFrom(input: Buffer | string): KeyObject {
  const bytes = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  const text = bytes.toString('utf8');
  let der = bytes;
  if (text.includes('-----BEGIN')) {
    try {
      const k = createPublicKey(text);
      if (k.asymmetricKeyType === 'ed25519') return k;
    } catch { /* not a key Node reads as PEM: look at its bytes */ }
    const body = /-----BEGIN [A-Z0-9 ]+-----([\s\S]*?)-----END [A-Z0-9 ]+-----/.exec(text);
    if (!body) throw new Error('not a public key');
    der = Buffer.from(body[1].replace(/\s+/g, ''), 'base64');
  }
  try {
    const k = createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (k.asymmetricKeyType === 'ed25519') return k;
  } catch { /* not a SubjectPublicKeyInfo Node knows */ }
  let point: Buffer | null = null;
  if (der.length === 34 && der[0] === 0x04 && der[1] === 0x20) {
    point = der.subarray(2);
  } else if (der.includes(OID_ED25519) || der.includes(OID_EDWARDS25519)) {
    const ends = (prefix: string) => {
      const pre = Buffer.from(prefix, 'hex');
      const at = der.length - 32 - pre.length;
      return at >= 0 && der.subarray(at, der.length - 32).equals(pre);
    };
    // The key as a BIT STRING of 32 bytes, or a BIT STRING holding the OCTET STRING of the point.
    if (ends('032100') || ends('0323000420')) point = der.subarray(der.length - 32);
  }
  if (!point) throw new Error('not an Ed25519 public key');
  return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, point]), format: 'der', type: 'spki' });
}

function loadPublicKey(pem: string): KeyObject | null {
  try {
    const k = createPublicKey(pem);
    return k.asymmetricKeyType === 'ed25519' ? k : null;
  } catch {
    return null;
  }
}

/** Parses and checks a trusted-keys document. Never throws. */
export function parseTrustedKeys(input: unknown): { keys: TrustedKeys } | { errors: string[] } {
  const errors: string[] = [];
  if (!isObject(input)) return { errors: ['the trusted-keys file is not a JSON object'] };
  if (input.format !== TRUSTED_KEYS_FORMAT) errors.push(`the trusted-keys file format must be ${TRUSTED_KEYS_FORMAT}`);
  if (!Array.isArray(input.keys)) return { errors: [...errors, 'the trusted-keys file has no keys list'] };
  const seen = new Set<string>();
  input.keys.forEach((k, i) => {
    const at = `trusted key ${i + 1}`;
    if (!isObject(k)) { errors.push(`${at} is not an object`); return; }
    if (typeof k.key_id !== 'string') errors.push(`${at} has no key_id`);
    else if (seen.has(k.key_id)) errors.push(`${at}: key_id ${k.key_id} is listed twice`);
    else seen.add(k.key_id);
    const pub = typeof k.public_key === 'string' ? loadPublicKey(k.public_key) : null;
    if (!pub) errors.push(`${at} has no valid Ed25519 public_key`);
    else if (typeof k.key_id === 'string' && keyIdOf(pub) !== k.key_id) errors.push(`${at}: key_id ${k.key_id} is not the fingerprint of its public key`);
    if (!Array.isArray(k.purposes) || k.purposes.length === 0 || !k.purposes.every((p) => PURPOSES.includes(p as Purpose)))
      errors.push(`${at}: purposes must be a non-empty list of ${PURPOSES.join(', ')}`);
    if (!isTimestamp(k.valid_from)) errors.push(`${at}: valid_from must be a UTC timestamp`);
    if (k.valid_until !== null && !isTimestamp(k.valid_until)) errors.push(`${at}: valid_until must be a UTC timestamp or null`);
    if (isTimestamp(k.valid_from) && isTimestamp(k.valid_until) && Date.parse(k.valid_until) <= Date.parse(k.valid_from))
      errors.push(`${at}: valid_until must be after valid_from`);
    if (k.revoked !== undefined && typeof k.revoked !== 'boolean') errors.push(`${at}: revoked must be true or false`);
  });
  return errors.length ? { errors } : { keys: input as unknown as TrustedKeys };
}

const signedFields = (e: Omit<SignatureEnvelope, 'signature'>) => Buffer.from(canonicalJson({
  format: e.format, algorithm: e.algorithm, purpose: e.purpose, key_id: e.key_id, signed_at: e.signed_at, payload_sha256: e.payload_sha256,
}), 'utf8');

/** Signs the SHA-256 of a document's canonical JSON for one purpose. */
export function signPayload(payloadSha256: string, purpose: Purpose, privateKey: KeyObject, signedAt: Date = new Date()): SignatureEnvelope {
  const keyId = keyIdOf(createPublicKey(privateKey));
  const body = { format: SIGNATURE_FORMAT as typeof SIGNATURE_FORMAT, algorithm: 'ed25519' as const, purpose, key_id: keyId, signed_at: signedAt.toISOString(), payload_sha256: payloadSha256 };
  return { ...body, signature: sign(null, signedFields(body), privateKey).toString('base64') };
}

/** Signs with a Signer (an HSM, a key service, or a key file in development). */
export async function signPayloadWith(payloadSha256: string, purpose: Purpose, signer: Signer, signedAt: Date = new Date()): Promise<SignatureEnvelope> {
  const body = { format: SIGNATURE_FORMAT as typeof SIGNATURE_FORMAT, algorithm: 'ed25519' as const, purpose, key_id: keyIdOf(signer.publicKey), signed_at: signedAt.toISOString(), payload_sha256: payloadSha256 };
  return { ...body, signature: (await signer.sign(signedFields(body))).toString('base64') };
}

export interface SignatureCheck {
  valid: boolean;
  problems: string[];
  keyId?: string;
  signedAt?: string;
}

/**
 * Checks a signature envelope against the trusted keys: its shape, that it
 * covers this payload and purpose, that the key is trusted for the purpose,
 * not revoked and was valid when the signature was made, and the Ed25519
 * signature itself. Never throws.
 */
export function verifySignature(envelope: unknown, payloadSha256: string, purpose: Purpose, trusted: TrustedKeys): SignatureCheck {
  const problems: string[] = [];
  if (!isObject(envelope)) return { valid: false, problems: ['the signature is not a JSON object'] };
  const e = envelope;
  if (e.format !== SIGNATURE_FORMAT) problems.push(`the signature format must be ${SIGNATURE_FORMAT}`);
  if (e.algorithm !== 'ed25519') problems.push('the signature algorithm must be ed25519');
  if (typeof e.key_id !== 'string') problems.push('the signature names no key');
  if (!isTimestamp(e.signed_at)) problems.push('the signature has no valid signed_at timestamp');
  if (typeof e.signature !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(e.signature)) problems.push('the signature value is missing or not base64');
  if (e.purpose !== purpose) problems.push(`the signature is for ${String(e.purpose)}, not ${purpose}`);
  if (e.payload_sha256 !== payloadSha256) problems.push('the signature does not cover this document (its hash differs)');
  if (problems.length) return { valid: false, problems, keyId: typeof e.key_id === 'string' ? e.key_id : undefined };

  const keyId = e.key_id as string;
  const signedAt = e.signed_at as string;
  const key = trusted.keys.find((k) => k.key_id === keyId);
  if (!key) return { valid: false, problems: [`key ${keyId} is not in the trusted keys`], keyId, signedAt };
  if (key.revoked) problems.push(`key ${keyId} is revoked`);
  if (!key.purposes.includes(purpose)) problems.push(`key ${keyId} is not trusted to sign ${purpose} documents`);
  const t = Date.parse(signedAt);
  if (t < Date.parse(key.valid_from)) problems.push(`key ${keyId} was not yet valid at ${signedAt}`);
  if (key.valid_until !== null && t >= Date.parse(key.valid_until)) problems.push(`key ${keyId} had expired by ${signedAt} (rotated out at ${key.valid_until})`);
  const pub = loadPublicKey(key.public_key);
  let ok = false;
  try {
    ok = !!pub && verify(null, signedFields(e as unknown as SignatureEnvelope), pub, Buffer.from(e.signature as string, 'base64'));
  } catch {
    ok = false;
  }
  if (!ok) problems.push(`the signature does not verify with key ${keyId}`);
  return { valid: problems.length === 0, problems, keyId, signedAt };
}
