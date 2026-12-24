import type { AppConfig } from '../config/config';
import { plainCodec, type ObjectCodec } from '../keys/keyring';
import { filesystemStore, type EvidenceStore } from './evidence-store';
import { S3EvidenceStore } from './s3-evidence-store';

/**
 * The evidence store the configuration names (EVIDENCE_STORE=fs|s3; the configuration has checked that s3 has what it needs).
 * `codec` seals objects of customers that use their own key (M22).
 */
export function evidenceStoreFromConfig(c: AppConfig, codec: ObjectCodec = plainCodec): EvidenceStore {
  if (c.EVIDENCE_STORE === 's3') {
    return S3EvidenceStore.create({
      bucket: c.EVIDENCE_S3_BUCKET!, region: c.EVIDENCE_S3_REGION!, endpoint: c.EVIDENCE_S3_ENDPOINT, forcePathStyle: c.EVIDENCE_S3_FORCE_PATH_STYLE,
      kmsKeyId: c.EVIDENCE_S3_KMS_KEY_ID, retentionDays: { evidence: c.EVIDENCE_RETENTION_DAYS!, export: c.DATA_EXPORT_RETENTION_DAYS!, collected: c.COLLECTED_CONTENT_RETENTION_DAYS,
        media: c.MEDIA_RETENTION_DAYS },
    }, {}, codec);
  }
  return filesystemStore(c.EVIDENCE_STORE_DIR, codec);
}
