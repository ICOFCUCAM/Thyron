#!/usr/bin/env node
/**
 * THYRON audit-chain verifier (TypeScript). Checks an export of a customer's
 * own audit-chain segment (format thyron.audit-chain/1, see ../FORMAT.md)
 * offline, with nothing but Node.js 22.18 or later:
 *
 *   node src/verify-audit-chain.ts export.json [--expect-head <sha256>]
 *
 * Exit 0: intact. Exit 1: tampered, incomplete or out of order (each problem
 * is printed). Exit 2: the file could not be read as an export.
 * The Python verifier (verify_audit_chain.py) performs the same checks.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const FORMAT = 'thyron.audit-chain/1';
export const FIELDS = ['chain_id', 'seq', 'tenant_id', 'workspace_id', 'actor_type', 'actor_id', 'action', 'object_type', 'object_id', 'outcome',
  'reason', 'request_id', 'ip_address', 'details', 'occurred_at', 'prev_hash'] as const;
export const ZERO = '0'.repeat(64);

type Event = Record<string, string | null>;
export interface ChainExport {
  format: string; chain_id: string; exported_at?: string;
  segment: { from_seq: number; to_seq: number; anchor_prev_hash: string | null; events: number };
  head: { last_seq: number | null; last_hash: string | null };
  hash?: { fields?: string[] };
  events: Event[];
  export_sha256: string;
}

const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/** Sorted keys, no whitespace; the same as Python's json.dumps(sort_keys=True, separators=(',', ':'), ensure_ascii=False). */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}

export function rowHash(e: Event): string {
  return sha256(FIELDS.map((f) => e[f]).filter((x) => x !== null && x !== undefined).join('|'));
}

export function verify(x: ChainExport, expectHead?: string): string[] {
  if (!x || x.format !== FORMAT) return [`not a ${FORMAT} export`];
  const out: string[] = [];
  if (x.hash?.fields && x.hash.fields.join(',') !== FIELDS.join(',')) out.push('the export lists other hashed fields than this verifier knows');
  const { export_sha256: claimed, ...rest } = x;
  if (sha256(canonical(rest)) !== claimed) out.push('the document does not match its export_sha256 (changed after export)');
  let expected = x.segment.from_seq;
  let prev: string | null = x.segment.from_seq === 1 ? ZERO : x.segment.anchor_prev_hash;
  for (const e of x.events) {
    if (e.chain_id !== x.chain_id) out.push(`seq ${e.seq}: belongs to another chain`);
    if (Number(e.seq) !== expected) out.push(`seq ${e.seq}: expected ${expected} (a row is missing or out of order)`);
    if (e.prev_hash !== prev) out.push(`seq ${e.seq}: does not follow the previous row`);
    if (rowHash(e) !== e.row_hash) out.push(`seq ${e.seq}: its fields do not match its row_hash`);
    prev = e.row_hash ?? null;
    expected = Number(e.seq) + 1;
  }
  if (x.events.length !== x.segment.events) out.push('the number of events differs from the segment');
  const last = x.events[x.events.length - 1];
  if (last && x.head.last_seq !== null && Number(last.seq) === x.head.last_seq && last.row_hash !== x.head.last_hash) out.push('the last row does not match the chain head');
  if (expectHead !== undefined && (!last || last.row_hash !== expectHead)) out.push('the last row is not the head you expected');
  return out;
}

function main(argv: string[]): number {
  const file = argv[0];
  const i = argv.indexOf('--expect-head');
  const expectHead = i >= 0 ? argv[i + 1] : undefined;
  if (!file || file.startsWith('--')) { process.stderr.write('usage: verify-audit-chain.ts export.json [--expect-head <sha256>]\n'); return 2; }
  let doc: ChainExport;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { data?: ChainExport } & ChainExport;
    doc = raw.data && raw.data.format ? raw.data : raw;   // the API's envelope or the bare document
  } catch (e) {
    process.stderr.write(`cannot read ${file}: ${(e as Error).message}\n`);
    return 2;
  }
  const problems = verify(doc, expectHead);
  if (problems.length === 0) {
    process.stdout.write(`intact: chain ${doc.chain_id}, events ${doc.segment.from_seq} to ${doc.segment.to_seq} (${doc.events.length}), last hash ${doc.events.at(-1)?.row_hash ?? '-'}\n`);
    return 0;
  }
  for (const p of problems) process.stdout.write(`problem: ${p}\n`);
  return 1;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2)));
