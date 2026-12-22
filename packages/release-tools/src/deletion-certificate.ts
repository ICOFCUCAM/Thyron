import { canonicalHash, isObject, isTimestamp, tryParseJson } from './canonical';
import type { Signer } from './signer';
import { signPayloadWith, verifySignature, type SignatureEnvelope, type TrustedKeys } from './keys';

/**
 * Signed deletion certificates (NFR-PO-04; specification 22 §9). The API
 * issues the certificate of a customer's deletion after exit as canonical
 * JSON with its SHA-256 (GET /global/tenant-deletions/{id}/certificate);
 * THYRON staff sign it here, offline, with a key trusted for the `deletion`
 * purpose, and give the customer the signed file. Anyone holding THYRON's
 * trusted-keys file can then check it without reaching THYRON. Signing is
 * deliberately not an API: the signing key never sits with the platform.
 */
export const DELETION_CERTIFICATE_FORMAT = 'thyron.deletion-certificate/1';
export const DELETION_CERTIFICATE_FILE_FORMAT = 'thyron.deletion-certificate-file/1';
const TABLE_DISPOSITIONS = ['delete', 'retain', 'anonymise', 'partial'];
const OBJECT_STATES = ['absent', 'retained_under_object_lock', 'awaiting_lifecycle_expiry', 'object_legal_hold'];
const KEY_OUTCOMES = ['scheduled_for_destruction', 'destroyed', 'not_applicable'];
const SHA = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface DeletionCertificateFile {
  format: typeof DELETION_CERTIFICATE_FILE_FORMAT;
  certificate: Record<string, unknown>;
  /** SHA-256 of the certificate's canonical JSON: the hash the platform recorded. */
  certificate_sha256: string;
  signature: SignatureEnvelope;
}

const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** Structural checks of a deletion certificate. Returns the problems found. */
export function checkDeletionCertificate(input: unknown): string[] {
  if (!isObject(input)) return ['the certificate is not a JSON object'];
  const c = input;
  const p: string[] = [];
  if (c.format !== DELETION_CERTIFICATE_FORMAT) p.push(`the certificate format must be ${DELETION_CERTIFICATE_FORMAT}`);
  for (const k of ['deletion_id', 'tenant_id', 'issued_by'] as const) if (typeof c[k] !== 'string' || !UUID.test(c[k] as string)) p.push(`${k} must be a UUID`);
  if (!isTimestamp(c.issued_at)) p.push('issued_at must be a UTC timestamp');
  if (!isObject(c.execution) || !isTimestamp(c.execution.executed_at)) p.push('execution.executed_at must be a UTC timestamp');
  if (!isObject(c.key_destruction) || !KEY_OUTCOMES.includes(c.key_destruction.outcome as string))
    p.push(`key_destruction.outcome must be ${KEY_OUTCOMES.join(', ')} (the key step is recorded before a certificate is issued)`);
  if (!Array.isArray(c.legal_holds)) p.push('legal_holds must be a list');
  if (!Array.isArray(c.tables) || c.tables.length === 0) p.push('tables must be a non-empty list');
  else c.tables.forEach((t: unknown, i: number) => {
    const at = `tables[${i}]`;
    if (!isObject(t)) { p.push(`${at} is not an object`); return; }
    if (typeof t.table !== 'string') p.push(`${at}: table is required`);
    if (!TABLE_DISPOSITIONS.includes(t.disposition as string)) p.push(`${at}: disposition must be ${TABLE_DISPOSITIONS.join(', ')}`);
    if (!['rows_before', 'rows_after', 'deleted_rows', 'anonymised_rows'].every((k) => count(t[k]))) p.push(`${at}: row counts must be whole numbers`);
    else if (t.disposition === 'delete' && t.rows_after !== 0) p.push(`${at}: a deleted table must hold no rows after deletion`);
  });
  if (!Array.isArray(c.objects)) p.push('objects must be a list');
  else c.objects.forEach((o: unknown, i: number) => {
    const at = `objects[${i}]`;
    if (!isObject(o)) { p.push(`${at} is not an object`); return; }
    if (typeof o.sha256 !== 'string' || !SHA.test(o.sha256)) p.push(`${at}: sha256 must be a SHA-256`);
    if (!OBJECT_STATES.includes(o.state as string)) p.push(`${at}: state must be ${OBJECT_STATES.join(', ')}`);
    if (o.state === 'retained_under_object_lock' && !isTimestamp(o.retain_until)) p.push(`${at}: an object retained under object lock gives its retain_until`);
  });
  return p;
}

/**
 * Signs a certificate. `input` is the certificate, or the API's answer
 * (`{ certificate, certificate_sha256 }`, optionally in its `data`
 * envelope), whose hash must match. Throws when it breaks the rules.
 */
export async function signDeletionCertificate(input: unknown, signer: Signer, signedAt: Date = new Date()): Promise<DeletionCertificateFile> {
  const v = isObject(input) && isObject(input.data) ? input.data : input;
  const cert = isObject(v) && isObject(v.certificate) ? v.certificate : v;
  const problems = checkDeletionCertificate(cert);
  if (problems.length) throw new Error(`the deletion certificate cannot be signed: ${problems.join('; ')}`);
  const hash = canonicalHash(cert);
  if (isObject(v) && v.certificate_sha256 !== undefined && v.certificate_sha256 !== hash)
    throw new Error(`the certificate does not match the hash the platform recorded (${String(v.certificate_sha256)}; its own is ${hash})`);
  return { format: DELETION_CERTIFICATE_FILE_FORMAT, certificate: cert as Record<string, unknown>, certificate_sha256: hash,
    signature: await signPayloadWith(hash, 'deletion', signer, signedAt) };
}

export interface DeletionCertificateCheck {
  valid: boolean;
  problems: string[];
  certificate?: Record<string, unknown>;
  certificateSha256?: string;
  keyId?: string;
}

/** Verifies a signed deletion certificate offline. Never throws. */
export function verifyDeletionCertificate(file: unknown, trusted: TrustedKeys): DeletionCertificateCheck {
  try {
    const f = typeof file === 'string' ? tryParseJson(file) : file;
    if (!isObject(f)) return { valid: false, problems: ['the certificate file is not a JSON object'] };
    if (f.format !== DELETION_CERTIFICATE_FILE_FORMAT) return { valid: false, problems: [`the certificate file format must be ${DELETION_CERTIFICATE_FILE_FORMAT}`] };
    const problems = checkDeletionCertificate(f.certificate);
    if (problems.length) return { valid: false, problems };
    const hash = canonicalHash(f.certificate);
    if (f.certificate_sha256 !== hash) problems.push('certificate_sha256 does not match the certificate: it was altered');
    const sig = verifySignature(f.signature, hash, 'deletion', trusted);
    problems.push(...sig.problems);
    return problems.length ? { valid: false, problems, keyId: sig.keyId }
      : { valid: true, problems, certificate: f.certificate as Record<string, unknown>, certificateSha256: hash, keyId: sig.keyId };
  } catch (e) {
    return { valid: false, problems: [`the certificate could not be checked: ${(e as Error).message}`] };
  }
}
