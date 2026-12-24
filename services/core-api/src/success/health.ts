/**
 * Plain explanations of the customer health score (M22, review item 236):
 * commercial.customer_health (migration 0069) returns each component's
 * score, weight, rule and inputs; this says in words what was counted and
 * how it became the score, so the number is never a black box. Every rule
 * the database can return has an explanation here (a unit test checks it).
 */
export interface HealthComponent { code: string; score: number | null; weight: number; rule: string; inputs: Record<string, unknown> }
export interface Health { tenant_id: string; score: number | null; band: string; components: HealthComponent[]; weights_used?: number; method?: string }

const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const pct = (v: unknown) => (n(v) === null ? '-' : `${Math.round(Number(v) * 100)} %`);

export const HEALTH_RULES: Record<string, (i: Record<string, unknown>, score: number | null) => string> = {
  active_share_60: (i, s) => `${n(i.active_people_30d) ?? 0} of ${n(i.people_with_membership) ?? 0} people with a membership were active in the last 30 days `
    + `(${pct(i.active_share)}). Adoption rises linearly with that share and reaches 100 at 60 %${s === null ? '; no members, so no score' : ''}.`,
  core_activities_20_each: (i) => `${n(i.activities_used) ?? 0} of ${n(i.activities_total) ?? 5} core activities were used in the last 30 days `
    + `(publications ${n(i.publications) ?? 0}, approvals ${n(i.approvals) ?? 0}, alerts triaged ${n(i.alerts_triaged) ?? 0}, incidents handled ${n(i.incidents_handled) ?? 0}, `
    + `sources registered ${n(i.sources_registered) ?? 0}); each one used gives 20 points.`,
  deductions: (i) => `Starts at 100: minus 10 per failed or unresolved publishing job in 30 days (at most 40; ${n(i.failed_publishing_jobs_30d) ?? 0} found), `
    + `minus 20 per overdue invoice with a balance (at most 40; ${n(i.overdue_invoices) ?? 0} found), minus 10 per event that could not be delivered `
    + `(at most 20; ${n(i.dead_lettered_events) ?? 0} found).`,
  days_to_term_end: (i, s) => (s === null
    ? 'No licence in force, so renewal proximity has no score.'
    : `${n(i.days_to_end) ?? '-'} days to the nearest end of a licence term in force (${String(i.nearest_term_end ?? '-')}, standing: ${String(i.standing ?? '-')}; ${n(i.open_renewal_alerts) ?? 0} open renewal alerts). More than 180 days gives 100, more than 90 gives 70, `
      + 'more than 30 gives 40, less gives 10; a licence in its grace period gives 0.'),
};

export const HEALTH_BANDS = 'healthy at 70 or more, watch from 40, at risk below 40; no data when no component has data';

export function explainHealth(h: Health) {
  return {
    ...h,
    components: h.components.map((c) => ({ ...c, explanation: (HEALTH_RULES[c.rule] ?? (() => `Rule ${c.rule}.`))(c.inputs ?? {}, c.score) })),
    explanation: `${h.method ?? 'A weighted mean of the components that have data.'} Bands: ${HEALTH_BANDS}. Built from the customer's own records `
      + '(memberships, activity, publishing jobs, invoices, events and licences); the training sandbox is left out.',
  };
}
