import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request } from 'express';
import { ApiProblem } from '../http/problem';

export const EVIDENCE_STORE = Symbol('EVIDENCE_STORE');
export const EVIDENCE_SETTINGS = Symbol('EVIDENCE_SETTINGS');
export interface EvidenceSettings { maxBytes: number; exportMaxBytes: number }

export interface StoredObject { ref: string; sha256: string; size: number }

/**
 * Write-once evidence storage (specification 19 §6 step 1; ADR-0033). Each
 * object is named by its tenant and SHA-256, created exclusively and made
 * read-only, so it is never overwritten: storing the same bytes again finds
 * the same object. References are `worm://evidence/<tenant>/<sha256>`; a
 * reference of another tenant is refused. The original never leaves this
 * store except in a court export (it is never sent to an AI provider).
 */
export interface EvidenceStore {
  put(tenantId: string, bytes: Buffer): Promise<StoredObject>;
  /** The object's bytes, or null if there is none. */
  get(tenantId: string, ref: string): Promise<Buffer | null>;
}

const REF = /^worm:\/\/evidence\/([0-9a-f-]{36})\/([0-9a-f]{64})$/;
export const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

export function parseRef(tenantId: string, ref: string): string | null {
  const m = REF.exec(ref);
  return m && m[1] === tenantId ? m[2] : null;
}

export class FilesystemEvidenceStore implements EvidenceStore {
  constructor(private readonly dir: string) {}

  async put(tenantId: string, bytes: Buffer): Promise<StoredObject> {
    const hash = sha256(bytes);
    const folder = join(this.dir, tenantId);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const file = join(folder, hash);
    try {
      await writeFile(file, bytes, { flag: 'wx', mode: 0o400 });
      await chmod(file, 0o400);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      // Already stored: the name is the hash, so the bytes are the same unless the object was altered.
      if (sha256(await readFile(file)) !== hash) throw new Error('a stored evidence object no longer matches its hash');
    }
    return { ref: `worm://evidence/${tenantId}/${hash}`, sha256: hash, size: bytes.length };
  }

  async get(tenantId: string, ref: string): Promise<Buffer | null> {
    const hash = parseRef(tenantId, ref);
    if (!hash) return null;
    try {
      return await readFile(join(this.dir, tenantId, hash));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }
}

export function evidenceStoreFromConfig(dir: string | undefined): EvidenceStore {
  return new FilesystemEvidenceStore(dir ?? join(tmpdir(), 'thyron-evidence'));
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
