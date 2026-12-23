// The rehearsal's results and its evidence report.
//
// A check is pass, fail, not_available (the environment lacks what it needs:
// infrastructure not built yet, a hook or credential not configured) or
// skipped (left out on request). A step passes only when every check passes;
// "not available" is never a pass.

export type Status = 'pass' | 'fail' | 'not_available' | 'skipped';

export interface Check { name: string; status: Status; detail?: string; ms?: number }

export interface StepResult {
  id: string;
  title: string;
  /** The M16 acceptance item it rehearses (roadmap §2.2). */
  acceptance: string;
  status: Status;
  checks: Check[];
  started_at: string;
  finished_at: string;
  /** Files written for this step under the report folder (logs, summaries). */
  artefacts: string[];
}

export type Outcome = 'passed' | 'failed' | 'incomplete';

export interface Report {
  format: 'thyron.rehearsal-report/1';
  run_id: string;
  environment: string;
  started_at: string;
  finished_at: string;
  commit: string | null;
  /** Addresses rehearsed (never credentials). */
  targets: Record<string, string | string[]>;
  sign_in: string;
  outcome: Outcome;
  steps: StepResult[];
  totals: Record<Status, number>;
}

export function stepStatus(checks: Check[]): Status {
  if (checks.length === 0) return 'not_available';
  if (checks.some((c) => c.status === 'fail')) return 'fail';
  if (checks.some((c) => c.status === 'not_available')) return 'not_available';
  if (checks.every((c) => c.status === 'skipped')) return 'skipped';
  return 'pass';
}

/** passed: every step that was asked for passed. failed: any step failed. incomplete: otherwise (some not available or skipped). */
export function outcomeOf(steps: StepResult[]): Outcome {
  if (steps.some((s) => s.status === 'fail')) return 'failed';
  if (steps.length > 0 && steps.every((s) => s.status === 'pass')) return 'passed';
  return 'incomplete';
}

export const EXIT = { passed: 0, failed: 1, usage: 2, incomplete: 3 } as const;

/**
 * Removes secrets from text that goes into the report: every value given
 * (tokens, passwords, one-time code secrets) and anything shaped like a
 * bearer token, a JWT or a URL's credentials.
 */
export function redactor(secrets: string[]): (s: string) => string {
  const values = [...new Set(secrets.filter((v) => v.length >= 6))].sort((a, b) => b.length - a.length);
  return (s: string) => {
    let out = s;
    for (const v of values) out = out.split(v).join('[redacted]');
    return out
      .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '[redacted-jwt]')
      .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]')
      .replace(/(\/\/[^/\s:@]+:)[^@\s/]+@/g, '$1[redacted]@');
  };
}

const ICON: Record<Status, string> = { pass: 'PASS', fail: 'FAIL', not_available: 'NOT AVAILABLE', skipped: 'SKIPPED' };

export function toMarkdown(r: Report): string {
  const lines = [
    `# Production rehearsal: ${r.environment}`,
    '',
    `**Outcome: ${r.outcome.toUpperCase()}**. Synthetic data only.`,
    '',
    '| Field | Value |',
    '|---|---|',
    `| Run | \`${r.run_id}\` |`,
    `| Started (UTC) | ${r.started_at} |`,
    `| Finished (UTC) | ${r.finished_at} |`,
    `| Commit of the harness | ${r.commit ?? 'unknown'} |`,
    `| Sign-in | ${r.sign_in} |`,
    ...Object.entries(r.targets).map(([k, v]) => `| ${k} | ${Array.isArray(v) ? v.join(', ') || 'none' : v} |`),
    '',
    `Steps: ${r.totals.pass} passed, ${r.totals.fail} failed, ${r.totals.not_available} not available, ${r.totals.skipped} skipped. ` +
      'A step that is not available is not a pass: the acceptance item it rehearses is still open.',
    '',
    '| Step | Acceptance item | Result |',
    '|---|---|---|',
    ...r.steps.map((s) => `| ${s.title} (\`${s.id}\`) | ${s.acceptance} | ${ICON[s.status]} |`),
    '',
  ];
  for (const s of r.steps) {
    lines.push(`## ${s.title}: ${ICON[s.status]}`, '', `${s.started_at} to ${s.finished_at}`, '', '| Check | Result | Detail |', '|---|---|---|');
    for (const c of s.checks) lines.push(`| ${c.name} | ${ICON[c.status]} | ${(c.detail ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')}${c.ms !== undefined ? ` (${c.ms} ms)` : ''} |`);
    if (s.artefacts.length) lines.push('', `Files: ${s.artefacts.map((a) => `\`${a}\``).join(', ')}`);
    lines.push('');
  }
  return lines.join('\n');
}
