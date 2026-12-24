import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import type { KeyService } from '../keys/key-service';

/**
 * The control evidence collectors (M22, migration 0061; review item 206).
 * Each mechanism's evidence comes from the database (global.
 * collect_control_evidence_db, counts only) or from the CI and operations
 * artefacts in CONTROL_EVIDENCE_ARTEFACTS_DIR (the release-evidence layout),
 * or both. What is not there is recorded as missing, never invented; the
 * database timestamps, hashes and chains every item.
 *
 * Evidence FOR a control is not a certification: THYRON holds none.
 */
export type EvidenceStatus = 'collected' | 'attention' | 'missing';
export interface Collected { mechanism: string; status: EvidenceStatus; source: string; summary: Record<string, unknown> }
export interface CollectorDeps { artefactsDir: string | null; keyService: KeyService | null; now?: () => Date }

export const MECHANISMS = ['rls_tests', 'audit_chain', 'backups', 'restore_tests', 'access_reviews', 'change_approvals', 'vulnerability_scans',
  'policy_checks', 'training_records', 'key_management'] as const;
export type Mechanism = (typeof MECHANISMS)[number];

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** The newest release folder (semantic version order; a pre-release before its release). */
export async function latestRelease(dir: string): Promise<string | null> {
  let names: string[];
  try { names = await readdir(dir); } catch { return null; }
  const rel = names.map((n) => ({ n, m: SEMVER.exec(n) })).filter((x) => x.m);
  rel.sort((a, b) => {
    for (let i = 1; i <= 3; i++) { const d = Number(a.m![i]) - Number(b.m![i]); if (d) return d; }
    if (!a.m![4] !== !b.m![4]) return a.m![4] ? -1 : 1;
    return (a.m![4] ?? '').localeCompare(b.m![4] ?? '');
  });
  return rel.length ? rel[rel.length - 1]!.n : null;
}

async function readJson(dir: string, rel: string): Promise<{ data: Record<string, unknown>; sha256: string; modified: string } | null> {
  try {
    const bytes = await readFile(join(dir, rel));
    const s = await stat(join(dir, rel));
    return { data: JSON.parse(bytes.toString('utf8')) as Record<string, unknown>, sha256: createHash('sha256').update(bytes).digest('hex'), modified: s.mtime.toISOString() };
  } catch {
    return null;
  }
}

/** A release-gate suite result (thyron.suite-result): its outcome, counts and the hashes that identify it. */
async function suite(dir: string, release: string, id: string) {
  const r = await readJson(dir, join(release, 'suites', `${id}.json`));
  if (!r) return null;
  const d = r.data;
  return {
    passed: d.exit_code === 0 && d.timed_out !== true && Number(d.failed_count ?? 0) === 0,
    summary: { suite: id, release, commit: d.commit ?? null, finished_at: d.finished_at ?? null, exit_code: d.exit_code ?? null,
      ok_count: d.ok_count ?? null, failed_count: d.failed_count ?? null, log_sha256: d.log_sha256 ?? null, result_sha256: r.sha256 },
  };
}

async function suitesEvidence(mechanism: Mechanism, dir: string | null, ids: string[]): Promise<Collected> {
  if (!dir) return { mechanism, status: 'missing', source: 'artefacts', summary: { reason: 'no artefact folder is configured (CONTROL_EVIDENCE_ARTEFACTS_DIR)' } };
  const release = await latestRelease(dir);
  if (!release) return { mechanism, status: 'missing', source: 'artefacts', summary: { reason: 'no release folder in the artefacts' } };
  const results = await Promise.all(ids.map((id) => suite(dir, release, id)));
  const present = results.filter((r): r is NonNullable<typeof r> => r !== null);
  const missing = ids.filter((_id, i) => results[i] === null);
  const status: EvidenceStatus = present.length === 0 ? 'missing' : present.every((r) => r.passed) && missing.length === 0 ? 'collected' : 'attention';
  return { mechanism, status, source: `artefacts/${release}/suites`, summary: { release, suites: present.map((r) => ({ ...r.summary, passed: r.passed })), missing_suites: missing } };
}

async function backupsEvidence(dir: string | null, now: Date): Promise<Collected> {
  const mechanism = 'backups';
  if (!dir) return { mechanism, status: 'missing', source: 'artefacts', summary: { reason: 'no artefact folder is configured (CONTROL_EVIDENCE_ARTEFACTS_DIR)' } };
  const r = await readJson(dir, join('operations', 'backup-report.json'));
  if (!r) return { mechanism, status: 'missing', source: 'artefacts/operations/backup-report.json', summary: { reason: 'the backup job has written no report' } };
  const d = r.data;
  const finished = typeof d.finished_at === 'string' ? Date.parse(d.finished_at) : NaN;
  const ageHours = Number.isFinite(finished) ? Math.round((now.getTime() - finished) / 3_600_000) : null;
  const ok = d.format === 'thyron.backup-report/1' && d.status === 'succeeded' && d.encrypted === true && ageHours !== null && ageHours <= 26;
  return { mechanism, status: ok ? 'collected' : 'attention', source: 'artefacts/operations/backup-report.json',
    summary: { finished_at: d.finished_at ?? null, status: d.status ?? null, encrypted: d.encrypted ?? null, size_bytes: d.size_bytes ?? null,
      target: typeof d.target === 'string' ? d.target.slice(0, 100) : null, age_hours: ageHours, report_sha256: r.sha256 } };
}

const SEVERE = new Set(['critical', 'high']);

async function vulnerabilityEvidence(c: PoolClient, dir: string | null): Promise<Collected> {
  const mechanism = 'vulnerability_scans';
  const intake = (await c.query('SELECT global.vulnerability_report_summary() AS s')).rows[0].s as Record<string, unknown>;
  const summary: Record<string, unknown> = { disclosure_intake: intake };
  let status: EvidenceStatus = 'missing';
  let source = 'database';
  const release = dir ? await latestRelease(dir) : null;
  if (dir && release) {
    const pentest = await readJson(dir, join(release, 'security', 'pentest-findings.json'));
    if (pentest) {
      const findings = (Array.isArray(pentest.data.findings) ? pentest.data.findings : []) as { severity?: string; status?: string }[];
      const open = findings.filter((f) => f.status !== 'fixed' && f.status !== 'accepted' && f.status !== 'closed');
      summary.penetration_test_register = { release, findings: findings.length, open: open.length,
        open_critical_or_high: open.filter((f) => SEVERE.has(String(f.severity))).length, register_sha256: pentest.sha256 };
    }
    const audit = await readJson(dir, join(release, 'security', 'dependency-audit.json'));
    if (audit) {
      const v = ((audit.data.metadata as { vulnerabilities?: Record<string, number> } | undefined)?.vulnerabilities) ?? {};
      summary.dependency_audit = { release, vulnerabilities: v, audit_sha256: audit.sha256 };
    }
    if (pentest || audit) {
      source = `artefacts/${release}/security`;
      const severe = Number((summary.penetration_test_register as { open_critical_or_high?: number } | undefined)?.open_critical_or_high ?? 0)
        + Number((summary.dependency_audit as { vulnerabilities?: Record<string, number> } | undefined)?.vulnerabilities?.critical ?? 0)
        + Number((summary.dependency_audit as { vulnerabilities?: Record<string, number> } | undefined)?.vulnerabilities?.high ?? 0);
      status = severe > 0 ? 'attention' : 'collected';
    }
  }
  if (status === 'missing') summary.reason = dir ? 'no dependency audit or penetration-test register in the latest release\'s artefacts' : 'no artefact folder is configured';
  const untriaged = Number((intake as { untriaged_over_7_days?: number }).untriaged_over_7_days ?? 0);
  if (untriaged > 0 && status === 'collected') status = 'attention';
  return { mechanism, status, source, summary };
}

async function databaseEvidence(c: PoolClient, mechanism: Mechanism): Promise<{ status: EvidenceStatus; summary: Record<string, unknown> }> {
  const r = (await c.query('SELECT status, summary FROM global.collect_control_evidence_db($1)', [mechanism])).rows[0];
  return { status: r.status, summary: r.summary };
}

/** Collects one mechanism's evidence (inside a staff transaction as thyron_platform_admin). */
export async function collectOne(c: PoolClient, mechanism: Mechanism, deps: CollectorDeps): Promise<Collected> {
  const now = deps.now?.() ?? new Date();
  switch (mechanism) {
    case 'rls_tests': return suitesEvidence(mechanism, deps.artefactsDir, ['database', 'core-api-integration']);
    case 'restore_tests': return suitesEvidence(mechanism, deps.artefactsDir, ['restore-check']);
    case 'policy_checks': return suitesEvidence(mechanism, deps.artefactsDir, ['infra-policies']);
    case 'backups': return backupsEvidence(deps.artefactsDir, now);
    case 'vulnerability_scans': return vulnerabilityEvidence(c, deps.artefactsDir);
    case 'key_management': {
      const d = await databaseEvidence(c, mechanism);
      const reachable = deps.keyService ? await deps.keyService.health().catch(() => false) : null;
      return { mechanism, status: reachable === false ? 'attention' : d.status, source: 'database',
        summary: { ...d.summary, key_service: deps.keyService?.kind ?? null, key_service_reachable: reachable } };
    }
    default: {
      const d = await databaseEvidence(c, mechanism);
      return { mechanism, status: d.status, source: 'database', summary: d.summary };
    }
  }
}

/** Collects and records every mechanism's evidence. */
export async function collectAndRecord(c: PoolClient, deps: CollectorDeps, only?: Mechanism[]) {
  const out = [];
  for (const m of only ?? MECHANISMS) {
    const e = await collectOne(c, m, deps);
    out.push((await c.query('SELECT * FROM global.record_control_evidence($1, $2, $3, $4)', [e.mechanism, e.status, e.source, JSON.stringify(e.summary)])).rows[0]);
  }
  return out;
}
