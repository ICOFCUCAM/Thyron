import { DeleteObjectCommand, GetObjectLegalHoldCommand, GetObjectRetentionCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { loadConfig } from '../../src/config/config';
import { evidenceStoreFromConfig } from '../../src/intelligence/evidence-backends';
import { EvidenceIntegrityError, EvidenceStoreError, readObject, refOf, sha256 } from '../../src/intelligence/evidence-store';
import { S3EvidenceStore, type S3EvidenceSettings } from '../../src/intelligence/s3-evidence-store';
import { FakeS3, type FakeS3Options } from '../support/fake-s3';

// Evidence on object-locked storage (ADR-0033, M14): the S3 backend against
// the local fake S3 server.
const TENANT = 'a0000000-0000-0000-0000-000000000000';
const OTHER = 'b0000000-0000-0000-0000-000000000000';
const credentials = { accessKeyId: 'fake-s3-access-key', secretAccessKey: 'fake-s3-secret-key' };

let fakes: FakeS3[] = [];
async function setup(o: FakeS3Options = {}, s: Partial<S3EvidenceSettings> = {}) {
  const fake = await new FakeS3(o).start();
  fakes.push(fake);
  const settings: S3EvidenceSettings = { bucket: fake.bucket, region: 'test-region-1', endpoint: fake.endpoint, forcePathStyle: true, kmsKeyId: 'key-123',
    retentionDays: { evidence: 30, export: 7 }, ...s };
  const client = new S3Client({ region: settings.region, endpoint: settings.endpoint, forcePathStyle: true, credentials,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' });
  const store = new S3EvidenceStore(client, settings);
  return { fake, store, client };
}
afterEach(async () => { await Promise.all(fakes.map((f) => f.stop())); fakes = []; });

describe('S3 evidence store (object lock)', () => {
  it('writes with ChecksumSHA256, compliance-mode retention, SSE-KMS and If-None-Match, and records the version', async () => {
    const { fake, store, client } = await setup();
    const bytes = Buffer.from('screenshot bytes');
    const o = await store.put(TENANT, bytes);
    expect(o).toMatchObject({ ref: refOf(TENANT, sha256(bytes)), sha256: sha256(bytes), size: bytes.length, retentionMode: 'COMPLIANCE', legalHold: false });
    expect(o.versionId).toMatch(/^[0-9a-f]{32}$/);
    const put = fake.requests.find((r) => r.method === 'PUT')!;
    expect(put.key).toBe(`${TENANT}/${sha256(bytes)}`);
    expect(put.headers['x-amz-checksum-sha256']).toBe(Buffer.from(sha256(bytes), 'hex').toString('base64'));
    expect(put.headers['x-amz-object-lock-mode']).toBe('COMPLIANCE');
    expect(Date.parse(String(put.headers['x-amz-object-lock-retain-until-date'])) - Date.now()).toBeGreaterThan(29 * 86_400_000);
    expect(put.headers['x-amz-object-lock-legal-hold']).toBeUndefined();
    expect(put.headers['x-amz-server-side-encryption']).toBe('aws:kms');
    expect(put.headers['x-amz-server-side-encryption-aws-kms-key-id']).toBe('key-123');
    expect(put.headers['if-none-match']).toBe('*');
    // What the bucket records, through the S3 API.
    const key = `${TENANT}/${sha256(bytes)}`;
    const ret = await client.send(new GetObjectRetentionCommand({ Bucket: fake.bucket, Key: key, VersionId: o.versionId! }));
    expect(ret.Retention?.Mode).toBe('COMPLIANCE');
    expect(new Date(ret.Retention!.RetainUntilDate!).toISOString()).toBe(o.retainUntil);
    expect((await client.send(new GetObjectLegalHoldCommand({ Bucket: fake.bucket, Key: key }))).LegalHold?.Status).toBe('OFF');
    expect((await store.get(TENANT, o.ref))!.equals(bytes)).toBe(true);
    expect(await store.head(TENANT, o.ref)).toEqual(o);
  });

  it('places a legal hold where the case has one, and gives export files their own retention', async () => {
    const { fake, store, client } = await setup();
    const held = await store.put(TENANT, Buffer.from('held evidence'), { legalHold: true });
    expect(held.legalHold).toBe(true);
    expect(fake.requests.find((r) => r.method === 'PUT')!.headers['x-amz-object-lock-legal-hold']).toBe('ON');
    expect((await client.send(new GetObjectLegalHoldCommand({ Bucket: fake.bucket, Key: `${TENANT}/${held.sha256}` }))).LegalHold?.Status).toBe('ON');
    const file = await store.put(TENANT, Buffer.from('{"a":1}\n'), { purpose: 'export' });
    const days = (Date.parse(file.retainUntil!) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
  });

  it('stores the same bytes once and never overwrites or deletes them', async () => {
    const { fake, store, client } = await setup();
    const bytes = Buffer.from('write once');
    const a = await store.put(TENANT, bytes);
    expect(await store.put(TENANT, bytes)).toEqual(a);
    expect(fake.requests.filter((r) => r.method === 'PUT')).toHaveLength(1);
    expect(fake.objects.get(`${TENANT}/${a.sha256}`)).toHaveLength(1);
    // The bucket refuses an overwrite under retention, with or without If-None-Match, and refuses deletion.
    const key = `${TENANT}/${a.sha256}`;
    await expect(client.send(new PutObjectCommand({ Bucket: fake.bucket, Key: key, Body: Buffer.from('other'), IfNoneMatch: '*' }))).rejects.toMatchObject({ $metadata: { httpStatusCode: 412 } });
    await expect(client.send(new PutObjectCommand({ Bucket: fake.bucket, Key: key, Body: Buffer.from('other') }))).rejects.toMatchObject({ name: 'AccessDenied' });
    await expect(client.send(new DeleteObjectCommand({ Bucket: fake.bucket, Key: key, VersionId: a.versionId! }))).rejects.toMatchObject({ name: 'AccessDenied' });
    expect((await store.get(TENANT, a.ref))!.equals(bytes)).toBe(true);
    // The store itself has no way to delete.
    expect((store as unknown as Record<string, unknown>).delete).toBeUndefined();
  });

  it('refuses bytes that do not match the checksum sent with them', async () => {
    const { fake, client } = await setup();
    await expect(client.send(new PutObjectCommand({ Bucket: fake.bucket, Key: `${TENANT}/${'0'.repeat(64)}`, Body: Buffer.from('not these'),
      ChecksumSHA256: Buffer.from(sha256('other'), 'hex').toString('base64') }))).rejects.toMatchObject({ name: 'BadDigest' });
    expect(fake.objects.size).toBe(0);
  });

  it('re-hashes every read and refuses a mismatch', async () => {
    const { fake, store } = await setup();
    const a = await store.put(TENANT, Buffer.from('original'));
    fake.tamper(`${TENANT}/${a.sha256}`, Buffer.from('altered'));
    await expect(store.get(TENANT, a.ref)).rejects.toBeInstanceOf(EvidenceIntegrityError);
    await expect(store.get(TENANT, a.ref)).rejects.toMatchObject({ observedSha256: sha256('altered') });
    expect(await readObject(store, TENANT, a.ref)).toEqual({ bytes: null, sha256: sha256('altered') });
    // Storing the original again finds the altered object and refuses it.
    await expect(store.put(TENANT, Buffer.from('original'))).rejects.toBeInstanceOf(EvidenceIntegrityError);
  });

  it('reads a given version, and refuses another tenant\'s reference', async () => {
    const { store } = await setup();
    const a = await store.put(TENANT, Buffer.from('v1'));
    expect((await store.get(TENANT, a.ref, { versionId: a.versionId }))!.toString()).toBe('v1');
    expect(await store.get(TENANT, a.ref, { versionId: 'ffffffffffffffffffffffffffffffff' })).toBeNull();
    expect(await store.get(OTHER, a.ref)).toBeNull();
    expect(await store.head(OTHER, a.ref)).toBeNull();
    expect(await store.get(TENANT, refOf(TENANT, sha256('absent')))).toBeNull();
  });

  it('reads the bytes back where the store keeps no checksum', async () => {
    const { fake, store } = await setup({ checksums: false });
    const a = await store.put(TENANT, Buffer.from('no checksum here'));
    expect(a.versionId).not.toBeNull();
    expect(fake.requests.filter((r) => r.method === 'GET').length).toBeGreaterThan(0);
  });

  it('refuses a store that ignores object lock or is not versioned', async () => {
    const ignoring = await setup({ ignoreObjectLock: true });
    await expect(ignoring.store.put(TENANT, Buffer.from('x'))).rejects.toThrow(/compliance-mode retention/);
    const unversioned = await setup({ unversioned: true });
    await expect(unversioned.store.put(TENANT, Buffer.from('x'))).rejects.toBeInstanceOf(EvidenceStoreError);
  });
});

describe('evidence store configuration', () => {
  const base = { DATABASE_URL: 'postgres://h/db', OIDC_ISSUER: 'https://idp.test/', OIDC_AUDIENCE: 'a', OIDC_JWKS_URI: 'https://idp.test/jwks' };
  it('defaults to the file system outside production', () => {
    expect(evidenceStoreFromConfig(loadConfig(base)).backend).toBe('fs');
  });
  it('s3 needs a bucket, a region and both retentions; there is no default region', () => {
    expect(() => loadConfig({ ...base, EVIDENCE_STORE: 's3' })).toThrow(/EVIDENCE_S3_BUCKET.*EVIDENCE_S3_REGION.*EVIDENCE_RETENTION_DAYS.*DATA_EXPORT_RETENTION_DAYS/);
    const c = loadConfig({ ...base, EVIDENCE_STORE: 's3', EVIDENCE_S3_BUCKET: 'evidence-bucket', EVIDENCE_S3_REGION: 'region-1', EVIDENCE_RETENTION_DAYS: '2555',
      DATA_EXPORT_RETENTION_DAYS: '30', EVIDENCE_S3_ENDPOINT: 'http://127.0.0.1:9000', EVIDENCE_S3_FORCE_PATH_STYLE: 'true' });
    expect(c.EVIDENCE_S3_FORCE_PATH_STYLE).toBe(true);
    expect(evidenceStoreFromConfig(c).backend).toBe('s3');
  });
  it('production requires s3 with the deployment\'s key and an https endpoint', () => {
    const prod = { ...base, NODE_ENV: 'production', CREDENTIAL_VAULT: 'kv', VAULT_ADDR: 'https://vault', VAULT_TOKEN: 't', THYRON_PLANE: 'data', THYRON_REGION: 'region-1' };
    expect(() => loadConfig(prod)).toThrow('EVIDENCE_STORE: must be s3');
    const s3 = { ...prod, EVIDENCE_STORE: 's3', EVIDENCE_S3_BUCKET: 'evidence-bucket', EVIDENCE_S3_REGION: 'region-1', EVIDENCE_RETENTION_DAYS: '2555', DATA_EXPORT_RETENTION_DAYS: '30' };
    expect(() => loadConfig(s3)).toThrow('EVIDENCE_S3_KMS_KEY_ID');
    expect(() => loadConfig({ ...s3, EVIDENCE_S3_KMS_KEY_ID: 'alias/thyron-evidence', EVIDENCE_S3_ENDPOINT: 'http://minio:9000' })).toThrow('EVIDENCE_S3_ENDPOINT: must use https');
    expect(loadConfig({ ...s3, EVIDENCE_S3_KMS_KEY_ID: 'alias/thyron-evidence' }).EVIDENCE_MAX_BYTES).toBe(26214400);
  });
});
