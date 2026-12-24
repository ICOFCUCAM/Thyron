import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client, type S3ClientConfig } from '@aws-sdk/client-s3';
import {
  EvidenceIntegrityError, EvidenceStoreError, parseRef, refOf, sha256,
  type EvidenceStore, type ObjectState, type PutOptions, type StoredObject, type StorePurpose,
} from './evidence-store';
import { plainCodec, type ObjectCodec } from '../keys/keyring';

export interface S3EvidenceSettings {
  bucket: string;
  /** The bucket's region, from configuration: there is no default region. */
  region: string;
  /** An S3-compatible endpoint (private and sovereign deployments); unset for the provider's own. */
  endpoint?: string;
  /** Path-style addressing (`https://host/bucket/key`), which most S3-compatible stores need. */
  forcePathStyle: boolean;
  /** The deployment's key for server-side encryption (SSE-KMS); unset only outside production. */
  kmsKeyId?: string;
  /** Object-lock retention (compliance mode) per purpose, in days. Collected content has one only where collectors run (COLLECTED_CONTENT_RETENTION_DAYS). */
  retentionDays: Record<Exclude<StorePurpose, 'collected' | 'media'>, number> & { collected?: number; media?: number };
}

const DAY = 86_400_000;
const b64 = (hex: string) => Buffer.from(hex, 'hex').toString('base64');
const statusOf = (e: unknown) => (e as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
const nameOf = (e: unknown) => (e as { name?: string })?.name;

/**
 * Evidence on object-locked storage (ADR-0033; specification 19 §6 step 1).
 * Uses the official AWS SDK v3 S3 client, so it works with the provider's
 * object storage and with S3-compatible stores in private and sovereign
 * deployments (endpoint and path-style addressing from configuration).
 *
 * A write:
 *   1. hashes the bytes; the key is `<tenant>/<sha256>`. If the object is
 *      already there it is re-read and re-hashed (the same bytes give the
 *      same object; nothing is written);
 *   2. sends PutObject with the SHA-256 as ChecksumSHA256 (the store refuses
 *      bytes that do not match it), object lock in COMPLIANCE mode until the
 *      retention of its purpose ends, a legal hold where one is asked for,
 *      server-side encryption with the deployment's key, and `If-None-Match:
 *      *` so that an existing object is never overwritten;
 *   3. checks the result: a version id (the bucket is versioned, as object
 *      lock requires), the stored checksum (or, where the store keeps none,
 *      the bytes read back), the retention mode and date and the legal hold
 *      as stored. A store that silently ignores object lock is refused.
 * Every read re-hashes the bytes and refuses a mismatch. There is no delete:
 * an object is removed only by the bucket's lifecycle once its retention has
 * ended, outside the API (see the deletion process, migration 0028).
 */
export class S3EvidenceStore implements EvidenceStore {
  readonly backend = 's3' as const;

  constructor(private readonly s3: S3Client, private readonly s: S3EvidenceSettings, private readonly now: () => Date = () => new Date(),
              private readonly codec: ObjectCodec = plainCodec) {}

  static create(s: S3EvidenceSettings, extra: Partial<S3ClientConfig> = {}, codec: ObjectCodec = plainCodec): S3EvidenceStore {
    const client = new S3Client({
      region: s.region, endpoint: s.endpoint, forcePathStyle: s.forcePathStyle,
      // We send the SHA-256 ourselves and re-hash every read; no other checksum is added to requests or expected in responses.
      requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', ...extra,
    });
    return new S3EvidenceStore(client, s, undefined, codec);
  }

  private key(tenantId: string, ref: string): string | null {
    const hash = parseRef(tenantId, ref);
    return hash ? `${tenantId}/${hash}` : null;
  }

  async head(tenantId: string, ref: string, opts: { versionId?: string | null } = {}): Promise<ObjectState | null> {
    return (await this.headWithChecksum(tenantId, ref, opts))?.state ?? null;
  }

  /** HeadObject with the stored checksum, where the store keeps one. */
  private async headWithChecksum(tenantId: string, ref: string, opts: { versionId?: string | null }): Promise<{ state: ObjectState; checksum: string | null } | null> {
    const key = this.key(tenantId, ref);
    if (!key) return null;
    try {
      const h = await this.s3.send(new HeadObjectCommand({ Bucket: this.s.bucket, Key: key, VersionId: opts.versionId ?? undefined, ChecksumMode: 'ENABLED' }));
      const state: ObjectState = {
        ref, sha256: key.slice(37), size: Number(h.ContentLength ?? 0), versionId: h.VersionId ?? null,
        retainUntil: h.ObjectLockRetainUntilDate ? new Date(h.ObjectLockRetainUntilDate).toISOString() : null,
        retentionMode: h.ObjectLockMode === 'COMPLIANCE' || h.ObjectLockMode === 'GOVERNANCE' ? h.ObjectLockMode : null,
        legalHold: h.ObjectLockLegalHoldStatus === 'ON',
      };
      return { state, checksum: h.ChecksumSHA256 ?? null };
    } catch (e) {
      if (statusOf(e) === 404 || nameOf(e) === 'NotFound' || nameOf(e) === 'NoSuchKey' || nameOf(e) === 'NoSuchVersion') return null;
      throw e;
    }
  }

  async get(tenantId: string, ref: string, opts: { versionId?: string | null } = {}): Promise<Buffer | null> {
    const key = this.key(tenantId, ref);
    if (!key) return null;
    let stored: Buffer;
    try {
      const o = await this.s3.send(new GetObjectCommand({ Bucket: this.s.bucket, Key: key, VersionId: opts.versionId ?? undefined }));
      stored = Buffer.from(await o.Body!.transformToByteArray());
    } catch (e) {
      if (statusOf(e) === 404 || nameOf(e) === 'NoSuchKey' || nameOf(e) === 'NoSuchVersion' || nameOf(e) === 'NotFound') return null;
      throw e;
    }
    const bytes = await this.codec.decode(tenantId, key.slice(37), stored);
    const seen = sha256(bytes);
    if (seen !== key.slice(37)) throw new EvidenceIntegrityError(ref, seen);
    return bytes;
  }

  async put(tenantId: string, bytes: Buffer, opts: PutOptions = {}): Promise<StoredObject> {
    const hash = sha256(bytes);
    const key = `${tenantId}/${hash}`;
    const ref = refOf(tenantId, hash);
    const existing = await this.head(tenantId, ref);
    if (existing) return this.existing(tenantId, ref, existing);

    const purpose = opts.purpose ?? 'evidence';
    const days = this.s.retentionDays[purpose];
    if (days === undefined) throw new EvidenceStoreError(`no retention is configured for ${purpose} objects`);
    const retainUntil = new Date(this.now().getTime() + days * DAY);
    // What is written: the plain bytes, or the bytes sealed with the customer's own key (M22). The store checks the written bytes' SHA-256.
    const body = await this.codec.encode(tenantId, hash, bytes);
    const bodyHash = body === bytes ? hash : sha256(body);
    let versionId: string | undefined;
    try {
      const out = await this.s3.send(new PutObjectCommand({
        Bucket: this.s.bucket, Key: key, Body: body, ContentLength: body.length, ContentType: 'application/octet-stream',
        ChecksumSHA256: b64(bodyHash), IfNoneMatch: '*',
        ObjectLockMode: 'COMPLIANCE', ObjectLockRetainUntilDate: retainUntil, ObjectLockLegalHoldStatus: opts.legalHold ? 'ON' : undefined,
        ServerSideEncryption: this.s.kmsKeyId ? 'aws:kms' : undefined, SSEKMSKeyId: this.s.kmsKeyId,
      }));
      if (out.ChecksumSHA256 && out.ChecksumSHA256 !== b64(bodyHash)) throw new EvidenceStoreError('the store recorded a different checksum for the evidence object');
      versionId = out.VersionId;
    } catch (e) {
      // Written meanwhile by another request: the same bytes, so the same object.
      if (statusOf(e) === 412 || nameOf(e) === 'PreconditionFailed') {
        const now = await this.head(tenantId, ref);
        if (now) return this.existing(tenantId, ref, now);
      }
      throw e;
    }
    if (!versionId) throw new EvidenceStoreError('the evidence bucket must be versioned with object lock enabled (no version id was returned)');

    const after = await this.headWithChecksum(tenantId, ref, { versionId });
    if (!after) throw new EvidenceStoreError('the evidence object is not readable after it was written');
    const { state: stored, checksum } = after;
    if (checksum !== null) {
      if (checksum !== b64(bodyHash)) throw new EvidenceStoreError('the stored evidence object does not match its SHA-256');
    } else {
      // The store keeps no checksum: read the bytes back.
      await this.get(tenantId, ref, { versionId });
    }
    if (stored.size !== body.length) throw new EvidenceStoreError('the stored evidence object has the wrong size');
    if (stored.retentionMode !== 'COMPLIANCE' || !stored.retainUntil || Date.parse(stored.retainUntil) < retainUntil.getTime() - 1000) {
      throw new EvidenceStoreError('the evidence object was stored without its compliance-mode retention: check the bucket\'s object lock');
    }
    if (opts.legalHold && !stored.legalHold) throw new EvidenceStoreError('the evidence object was stored without its legal hold');
    return { ...this.state(stored), size: bytes.length };
  }

  /** An object already stored under this hash: its bytes must still match. */
  private async existing(tenantId: string, ref: string, s: ObjectState): Promise<StoredObject> {
    const plain = await this.get(tenantId, ref, { versionId: s.versionId });
    return { ...this.state(s), size: plain?.length ?? s.size };
  }

  private state(s: ObjectState): StoredObject {
    return { ref: s.ref, sha256: s.sha256, size: s.size, versionId: s.versionId, retainUntil: s.retainUntil, retentionMode: s.retentionMode, legalHold: s.legalHold };
  }
}
