import { createHash } from 'node:crypto';

/**
 * The customer-verifiable audit chain (M22, review item 212): a segment of a
 * tenant's own hash chain (migration 0007), exported with every field as
 * text exactly as the database hashed it, so the customer re-computes and
 * checks it offline with the published verifier (tools/audit-chain-verifier,
 * TypeScript and Python, no dependencies). The format is documented in
 * tools/audit-chain-verifier/FORMAT.md; this file and both verifiers must
 * agree on it, and the tests check that they do.
 */
export const AUDIT_CHAIN_FORMAT = 'thyron.audit-chain/1';
/** The hashed fields, in order: row_hash = SHA-256(UTF-8(join('|', the non-null ones))). */
export const HASHED_FIELDS = ['chain_id', 'seq', 'tenant_id', 'workspace_id', 'actor_type', 'actor_id', 'action', 'object_type', 'object_id', 'outcome',
  'reason', 'request_id', 'ip_address', 'details', 'occurred_at', 'prev_hash'] as const;
export const ZERO_HASH = '0'.repeat(64);

export type ExportedEvent = { [K in typeof HASHED_FIELDS[number]]: string | null } & { row_hash: string };

export interface AuditChainExport {
  format: typeof AUDIT_CHAIN_FORMAT;
  chain_id: string;
  exported_at: string;
  segment: { from_seq: number; to_seq: number; anchor_prev_hash: string | null; events: number };
  head: { last_seq: number | null; last_hash: string | null };
  hash: { algorithm: 'sha256'; encoding: 'utf-8'; separator: '|'; nulls: 'omitted'; fields: readonly string[] };
  events: ExportedEvent[];
  /** SHA-256 of the canonical JSON of the document without this member: detects corruption in transit, not a signature. */
  export_sha256: string;
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** JSON with keys sorted and no whitespace (the same canonical form as the case-export format). */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

export function rowHash(e: Record<string, string | null>): string {
  return sha256(HASHED_FIELDS.map((f) => e[f]).filter((x): x is string => x !== null && x !== undefined).join('|'));
}

export interface SegmentRow {
  chain_id: string; seq_text: string; tenant_id: string | null; workspace_id: string | null; actor_type: string; actor_id: string | null; action: string;
  object_type: string; object_id: string | null; outcome: string; reason: string | null; request_id: string | null; ip_address: string | null; details: string;
  occurred_at: string; prev_hash: string; row_hash: string; head_seq: string | number | null; head_hash: string | null;
}

export function buildExport(chainId: string, from: number, to: number, rows: SegmentRow[], head: { last_seq: number | null; last_hash: string | null }, at: Date): AuditChainExport {
  const events: ExportedEvent[] = rows.map((r) => ({
    chain_id: r.chain_id, seq: r.seq_text, tenant_id: r.tenant_id, workspace_id: r.workspace_id, actor_type: r.actor_type, actor_id: r.actor_id, action: r.action,
    object_type: r.object_type, object_id: r.object_id, outcome: r.outcome, reason: r.reason, request_id: r.request_id, ip_address: r.ip_address, details: r.details,
    occurred_at: r.occurred_at, prev_hash: r.prev_hash, row_hash: r.row_hash,
  }));
  const doc: Omit<AuditChainExport, 'export_sha256'> = {
    format: AUDIT_CHAIN_FORMAT, chain_id: chainId, exported_at: at.toISOString(),
    segment: { from_seq: from, to_seq: rows.length ? Number(rows[rows.length - 1]!.seq_text) : to, anchor_prev_hash: events[0]?.prev_hash ?? null, events: events.length },
    head, hash: { algorithm: 'sha256', encoding: 'utf-8', separator: '|', nulls: 'omitted', fields: HASHED_FIELDS }, events,
  };
  return { ...doc, export_sha256: sha256(canonicalJson(doc)) };
}

/** The verifier's checks, in the same order as the published tools; an empty list means intact. */
export function verifyExport(x: AuditChainExport): string[] {
  const problems: string[] = [];
  if (x.format !== AUDIT_CHAIN_FORMAT) return [`unknown format ${String(x.format)}`];
  const { export_sha256: claimed, ...rest } = x;
  if (sha256(canonicalJson(rest)) !== claimed) problems.push('the document does not match its export_sha256');
  let expectedSeq = x.segment.from_seq;
  let prev = x.segment.from_seq === 1 ? ZERO_HASH : x.segment.anchor_prev_hash;
  for (const e of x.events) {
    if (e.chain_id !== x.chain_id) problems.push(`seq ${e.seq}: another chain`);
    if (Number(e.seq) !== expectedSeq) problems.push(`seq ${e.seq}: expected ${expectedSeq} (a row is missing or out of order)`);
    if (e.prev_hash !== prev) problems.push(`seq ${e.seq}: does not follow the previous row`);
    if (rowHash(e) !== e.row_hash) problems.push(`seq ${e.seq}: its fields do not match its row_hash`);
    prev = e.row_hash;
    expectedSeq = Number(e.seq) + 1;
  }
  if (x.events.length !== x.segment.events) problems.push('the number of events differs from the segment');
  const last = x.events[x.events.length - 1];
  if (last && x.head.last_seq !== null && Number(last.seq) === x.head.last_seq && last.row_hash !== x.head.last_hash) {
    problems.push('the last row does not match the chain head');
  }
  return problems;
}
