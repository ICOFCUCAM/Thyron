import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request } from 'express';
import { ApiProblem } from '../http/problem';
import { plainCodec, type ObjectCodec } from '../keys/keyring';

export const EVIDENCE_STORE = Symbol('EVIDENCE_STORE');
export const EVIDENCE_SETTINGS = Symbol('EVIDENCE_SETTINGS');
export interface EvidenceSettings { maxBytes: number; exportMaxBytes: number }

/** Why an object is stored: evidence (custody, court export), a file of a data export, content a collector collected (migration 0034), or a file of the media library (migration 0048). Each has its own retention. */
export type StorePurpose = 'evidence' | 'export' | 'collected' | 'media';
export interface PutOptions {
  purpose?: StorePurpose;
  /** Place a legal hold on the object at write time (the case or workspace is under a hold in force). */
  legalHold?: boolean;
}

/** What the store holds for one object. Version, retention and legal hold are null or false where the backend has none (the file system). */
export interface ObjectState {
  ref: string;
  sha256: string;
  size: number;
  /** The object storage version id; null on the file system. */
  versionId: string | null;
  /** The end of the object-lock retention (compliance mode), ISO 8601; null when the object has none. */
  retainUntil: string | null;
  retentionMode: 'COMPLIANCE' | 'GOVERNANCE' | null;
  legalHold: boolean;
}
export type StoredObject = ObjectState;

/** A stored object whose bytes no longer match the hash in its name. */
export class EvidenceIntegrityError extends Error {
  constructor(readonly ref: string, readonly observedSha256: string) {
    super('a stored evidence object no longer matches its hash');
  }
}

/** The store refused or could not complete a write (for example retention was not applied). */
export class EvidenceStoreError extends Error {}

/**
 * Write-once evidence storage (specification 19 §6 step 1; ADR-0033). Each
 * object is named by its tenant and SHA-256 and written once: storing the
 * same bytes again finds the same object, and nothing is ever overwritten or
 * deleted through this interface (there is no delete). References are
 * `worm://evidence/<tenant>/<sha256>`; a reference of another tenant is
 * refused. Every read re-hashes the bytes and refuses a mismatch
 * (EvidenceIntegrityError). The original never leaves this store except in a
 * court or data export (it is never sent to an AI provider).
 *
 * Backends: `fs` (development and tests: read-only files) and `s3` (object
 * storage with object lock in compliance mode, s3-evidence-store.ts). Both
 * take an ObjectCodec (M22): where the customer uses its own key, the bytes
 * are kept sealed with it (keys/keyring.ts) and opened on every read; the
 * name stays the SHA-256 of the plain bytes. `head` reports the size as
 * stored (sealed objects carry 37 bytes of envelope).
 */
export interface EvidenceStore {
  readonly backend: 'fs' | 's3';
  put(tenantId: string, bytes: Buffer, opts?: PutOptions): Promise<StoredObject>;
  /** The object's bytes, or null if there is none. Throws EvidenceIntegrityError when they no longer match the hash. */
  get(tenantId: string, ref: string, opts?: { versionId?: string | null }): Promise<Buffer | null>;
  /** What the store records for the object (size, version, retention, legal hold), or null if there is none. Reads no content. */
  head(tenantId: string, ref: string, opts?: { versionId?: string | null }): Promise<ObjectState | null>;
}

const REF = /^worm:\/\/evidence\/([0-9a-f-]{36})\/([0-9a-f]{64})$/;
export const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
export const refOf = (tenantId: string, hash: string) => `worm://evidence/${tenantId}/${hash}`;

export function parseRef(tenantId: string, ref: string): string | null {
  const m = REF.exec(ref);
  return m && m[1] === tenantId ? m[2] : null;
}

/**
 * Reads an object and its hash for an integrity check: the bytes when they
 * match their name, otherwise null bytes and the hash actually observed
 * (null when there is no object), so the caller can declare the incident.
 */
export async function readObject(store: EvidenceStore, tenantId: string, ref: string, versionId?: string | null): Promise<{ bytes: Buffer | null; sha256: string | null }> {
  try {
    const bytes = await store.get(tenantId, ref, { versionId });
    return { bytes, sha256: bytes ? sha256(bytes) : null };
  } catch (e) {
    if (e instanceof EvidenceIntegrityError) return { bytes: null, sha256: e.observedSha256 };
    throw e;
  }
}

export class FilesystemEvidenceStore implements EvidenceStore {
  readonly backend = 'fs' as const;
  constructor(private readonly dir: string, private readonly codec: ObjectCodec = plainCodec) {}

  async put(tenantId: string, bytes: Buffer, _opts: PutOptions = {}): Promise<StoredObject> {
    const hash = sha256(bytes);
    const folder = join(this.dir, tenantId);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const file = join(folder, hash);
    try {
      await stat(file);
      // Already stored: the name is the hash, so the bytes are the same unless the object was altered.
      const seen = sha256(await this.codec.decode(tenantId, hash, await readFile(file)));
      if (seen !== hash) throw new EvidenceIntegrityError(refOf(tenantId, hash), seen);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      try {
        await writeFile(file, await this.codec.encode(tenantId, hash, bytes), { flag: 'wx', mode: 0o400 });
        await chmod(file, 0o400);
      } catch (w) {
        if ((w as NodeJS.ErrnoException).code !== 'EEXIST') throw w;
        const seen = sha256(await this.codec.decode(tenantId, hash, await readFile(file)));
        if (seen !== hash) throw new EvidenceIntegrityError(refOf(tenantId, hash), seen);
      }
    }
    return { ref: refOf(tenantId, hash), sha256: hash, size: bytes.length, versionId: null, retainUntil: null, retentionMode: null, legalHold: false };
  }

  async get(tenantId: string, ref: string): Promise<Buffer | null> {
    const hash = parseRef(tenantId, ref);
    if (!hash) return null;
    let stored: Buffer;
    try {
      stored = await readFile(join(this.dir, tenantId, hash));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
    const bytes = await this.codec.decode(tenantId, hash, stored);
    const seen = sha256(bytes);
    if (seen !== hash) throw new EvidenceIntegrityError(ref, seen);
    return bytes;
  }

  async head(tenantId: string, ref: string): Promise<ObjectState | null> {
    const hash = parseRef(tenantId, ref);
    if (!hash) return null;
    try {
      const s = await stat(join(this.dir, tenantId, hash));
      return { ref, sha256: hash, size: s.size, versionId: null, retainUntil: null, retentionMode: null, legalHold: false };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }
}

export function filesystemStore(dir: string | undefined, codec: ObjectCodec = plainCodec): EvidenceStore {
  return new FilesystemEvidenceStore(dir ?? join(tmpdir(), 'thyron-evidence'), codec);
}

/**
 * Reads an `application/octet-stream` request body of at most `max` bytes.
 * Called from the handler, after authentication and the role check, so no
 * one else's upload is ever buffered.
 */
export async function readUpload(req: Request, max: number): Promise<Buffer> {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/octet-stream') {
    throw new ApiProblem(415, 'request.unsupported_media_type', 'Send the evidence as application/octet-stream');
  }
  const declared = Number(req.headers['content-length'] ?? NaN);
  if (Number.isFinite(declared) && declared > max) throw new ApiProblem(413, 'evidence.too_large', 'The evidence object is too large', `at most ${max} bytes`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) {
      req.destroy();
      throw new ApiProblem(413, 'evidence.too_large', 'The evidence object is too large', `at most ${max} bytes`);
    }
    chunks.push(chunk);
  }
  if (size === 0) throw new ApiProblem(400, 'request.invalid', 'The evidence object is empty');
  return Buffer.concat(chunks, size);
}

/**
 * Records a write to the store (compliance.stored_objects), in the tenant's
 * context: its hash, size, version, retention and legal hold as the store
 * reported them. The deletion after exit lists every recorded object. A
 * second write of the same object (same name) records nothing new.
 */
export async function recordStoredObject(c: Queryable, tenantId: string, backend: 'fs' | 's3', purpose: StorePurpose, o: ObjectState): Promise<void> {
  await c.query(`INSERT INTO compliance.stored_objects (tenant_id, ref, sha256, size_bytes, purpose, backend, version_id, retention_mode, retain_until, legal_hold)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (tenant_id, ref) DO NOTHING`,
    [tenantId, o.ref, o.sha256, o.size, purpose, backend, o.versionId, o.retentionMode, o.retainUntil, o.legalHold]);
}
export interface Queryable { query(text: string, values?: unknown[]): Promise<unknown> }
