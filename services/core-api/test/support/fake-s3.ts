import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A local S3 server implementing the subset the evidence store uses, so the
 * object-lock backend is tested without cloud access. One bucket, versioned,
 * with object lock enabled; path-style addressing only.
 *
 *   PutObject     object-lock headers (mode, retain-until, legal hold),
 *                 x-amz-checksum-sha256 (bytes that do not match are refused,
 *                 400 BadDigest), server-side encryption headers, If-None-Match.
 *                 An existing key is refused with If-None-Match (412); without
 *                 it, a key whose current version is under retention or legal
 *                 hold is refused (403), as a bucket policy denying overwrites
 *                 would.
 *   GetObject, HeadObject (with versionId; checksum with x-amz-checksum-mode)
 *   GetObjectRetention, GetObjectLegalHold
 *   DeleteObject  refused (403) while the version is under retention or legal hold.
 *
 * `tamper` changes stored bytes behind the API's back (an integrity failure),
 * and the options make the store misbehave the ways a test needs.
 */
export interface FakeS3Options {
  bucket?: string;
  /** Keep and return checksums (true, as S3 does). False: a store without checksum support. */
  checksums?: boolean;
  /** Accept object-lock headers but store no retention (a store that silently ignores object lock). */
  ignoreObjectLock?: boolean;
  /** Return no version id (an unversioned bucket). */
  unversioned?: boolean;
}

interface Version {
  versionId: string; bytes: Buffer; checksum: string | null; mode: string | null; retainUntil: Date | null; legalHold: boolean;
  sse: string | null; kmsKeyId: string | null; lastModified: Date;
}

export interface SeenRequest { method: string; key: string; query: string; headers: Record<string, string | string[] | undefined> }

export class FakeS3 {
  readonly bucket: string;
  readonly objects = new Map<string, Version[]>();
  readonly requests: SeenRequest[] = [];
  private server: Server | null = null;
  endpoint = '';

  constructor(private readonly opts: FakeS3Options = {}) {
    this.bucket = opts.bucket ?? 'thyron-evidence-test';
  }

  async start(): Promise<this> {
    this.server = createServer((req, res) => { void this.handle(req, res).catch((e) => this.error(res, 500, 'InternalError', String(e))); });
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', r));
    this.endpoint = `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
    return this;
  }

  async stop() {
    if (this.server) await new Promise((r) => this.server!.close(r));
    this.server = null;
  }

  /** The current version of a key. */
  current(key: string): Version | undefined {
    const v = this.objects.get(key);
    return v?.[v.length - 1];
  }

  /** Changes the stored bytes of the current version, keeping everything else (storage corruption or tampering). */
  tamper(key: string, bytes: Buffer) {
    const v = this.current(key);
    if (!v) throw new Error(`no object ${key}`);
    v.bytes = bytes;
  }

  private body(req: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  private error(res: ServerResponse, status: number, code: string, message: string, head = false) {
    if (res.headersSent) { res.end(); return; }
    res.statusCode = status;
    if (head) { res.end(); return; }
    res.setHeader('content-type', 'application/xml');
    res.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`);
  }

  private locked(v: Version, now = new Date()) {
    return v.legalHold || (v.mode !== null && v.retainUntil !== null && v.retainUntil > now);
  }

  private headers(res: ServerResponse, v: Version, withChecksum: boolean) {
    res.setHeader('content-length', String(v.bytes.length));
    res.setHeader('content-type', 'application/octet-stream');
    res.setHeader('etag', `"${createHash('md5').update(v.bytes).digest('hex')}"`);
    res.setHeader('last-modified', v.lastModified.toUTCString());
    if (!this.opts.unversioned) res.setHeader('x-amz-version-id', v.versionId);
    if (v.mode) res.setHeader('x-amz-object-lock-mode', v.mode);
    if (v.retainUntil) res.setHeader('x-amz-object-lock-retain-until-date', v.retainUntil.toISOString());
    res.setHeader('x-amz-object-lock-legal-hold', v.legalHold ? 'ON' : 'OFF');
    if (v.sse) res.setHeader('x-amz-server-side-encryption', v.sse);
    if (v.kmsKeyId) res.setHeader('x-amz-server-side-encryption-aws-kms-key-id', v.kmsKeyId);
    if (withChecksum && v.checksum) res.setHeader('x-amz-checksum-sha256', v.checksum);
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://fake');
    const [, bucket, ...rest] = url.pathname.split('/');
    const key = decodeURIComponent(rest.join('/'));
    const q = url.searchParams;
    const method = req.method ?? 'GET';
    this.requests.push({ method, key, query: url.search, headers: { ...req.headers } });
    const head = method === 'HEAD';
    if (bucket !== this.bucket) return this.error(res, 404, 'NoSuchBucket', 'The specified bucket does not exist', head);
    if (!key) return this.error(res, 400, 'InvalidRequest', 'Bucket operations are not supported by this fake', head);
    const versions = this.objects.get(key) ?? [];
    const versionId = q.get('versionId');
    const pick = () => (versionId ? versions.find((v) => v.versionId === versionId) : versions[versions.length - 1]);

    if (method === 'PUT' && !q.has('retention') && !q.has('legal-hold')) {
      const bytes = await this.body(req);
      const h = req.headers;
      const checksum = typeof h['x-amz-checksum-sha256'] === 'string' ? h['x-amz-checksum-sha256'] : null;
      const actual = createHash('sha256').update(bytes).digest('base64');
      if (checksum !== null && checksum !== actual) return this.error(res, 400, 'BadDigest', 'The SHA256 you specified did not match the calculated checksum.');
      const mode = typeof h['x-amz-object-lock-mode'] === 'string' ? h['x-amz-object-lock-mode'] : null;
      const until = typeof h['x-amz-object-lock-retain-until-date'] === 'string' ? new Date(h['x-amz-object-lock-retain-until-date']) : null;
      const hold = h['x-amz-object-lock-legal-hold'] === 'ON';
      if ((mode === null) !== (until === null)) return this.error(res, 400, 'InvalidArgument', 'x-amz-object-lock-retain-until-date and x-amz-object-lock-mode must both be supplied');
      if (mode !== null && mode !== 'COMPLIANCE' && mode !== 'GOVERNANCE') return this.error(res, 400, 'InvalidArgument', 'Unknown wormMode directive.');
      if (until !== null && (Number.isNaN(until.getTime()) || until <= new Date())) return this.error(res, 400, 'InvalidArgument', 'The retain until date must be in the future!');
      if ((mode !== null || hold) && checksum === null && !h['content-md5']) {
        return this.error(res, 400, 'InvalidRequest', 'Content-MD5 or x-amz-checksum- HTTP header is required for Put Object requests with Object Lock parameters');
      }
      const latest = versions[versions.length - 1];
      if (latest && h['if-none-match'] === '*') return this.error(res, 412, 'PreconditionFailed', 'At least one of the pre-conditions you specified did not hold');
      if (latest && this.locked(latest)) return this.error(res, 403, 'AccessDenied', 'The object is under retention or legal hold and is not overwritten');
      const v: Version = {
        versionId: randomUUID().replace(/-/g, ''), bytes, checksum: this.opts.checksums === false ? null : actual,
        mode: this.opts.ignoreObjectLock ? null : mode, retainUntil: this.opts.ignoreObjectLock ? null : until, legalHold: this.opts.ignoreObjectLock ? false : hold,
        sse: typeof h['x-amz-server-side-encryption'] === 'string' ? h['x-amz-server-side-encryption'] : null,
        kmsKeyId: typeof h['x-amz-server-side-encryption-aws-kms-key-id'] === 'string' ? h['x-amz-server-side-encryption-aws-kms-key-id'] : null,
        lastModified: new Date(),
      };
      this.objects.set(key, [...versions, v]);
      res.statusCode = 200;
      res.setHeader('etag', `"${createHash('md5').update(bytes).digest('hex')}"`);
      if (!this.opts.unversioned) res.setHeader('x-amz-version-id', v.versionId);
      if (v.checksum && checksum) res.setHeader('x-amz-checksum-sha256', v.checksum);
      if (v.sse) res.setHeader('x-amz-server-side-encryption', v.sse);
      if (v.kmsKeyId) res.setHeader('x-amz-server-side-encryption-aws-kms-key-id', v.kmsKeyId);
      res.end();
      return;
    }

    if (method === 'GET' && q.has('retention')) {
      const v = pick();
      if (!v) return this.error(res, 404, 'NoSuchKey', 'The specified key does not exist.');
      if (!v.mode) return this.error(res, 404, 'NoSuchObjectLockConfiguration', 'The specified object does not have a ObjectLock configuration');
      res.setHeader('content-type', 'application/xml');
      res.end(`<?xml version="1.0" encoding="UTF-8"?><Retention><Mode>${v.mode}</Mode><RetainUntilDate>${v.retainUntil!.toISOString()}</RetainUntilDate></Retention>`);
      return;
    }
    if (method === 'GET' && q.has('legal-hold')) {
      const v = pick();
      if (!v) return this.error(res, 404, 'NoSuchKey', 'The specified key does not exist.');
      res.setHeader('content-type', 'application/xml');
      res.end(`<?xml version="1.0" encoding="UTF-8"?><LegalHold><Status>${v.legalHold ? 'ON' : 'OFF'}</Status></LegalHold>`);
      return;
    }
    if (method === 'GET' || head) {
      const v = pick();
      if (!v) return this.error(res, 404, versionId ? 'NoSuchVersion' : 'NoSuchKey', 'The specified key does not exist.', head);
      this.headers(res, v, req.headers['x-amz-checksum-mode'] === 'ENABLED');
      res.statusCode = 200;
      res.end(head ? undefined : v.bytes);
      return;
    }
    if (method === 'DELETE') {
      const v = pick();
      if (!v) { res.statusCode = 204; res.end(); return; }
      if (this.locked(v)) return this.error(res, 403, 'AccessDenied', 'Access Denied because object protected by object lock.');
      this.objects.set(key, versions.filter((x) => x !== v));
      res.statusCode = 204;
      res.end();
      return;
    }
    return this.error(res, 405, 'MethodNotAllowed', 'The specified method is not allowed against this resource.', head);
  }
}
