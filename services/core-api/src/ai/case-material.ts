import type { PoolClient } from 'pg';
import type { CaseAnswer, TaskInput } from './agents';

/**
 * The records an AI case task reads (M21, review items 144 and 147). The
 * worker reads them in the requester's own context, so row-level security
 * and the case's need-to-know (migrations 0021, 0045, 0047) decide what is
 * visible, and every query also names the task's one case: nothing from
 * another case, workspace or tenant is ever read. Evidence is described by
 * its metadata only (number, description, type, hash); its bytes are never
 * sent to an AI provider.
 */
export interface CaseRecord { kind: string; id: string; label: string; text: string }

const clip = (s: string | null | undefined, n: number) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

export async function caseRecords(c: PoolClient, taskType: string, input: TaskInput): Promise<CaseRecord[]> {
  const caseId = input.case_id;
  if (!caseId) throw new Error('a case task names its case');
  const cs = (await c.query(`SELECT id, case_number, title, case_type, classification, status, opened_at FROM intelligence.cases WHERE id = $1`, [caseId])).rows[0];
  if (!cs) throw new Error('the case is not visible to the requester');
  const out: CaseRecord[] = [{ kind: 'case', id: cs.id, label: `${cs.case_number}`,
    text: `${clip(cs.title, 300)} (type ${cs.case_type}, ${cs.classification}, ${cs.status}, opened ${new Date(cs.opened_at).toISOString().slice(0, 10)})` }];
  // A briefing note is drafted from the findings an analyst selected, and from nothing else.
  if (taskType === 'briefing_note') {
    const f = (await c.query(`SELECT id, statement, confidence, status, created_at FROM intelligence.findings
      WHERE case_id = $1 AND id = ANY($2::uuid[]) AND status = 'released' ORDER BY created_at, id`, [caseId, input.finding_ids ?? []])).rows;
    for (const r of f) out.push({ kind: 'finding', id: r.id, label: `finding (${r.confidence} confidence, released)`, text: clip(r.statement, 2000) });
    return out;
  }
  const findings = (await c.query(`SELECT id, statement, confidence, status FROM intelligence.findings
    WHERE case_id = $1 AND status <> 'withdrawn' ORDER BY created_at, id LIMIT 60`, [caseId])).rows;
  for (const r of findings) out.push({ kind: 'finding', id: r.id, label: `finding (${r.confidence} confidence, ${r.status})`, text: clip(r.statement, 1500) });
  const evidence = (await c.query(`SELECT id, evidence_number, description, media_type, sha256, acquired_at, acquisition_method, derivation
    FROM intelligence.evidence_items WHERE case_id = $1 ORDER BY acquired_at, id LIMIT 60`, [caseId])).rows;
  for (const r of evidence) {
    out.push({ kind: 'evidence', id: r.id, label: `evidence ${r.evidence_number}`,
      text: `${clip(r.description, 600)} (${r.media_type ?? 'type unknown'}${r.derivation ? `, ${r.derivation} copy` : ''}, acquired ${new Date(r.acquired_at).toISOString().slice(0, 10)}`
        + `, method: ${clip(r.acquisition_method, 120)}, SHA-256 ${String(r.sha256).slice(0, 16)}…)` });
  }
  const notes = (await c.query(`SELECT id, body, parent_id, created_at FROM intelligence.case_notes
    WHERE case_id = $1 AND retracted_at IS NULL ORDER BY created_at, id LIMIT 60`, [caseId])).rows;
  for (const r of notes) out.push({ kind: 'note', id: r.id, label: `analyst note${r.parent_id ? ' (reply)' : ''}, ${new Date(r.created_at).toISOString().slice(0, 10)}`, text: clip(r.body, 1500) });
  const tasks = (await c.query(`SELECT id, title, description, status, due_on FROM intelligence.case_tasks WHERE case_id = $1 ORDER BY created_at, id LIMIT 40`, [caseId])).rows;
  for (const r of tasks) {
    out.push({ kind: 'task', id: r.id, label: `task (${r.status}${r.due_on ? `, due ${new Date(r.due_on).toISOString().slice(0, 10)}` : ''})`,
      text: `${clip(r.title, 300)}${r.description ? `: ${clip(r.description, 600)}` : ''}` });
  }
  const checklist = (await c.query(`SELECT id, label, status, note, required FROM intelligence.case_checklist_items WHERE case_id = $1 ORDER BY position LIMIT 60`, [caseId])).rows;
  for (const r of checklist) {
    out.push({ kind: 'checklist', id: r.id, label: `checklist item (${r.status}${r.required ? ', required' : ''})`, text: `${clip(r.label, 300)}${r.note ? ` — ${clip(r.note, 400)}` : ''}` });
  }
  const analyses = (await c.query(`SELECT a.id, a.technique, a.title, a.status, v.content, v.computed FROM intelligence.case_analyses a
    LEFT JOIN intelligence.case_analysis_versions v ON v.analysis_id = a.id AND v.version = a.current_version
    WHERE a.case_id = $1 ORDER BY a.created_at, a.id LIMIT 10`, [caseId])).rows;
  for (const r of analyses) {
    out.push({ kind: 'analysis', id: r.id, label: `${r.technique.replace('_', ' ')} (${r.status})`,
      text: `${clip(r.title, 300)}: ${clip(JSON.stringify(r.content ?? {}), 2500)}${r.computed && Object.keys(r.computed).length ? ` Scores: ${clip(JSON.stringify(r.computed), 600)}` : ''}` });
  }
  return out;
}

export interface CheckedCaseAnswer extends CaseAnswer {
  case_id: string;
  citations: { number: number; record_type: string; record_id: string; label: string }[];
  /** Points whose every cited number was not one of the records given: shown as unsupported, never as the case's. */
  unsupported_points: string[];
}

/**
 * Checks the model's citations against the records it was given: a number
 * that is not one of them is dropped; a point left without a valid citation
 * is moved to unsupported_points. Each cited number is mapped to its record.
 */
export function checkCaseAnswer(caseId: string, out: CaseAnswer, records: CaseRecord[]): CheckedCaseAnswer {
  const valid = (n: number) => Number.isInteger(n) && n >= 1 && n <= records.length;
  const points: CaseAnswer['points'] = [];
  const unsupported: string[] = [];
  const used = new Set<number>();
  for (const p of out.points) {
    const nums = [...new Set(p.record_numbers.filter(valid))];
    if (nums.length === 0) { unsupported.push(p.statement); continue; }
    nums.forEach((n) => used.add(n));
    points.push({ statement: p.statement, record_numbers: nums });
  }
  // Inline [Rn] references in the answer text that name no record are marked.
  const answer = out.answer.replace(/\[R(\d{1,4})\]/g, (m, n) => (valid(Number(n)) ? (used.add(Number(n)), m) : '[R?]'));
  const citations = [...used].sort((a, b) => a - b).map((n) => ({ number: n, record_type: records[n - 1]!.kind, record_id: records[n - 1]!.id, label: records[n - 1]!.label }));
  return { ...out, answer, points, case_id: caseId, citations, unsupported_points: unsupported,
    suspected_instructions: out.suspected_instructions.filter((s) => valid(s.record_number)) };
}
