import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { ed25519PublicKeyFrom, generateSigningKey, keyIdOf, parseTrustedKeys, signPayload, verifySignature } from '../src';
import { newKey, trust } from './helpers';

const HASH = 'a'.repeat(64);
const at = (s: string) => new Date(s);

describe('key ids', () => {
  it('are the fingerprint of the public key', () => {
    const k = newKey();
    expect(k.id).toMatch(/^ed25519:[0-9a-f]{32}$/);
    expect(keyIdOf(createPublicKey(k.pub))).toBe(k.id);
    expect(newKey().id).not.toBe(k.id);
  });
});

describe('trusted-keys file', () => {
  it('accepts a well-formed file', () => {
    expect(parseTrustedKeys(trust([{ key: newKey() }]))).toHaveProperty('keys');
  });
  it('rejects malformed input without throwing', () => {
    for (const bad of [null, 'x', 5, [], {}, { format: 'thyron.trusted-keys/1' }, { format: 'other', keys: [] }])
      expect(parseTrustedKeys(bad)).toHaveProperty('errors');
  });
  it('rejects a key id that is not the fingerprint of its key', () => {
    const t = trust([{ key: newKey() }]);
    t.keys[0]!.key_id = newKey().id;
    expect(parseTrustedKeys(t)).toEqual({ errors: [expect.stringContaining('is not the fingerprint')] });
  });
  it('rejects a non-Ed25519 key, bad purposes, bad windows and duplicates', () => {
    const k = newKey();
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'pem', type: 'spki' }).toString();
    const t = trust([{ key: k }, { key: k }]);
    t.keys.push({ ...t.keys[0]!, key_id: 'ed25519:x', public_key: rsa });
    t.keys[0]!.purposes = ['deploy' as never];
    t.keys[1]!.valid_until = '2019-01-01T00:00:00Z';
    const r = parseTrustedKeys(t) as { errors: string[] };
    expect(r.errors.join('\n')).toMatch(/purposes/);
    expect(r.errors.join('\n')).toMatch(/listed twice/);
    expect(r.errors.join('\n')).toMatch(/valid_until must be after valid_from/);
    expect(r.errors.join('\n')).toMatch(/no valid Ed25519 public_key/);
  });
});

describe('signatures', () => {
  const k = newKey();
  const t = trust([{ key: k }]);
  const sig = signPayload(HASH, 'release', k.priv, at('2026-06-01T00:00:00Z'));

  it('verify with the trusted key', () => {
    expect(verifySignature(sig, HASH, 'release', t)).toEqual({ valid: true, problems: [], keyId: k.id, signedAt: '2026-06-01T00:00:00.000Z' });
  });
  it('do not cover another document', () => {
    expect(verifySignature(sig, 'b'.repeat(64), 'release', t).problems).toEqual([expect.stringContaining('does not cover this document')]);
  });
  it('cannot be replayed for another purpose', () => {
    expect(verifySignature(sig, HASH, 'licence', t).problems).toEqual([expect.stringContaining('for release, not licence')]);
  });
  it('fail with an untrusted key', () => {
    const other = newKey();
    const s = signPayload(HASH, 'release', other.priv);
    expect(verifySignature(s, HASH, 'release', t).problems).toEqual([`key ${other.id} is not in the trusted keys`]);
  });
  it('fail when the key id is swapped for a trusted one', () => {
    const other = newKey();
    const s = { ...signPayload(HASH, 'release', other.priv), key_id: k.id };
    expect(verifySignature(s, HASH, 'release', t).problems).toEqual([`the signature does not verify with key ${k.id}`]);
  });
  it('fail when any signed field is changed', () => {
    for (const change of [{ signed_at: '2026-06-02T00:00:00.000Z' }, { signature: Buffer.alloc(64).toString('base64') }]) {
      expect(verifySignature({ ...sig, ...change }, HASH, 'release', t).valid).toBe(false);
    }
  });
  it('fail when the key may not sign this purpose', () => {
    const t2 = trust([{ key: k, purposes: ['licence'] }]);
    expect(verifySignature(sig, HASH, 'release', t2).problems).toEqual([`key ${k.id} is not trusted to sign release documents`]);
  });
  it('respect the validity window, so keys rotate', () => {
    const old = newKey(), cur = newKey();
    const rot = trust([{ key: old, until: '2026-07-01T00:00:00Z' }, { key: cur, from: '2026-07-01T00:00:00Z' }]);
    expect(verifySignature(signPayload(HASH, 'release', old.priv, at('2026-06-30T23:59:59Z')), HASH, 'release', rot).valid).toBe(true);
    expect(verifySignature(signPayload(HASH, 'release', old.priv, at('2026-07-01T00:00:00Z')), HASH, 'release', rot).problems).toEqual([expect.stringContaining('had expired')]);
    expect(verifySignature(signPayload(HASH, 'release', cur.priv, at('2026-06-30T00:00:00Z')), HASH, 'release', rot).problems).toEqual([expect.stringContaining('not yet valid')]);
    expect(verifySignature(signPayload(HASH, 'release', cur.priv, at('2026-07-02T00:00:00Z')), HASH, 'release', rot).valid).toBe(true);
  });
  it('fail for a revoked key whatever the date', () => {
    expect(verifySignature(sig, HASH, 'release', trust([{ key: k, revoked: true }])).problems).toEqual([`key ${k.id} is revoked`]);
  });
  it('report malformed envelopes without throwing', () => {
    for (const bad of [null, undefined, 'sig', 7, [], {}, { ...sig, signature: '!!!' }, { ...sig, signed_at: 'yesterday' }, { ...sig, algorithm: 'rsa' }, { ...sig, format: 'x' }])
      expect(verifySignature(bad, HASH, 'release', t).valid).toBe(false);
  });
});

describe('Ed25519 public keys as HSM tools write them', () => {
  const k = generateSigningKey();
  const std = createPublicKey(k.publicKeyPem);
  const der = std.export({ format: 'der', type: 'spki' });
  const point = der.subarray(der.length - 32);
  const id = keyIdOf(std);
  const pem = (b: Buffer) => `-----BEGIN PUBLIC KEY-----\n${b.toString('base64')}\n-----END PUBLIC KEY-----\n`;
  // SubjectPublicKeyInfo of the generic EC type (1.2.840.10045.2.1) with the curve as its parameter.
  const ecSpki = (curveOid: string, bitString: Buffer) => {
    const alg = Buffer.concat([Buffer.from('06072a8648ce3d0201', 'hex'), Buffer.from(curveOid, 'hex')]);
    const algSeq = Buffer.concat([Buffer.from([0x30, alg.length]), alg]);
    const bits = Buffer.concat([Buffer.from([0x03, bitString.length + 1, 0x00]), bitString]);
    const body = Buffer.concat([algSeq, bits]);
    return Buffer.concat([Buffer.from([0x30, body.length]), body]);
  };

  it('reads the standard PEM and DER as the same key', () => {
    expect(keyIdOf(ed25519PublicKeyFrom(k.publicKeyPem))).toBe(id);
    expect(keyIdOf(ed25519PublicKeyFrom(Buffer.from(der)))).toBe(id);
  });

  it('rebuilds the key from the PKCS#11 forms: edwards25519 or Ed25519 curve, point wrapped or not, PEM or DER, or the bare point', () => {
    const forms = [
      ecSpki('06092b06010401da470f01', point),
      ecSpki('06092b06010401da470f01', Buffer.concat([Buffer.from('0420', 'hex'), point])),
      ecSpki('06032b6570', point),
      Buffer.concat([Buffer.from('0420', 'hex'), point]),
    ];
    for (const f of forms) {
      expect(keyIdOf(ed25519PublicKeyFrom(f))).toBe(id);
      expect(keyIdOf(ed25519PublicKeyFrom(pem(f)))).toBe(id);
    }
  });

  it('refuses other keys and other bytes', () => {
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    expect(() => ed25519PublicKeyFrom(publicKey.export({ format: 'pem', type: 'spki' }).toString())).toThrow();
    expect(() => ed25519PublicKeyFrom(Buffer.from('not a key'))).toThrow();
    expect(() => ed25519PublicKeyFrom(point)).toThrow();
  });
});
