import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson, custodyRowHash, EXPORT_FORMAT, firstBrokenSeq, manifestHash, verifyPackage, type CustodyRow, type ExportPackage } from '../../src/intelligence/case-export';
import { FilesystemEvidenceStore, parseRef, sha256 } from '../../src/intelligence/evidence-store';
import { loadConfig } from '../../src/config/config';

// Milestone M9 part 2: court export manifests, custody hashes and the
// write-once evidence store (I-016; ADR-0033).
const TENANT = 'a0000000-0000-0000-0000-000000000000';
const EVIDENCE = 'a0000000-0000-0000-0000-0000000e1001';

function chain(n: number): CustodyRow[] {
  const rows: CustodyRow[] = [];
  let prev = '0'.repeat(64);
  for (let seq = 1; seq <= n; seq++) {
    const r = { seq, action: seq === 1 ? 'registered' : 'accessed', actor_id: '11111111-0000-0000-0000-000000000004', from_custodian: null,
      to_custodian: null, observed_sha256: 'a'.repeat(64), reason: `step ${seq}`, occurred_at: `2026-12-22T10:00:0${seq}.000000`, prev_hash: prev };
    const row = { ...r, row_hash: custodyRowHash(TENANT, EVIDENCE, r) };
    rows.push(row);
    prev = row.row_hash;
  }
  return rows;
}

describe('canonical manifests', () => {
  it('sorts keys at every level and leaves out whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: null, y: 'é' }], c: true } })).toBe('{"a":{"c":true,"d":[2,{"y":"é","z":null}]},"b":1}');
    expect(manifestHash({ b: 1, a: 2 })).toBe(manifestHash({ a: 2, b: 1 }));
    expect(() => canonicalJson({ x: 0.5 })).toThrow('integers only');
  });
});

describe('custody hashes', () => {
  it('match the database\'s formula, absent values left out', () => {
    const r = { seq: 1, action: 'registered', actor_id: 'u', from_custodian: null, to_custodian: 'v', observed_sha256: 'h', reason: 'why',
      occurred_at: '2026-12-22T10:00:00.000000', prev_hash: '0'.repeat(64) };
    expect(custodyRowHash('t', 'e', r)).toBe(sha256(`t|e|1|registered|u|v|h|why|2026-12-22T10:00:00.000000|${'0'.repeat(64)}`));
  });
  it('find the first broken row', () => {
    const rows = chain(4);
    expect(firstBrokenSeq(TENANT, EVIDENCE, rows)).toBeNull();
    expect(firstBrokenSeq(TENANT, EVIDENCE, rows.map((r) => (r.seq === 3 ? { ...r, reason: 'edited' } : r)))).toBe(3);
    expect(firstBrokenSeq(TENANT, EVIDENCE, rows.filter((r) => r.seq !== 2))).toBe(2);
  });
});

describe('package verification', () => {
  const file = Buffer.from('evidence bytes');
  const manifest = { format: EXPORT_FORMAT, tenant_id: TENANT, items: [{ evidence_id: EVIDENCE, sha256: sha256(file), file: `items/${EVIDENCE}`, custody: chain(3) }] };
  const pkg: ExportPackage = { format: EXPORT_FORMAT, manifest, manifest_sha256: manifestHash(manifest), files: { [`items/${EVIDENCE}`]: file.toString('base64') } };
  it('passes an untouched package', () => expect(verifyPackage(pkg)).toEqual([]));
  it('detects a changed file, a changed manifest and a missing file', () => {
    expect(verifyPackage({ ...pkg, files: { [`items/${EVIDENCE}`]: Buffer.from('other').toString('base64') } })).toEqual([`items/${EVIDENCE} does not match its hash`]);
    const m2 = structuredClone(manifest);
    m2.items[0].custody[0].reason = 'rewritten';
    expect(verifyPackage({ ...pkg, manifest: m2 })).toEqual(['the manifest does not match its hash', `the custody chain of ${EVIDENCE} breaks at 1`]);
    expect(verifyPackage({ ...pkg, files: {} })).toEqual([`items/${EVIDENCE} is missing`]);
  });
});

describe('write-once evidence store', () => {
  it('names objects by tenant and hash, makes them read-only and never overwrites them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'thyron-store-'));
    const store = new FilesystemEvidenceStore(dir);
    const a = await store.put(TENANT, Buffer.from('one'));
    expect(a).toEqual({ ref: `worm://evidence/${TENANT}/${sha256('one')}`, sha256: sha256('one'), size: 3, versionId: null, retainUntil: null, retentionMode: null, legalHold: false });
    expect(statSync(join(dir, TENANT, a.sha256)).mode & 0o777).toBe(0o400);
    expect(await store.put(TENANT, Buffer.from('one'))).toEqual(a);
    expect((await store.get(TENANT, a.ref))!.toString()).toBe('one');
    expect(await store.get('b0000000-0000-0000-0000-000000000000', a.ref)).toBeNull();
    expect(parseRef(TENANT, 'worm://evidence/../../etc/passwd')).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });
  it('is object-locked storage in production', () => {
    const base = { NODE_ENV: 'production', DATABASE_URL: 'postgres://h/db', OIDC_ISSUER: 'https://idp.test/', OIDC_AUDIENCE: 'a', OIDC_JWKS_URI: 'https://idp.test/jwks',
      CREDENTIAL_VAULT: 'kv', VAULT_ADDR: 'https://vault', VAULT_TOKEN: 't', THYRON_PLANE: 'data', THYRON_REGION: 'region-1' };
    expect(() => loadConfig(base)).toThrow('EVIDENCE_STORE: must be s3');
    expect(() => loadConfig({ ...base, EVIDENCE_STORE_DIR: '/var/lib/thyron/evidence' })).toThrow('EVIDENCE_STORE: must be s3');
    expect(loadConfig({ ...base, EVIDENCE_STORE: 's3', EVIDENCE_S3_BUCKET: 'evidence-bucket', EVIDENCE_S3_REGION: 'region-1', EVIDENCE_S3_KMS_KEY_ID: 'alias/evidence', EVIDENCE_RETENTION_DAYS: '2555', DATA_EXPORT_RETENTION_DAYS: '30' }).EVIDENCE_MAX_BYTES).toBe(26214400);
  });
});
