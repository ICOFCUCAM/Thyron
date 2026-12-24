import { z } from 'zod';

/**
 * Structured analytic techniques kept with a case (M21, review item 146):
 * Analysis of Competing Hypotheses (ACH) and the Key Assumptions Check. The
 * content is the analyst's; the server checks its shape (the database checks
 * it again, migration 0045) and computes the scores, so every saved version
 * carries the same, reproducible result.
 *
 * ACH, after Heuer: each item of evidence is rated against each hypothesis
 * as very_consistent, consistent, neutral (or not applicable), inconsistent
 * or very_inconsistent (Heuer's CC, C, N, I, II). Hypotheses are ranked by
 * their weighted inconsistency (inconsistent = 1, very_inconsistent = 2,
 * scaled by the item's weight): the
 * hypothesis with the least evidence against it ranks first. Consistent
 * evidence is shown but never scored, as the method requires.
 */
const id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,40}$/, 'must be a short identifier');
const textOf = (max: number) => z.string().trim().min(1).max(max);
const RATING = ['very_consistent', 'consistent', 'neutral', 'inconsistent', 'very_inconsistent'] as const;

export const AchContent = z.strictObject({
  question: textOf(1000),
  hypotheses: z.array(z.strictObject({ id, text: textOf(1000) })).min(2).max(12),
  evidence: z.array(z.strictObject({
    id, text: textOf(1000),
    /** A case record this item rests on (a finding, an evidence item or a note), when it does. */
    record: z.strictObject({ type: z.enum(['finding', 'evidence', 'note']), id: z.guid() }).optional(),
    credibility: z.enum(['low', 'medium', 'high']).default('medium'),
    relevance: z.enum(['low', 'medium', 'high']).default('medium'),
  })).max(100),
  /** matrix[evidence id][hypothesis id] = rating; missing cells are N. */
  matrix: z.record(z.string(), z.record(z.string(), z.enum(RATING))),
  conclusion: z.string().trim().max(4000).optional(),
}).superRefine((c, ctx) => {
  const hs = new Set(c.hypotheses.map((h) => h.id));
  const es = new Set(c.evidence.map((e) => e.id));
  if (hs.size !== c.hypotheses.length) ctx.addIssue({ code: 'custom', path: ['hypotheses'], message: 'hypothesis ids must be unique' });
  if (es.size !== c.evidence.length) ctx.addIssue({ code: 'custom', path: ['evidence'], message: 'evidence ids must be unique' });
  for (const [e, row] of Object.entries(c.matrix)) {
    if (!es.has(e)) ctx.addIssue({ code: 'custom', path: ['matrix', e], message: 'is not an evidence id' });
    for (const h of Object.keys(row)) if (!hs.has(h)) ctx.addIssue({ code: 'custom', path: ['matrix', e, h], message: 'is not a hypothesis id' });
  }
});
export type AchContent = z.infer<typeof AchContent>;

export const KacContent = z.strictObject({
  judgement: textOf(2000),
  assumptions: z.array(z.strictObject({
    id, text: textOf(1000),
    status: z.enum(['solid', 'caveated', 'unsupported']),
    rationale: z.string().trim().max(2000).default(''),
    /** What would show the assumption to be wrong. */
    indicators: z.string().trim().max(2000).default(''),
  })).min(1).max(50),
}).superRefine((c, ctx) => {
  if (new Set(c.assumptions.map((a) => a.id)).size !== c.assumptions.length) ctx.addIssue({ code: 'custom', path: ['assumptions'], message: 'assumption ids must be unique' });
});
export type KacContent = z.infer<typeof KacContent>;

export type Technique = 'competing_hypotheses' | 'key_assumptions';

const WEIGHT = { low: 0.5, medium: 1, high: 1.5 } as const;

export function scoreAch(c: AchContent) {
  const rows = c.hypotheses.map((h) => {
    let inconsistency = 0, consistent = 0, inconsistent = 0;
    for (const e of c.evidence) {
      const r = c.matrix[e.id]?.[h.id] ?? 'neutral';
      const w = WEIGHT[e.credibility] * WEIGHT[e.relevance];
      if (r === 'inconsistent') { inconsistency += w; inconsistent++; }
      if (r === 'very_inconsistent') { inconsistency += 2 * w; inconsistent++; }
      if (r === 'consistent' || r === 'very_consistent') consistent++;
    }
    return { hypothesis_id: h.id, inconsistency: Math.round(inconsistency * 100) / 100, consistent, inconsistent };
  });
  const ranking = [...rows].sort((a, b) => a.inconsistency - b.inconsistency || a.hypothesis_id.localeCompare(b.hypothesis_id)).map((r) => r.hypothesis_id);
  // Evidence that rates every hypothesis alike does not help tell them apart (Heuer's "diagnosticity").
  const nonDiagnostic = c.evidence.filter((e) => new Set(c.hypotheses.map((h) => c.matrix[e.id]?.[h.id] ?? 'neutral')).size === 1).map((e) => e.id);
  return { method: 'ach-weighted-inconsistency/1', scores: rows, ranking, non_diagnostic_evidence: nonDiagnostic };
}

export function scoreKac(c: KacContent) {
  const count = (s: string) => c.assumptions.filter((a) => a.status === s).length;
  return { method: 'key-assumptions/1', solid: count('solid'), caveated: count('caveated'), unsupported: count('unsupported'),
    unsupported_ids: c.assumptions.filter((a) => a.status === 'unsupported').map((a) => a.id) };
}

/** The checked content and its computed result, or throws a ZodError. */
export function analyse(technique: Technique, content: unknown): { content: AchContent | KacContent; computed: Record<string, unknown> } {
  if (technique === 'competing_hypotheses') {
    const c = AchContent.parse(content);
    return { content: c, computed: scoreAch(c) };
  }
  const c = KacContent.parse(content);
  return { content: c, computed: scoreKac(c) };
}
