// Builds a small, valid thyron.audit-chain/1 export at test time, the way the database hashes it (migration 0007, exported by 0058).
import { createHash } from 'node:crypto';
import { canonical, FIELDS, ZERO, type ChainExport } from '../src/verify-audit-chain.ts';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

export function sampleExport(from = 1, count = 4): ChainExport {
  const chain = 'a0000000-0000-0000-0000-000000000000';
  let prev = from === 1 ? ZERO : sha('the row before the segment');
  const anchor = prev;
  const events = [];
  for (let i = 0; i < count; i++) {
    const seq = from + i;
    const e: Record<string, string | null> = {
      chain_id: chain, seq: String(seq), tenant_id: chain, workspace_id: i % 2 ? null : 'a0000000-0000-0000-0000-00000000a001', actor_type: 'user',
      actor_id: '11111111-0000-0000-0000-0000000000a0', action: `test.action_${i}`, object_type: 'case', object_id: null, outcome: 'success', reason: null,
      request_id: i === 2 ? 'req-é-ü' : null, ip_address: i === 1 ? '192.0.2.1' : null, details: JSON.stringify({ n: i, note: 'Uganda, Kenya, Côte d\'Ivoire' }),
      occurred_at: `2026-12-24T10:0${i}:00.000000`, prev_hash: prev,
    };
    e.row_hash = sha(FIELDS.map((f) => e[f]).filter((x) => x !== null).join('|'));
    prev = e.row_hash;
    events.push(e);
  }
  const doc = { format: 'thyron.audit-chain/1', chain_id: chain, exported_at: '2026-12-24T12:00:00.000Z',
    segment: { from_seq: from, to_seq: from + count - 1, anchor_prev_hash: anchor, events: count },
    head: { last_seq: from + count - 1, last_hash: prev },
    hash: { algorithm: 'sha256', encoding: 'utf-8', separator: '|', nulls: 'omitted', fields: [...FIELDS] }, events };
  return { ...doc, export_sha256: sha(canonical(doc)) };
}

export function reseal(x: ChainExport): ChainExport {
  const { export_sha256: _drop, ...rest } = x;
  return { ...rest, export_sha256: sha(canonical(rest)) } as ChainExport;
}
