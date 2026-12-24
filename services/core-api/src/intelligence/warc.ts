import { createHash, randomUUID } from 'node:crypto';

/**
 * WARC/1.1 (ISO 28500:2017) for forensic web capture (M21, review item 138).
 * A capture is one uncompressed WARC file: a `warcinfo` record naming the
 * capturing software and the legal basis, then for each fetched resource a
 * `request` and a `response` record (the HTTP message as exchanged), then a
 * `resource` record for the screenshot when one was taken and a `metadata`
 * record with the capture's hashes. Every record carries a block digest
 * (`WARC-Block-Digest: sha256:<base32>`), so the file can be checked with
 * standard WARC tools as well as by its SHA-256 in custody.
 */
export interface WarcRecordInput {
  type: 'warcinfo' | 'request' | 'response' | 'resource' | 'metadata';
  targetUri?: string;
  date: Date;
  contentType: string;
  block: Buffer;
  concurrentTo?: string;
  extra?: Record<string, string>;
}

export interface WarcRecordSummary {
  id: string;
  type: string;
  targetUri: string | null;
  date: string;
  contentType: string | null;
  length: number;
  blockDigest: string | null;
  /** For response records: the HTTP status and the response's own media type. */
  httpStatus: number | null;
  httpContentType: string | null;
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(b: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const x of b) {
    value = (value << 8) | x; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export const blockDigest = (b: Buffer) => `sha256:${base32(createHash('sha256').update(b).digest())}`;

/** A header value without line breaks (a header never splits a record). */
const clean = (v: string) => v.replace(/[\r\n]+/g, ' ').slice(0, 4000);
const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

export function warcRecord(r: WarcRecordInput): { id: string; bytes: Buffer } {
  const id = `<urn:uuid:${randomUUID()}>`;
  const head: [string, string][] = [
    ['WARC-Type', r.type], ['WARC-Record-ID', id], ['WARC-Date', iso(r.date)],
    ...(r.targetUri ? [['WARC-Target-URI', clean(r.targetUri)] as [string, string]] : []),
    ...(r.concurrentTo ? [['WARC-Concurrent-To', r.concurrentTo] as [string, string]] : []),
    ...Object.entries(r.extra ?? {}).map(([k, v]) => [k, clean(v)] as [string, string]),
    ['WARC-Block-Digest', blockDigest(r.block)], ['Content-Type', clean(r.contentType)], ['Content-Length', String(r.block.length)],
  ];
  const text = `WARC/1.1\r\n${head.map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`;
  return { id, bytes: Buffer.concat([Buffer.from(text, 'utf8'), r.block, Buffer.from('\r\n\r\n', 'latin1')]) };
}

/** The HTTP request message as sent (method, path, headers). */
export function httpRequestBlock(url: URL, headers: [string, string][]): Buffer {
  const lines = [`GET ${url.pathname}${url.search} HTTP/1.1`, `host: ${url.host}`,
    ...headers.filter(([k]) => k.toLowerCase() !== 'host').map(([k, v]) => `${k}: ${clean(v)}`)];
  return Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1');
}

/** The HTTP response message as received: status line, headers as sent, the body. */
export function httpResponseBlock(status: number, statusText: string, httpVersion: string, headers: [string, string][], body: Buffer): Buffer {
  const lines = [`HTTP/${httpVersion || '1.1'} ${status} ${clean(statusText)}`.trimEnd(), ...headers.map(([k, v]) => `${k}: ${clean(v)}`)];
  return Buffer.concat([Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1'), body]);
}

/**
 * The records of a WARC file, for the viewer: their headers and sizes,
 * never their content (a captured page is never rendered). Stops at the
 * first malformed record.
 */
export function listWarcRecords(b: Buffer, max = 500): WarcRecordSummary[] {
  const out: WarcRecordSummary[] = [];
  let pos = 0;
  while (pos < b.length && out.length < max) {
    const end = b.indexOf('\r\n\r\n', pos, 'latin1');
    if (end < 0) break;
    const head = b.toString('utf8', pos, end).split('\r\n');
    if (!/^WARC\/1\.[01]$/.test(head[0] ?? '')) break;
    const h = new Map<string, string>();
    for (const line of head.slice(1)) {
      const i = line.indexOf(':');
      if (i > 0) h.set(line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim());
    }
    const length = Number(h.get('content-length') ?? NaN);
    if (!Number.isSafeInteger(length) || length < 0 || end + 4 + length > b.length) break;
    const block = b.subarray(end + 4, end + 4 + length);
    let httpStatus: number | null = null, httpContentType: string | null = null;
    if (h.get('warc-type') === 'response') {
      const he = block.indexOf('\r\n\r\n', 0, 'latin1');
      const lines = block.toString('latin1', 0, he < 0 ? Math.min(block.length, 8192) : he).split('\r\n');
      const m = /^HTTP\/\d(?:\.\d)? (\d{3})/.exec(lines[0] ?? '');
      httpStatus = m ? Number(m[1]) : null;
      const ct = lines.find((l) => /^content-type:/i.test(l));
      httpContentType = ct ? ct.slice(ct.indexOf(':') + 1).trim().split(';')[0]!.toLowerCase().slice(0, 100) : null;
    }
    out.push({ id: h.get('warc-record-id') ?? '', type: h.get('warc-type') ?? '', targetUri: h.get('warc-target-uri') ?? null, date: h.get('warc-date') ?? '',
      contentType: h.get('content-type') ?? null, length, blockDigest: h.get('warc-block-digest') ?? null, httpStatus, httpContentType });
    pos = end + 4 + length + 4;
  }
  return out;
}

/** Checks every record's block digest. Returns the ids of records that do not match. */
export function verifyWarcDigests(b: Buffer): string[] {
  const bad: string[] = [];
  let pos = 0;
  for (const r of listWarcRecords(b, 100_000)) {
    const end = b.indexOf('\r\n\r\n', pos, 'latin1');
    const block = b.subarray(end + 4, end + 4 + r.length);
    if (r.blockDigest && r.blockDigest !== blockDigest(block)) bad.push(r.id);
    pos = end + 4 + r.length + 4;
  }
  return bad;
}
