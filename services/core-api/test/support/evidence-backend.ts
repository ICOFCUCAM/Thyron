import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FilesystemEvidenceStore, type EvidenceStore } from '../../src/intelligence/evidence-store';
import { S3EvidenceStore } from '../../src/intelligence/s3-evidence-store';
import { FakeS3 } from './fake-s3';

/**
 * The evidence store an integration test runs against: the file system by
 * default, or object-locked storage on the local fake S3 server when
 * EVIDENCE_STORE=s3 is set for the run. `env` is the configuration the API
 * gets; `store` writes and reads the same objects directly (to seed them);
 * `tamper` changes an object's bytes behind the API's back.
 */
export interface EvidenceBackend {
  kind: 'fs' | 's3';
  env: Record<string, string>;
  store: EvidenceStore;
  fake: FakeS3 | null;
  tamper(tenantId: string, hash: string, bytes: Buffer): void;
  close(): Promise<void>;
}

/** Placeholder credentials for the fake server only (the SDK signs every request). */
const FAKE_CREDENTIALS = { accessKeyId: 'fake-s3-access-key', secretAccessKey: 'fake-s3-secret-key' };

export async function startEvidenceBackend(kind: string | undefined = process.env.EVIDENCE_STORE): Promise<EvidenceBackend> {
  if (kind === 's3') {
    const fake = await new FakeS3().start();
    process.env.AWS_ACCESS_KEY_ID = FAKE_CREDENTIALS.accessKeyId;
    process.env.AWS_SECRET_ACCESS_KEY = FAKE_CREDENTIALS.secretAccessKey;
    const env = {
      EVIDENCE_STORE: 's3', EVIDENCE_S3_BUCKET: fake.bucket, EVIDENCE_S3_REGION: 'test-region-1', EVIDENCE_S3_ENDPOINT: fake.endpoint,
      EVIDENCE_S3_FORCE_PATH_STYLE: 'true', EVIDENCE_S3_KMS_KEY_ID: 'test-evidence-key', EVIDENCE_RETENTION_DAYS: '30', DATA_EXPORT_RETENTION_DAYS: '7',
    };
    const store = S3EvidenceStore.create({ bucket: fake.bucket, region: 'test-region-1', endpoint: fake.endpoint, forcePathStyle: true, kmsKeyId: 'test-evidence-key',
      retentionDays: { evidence: 30, export: 7 } }, { credentials: FAKE_CREDENTIALS });
    return { kind: 's3', env, store, fake, tamper: (t, h, b) => fake.tamper(`${t}/${h}`, b), close: () => fake.stop() };
  }
  const dir = mkdtempSync(join(tmpdir(), 'thyron-evidence-it-'));
  return {
    kind: 'fs', env: { EVIDENCE_STORE: 'fs', EVIDENCE_STORE_DIR: dir }, store: new FilesystemEvidenceStore(dir), fake: null,
    tamper(t, h, b) {
      const file = join(dir, t, h);
      chmodSync(file, 0o600);
      writeFileSync(file, b);
    },
    async close() {
      execFileSync('chmod', ['-R', 'u+w', dir]);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
