import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { commercialLifecycleSpacingSeconds, loadConfig } from '../../src/config/config';
import { CommercialLifecycleRunner, recordLicenceMetrics } from '../../src/global/commercial-lifecycle.runner';
import { CAPACITIES, DOCUMENT_TYPES } from '../../src/global/contract-lifecycle.controller';
import { problemFromDatabase } from '../../src/http/pg-errors';
import { MetricsRegistry } from '../../src/metrics/registry';

// Milestone M18: the contract lifecycle (migration 0035; specification 11 §4.2, §9, §10.3, §16, §17).
const root = join(__dirname, '../../../..');
const m0004 = readFileSync(join(root, 'database/migrations/0004_commercial_billing.sql'), 'utf8');
const m0035 = readFileSync(join(root, 'database/migrations/0035_contract_lifecycle.sql'), 'utf8');
const raised = (code: string, hint: string) => ({ code, hint, routine: 'exec_stmt_raise', message: 'refused' });
const silent = { info: () => undefined, error: () => undefined } as never;

describe('the API, the database and the monitoring name the same things', () => {
  it('the 14 §9.1 document types', () => {
    const m = /document_type text NOT NULL CHECK \(document_type IN \(([^)]*)\)\)/.exec(m0004);
    expect(m).not.toBeNull();
    expect(m![1]!.split(',').map((v) => v.trim().replace(/'/g, ''))).toEqual([...DOCUMENT_TYPES]);
    expect(DOCUMENT_TYPES).toHaveLength(14);
  });

  it('the approval capacities', () => {
    const block = /INSERT INTO global\.approval_capacities \(code, description\) VALUES([\s\S]*?);/.exec(m0035)![1]!;
    expect([...block.matchAll(/\('([a-z_]+)',/g)].map((x) => x[1])).toEqual([...CAPACITIES]);
  });

  it('the SLOs a commitment links to are the platform SLOs of slos.yaml, with their objectives and windows', () => {
    const yaml = parse(readFileSync(join(root, 'infra/monitoring/slos/slos.yaml'), 'utf8')) as { slos: { id: string; objective: number; window: string }[] };
    const block = /INSERT INTO global\.service_level_objectives \(code, objective, window_days\) VALUES([\s\S]*?);/.exec(m0035)![1]!;
    // Later migrations add SLOs with their own INSERT (M22: synthetic-journeys in 0066).
    const later = readFileSync(join(root, 'database/migrations/0066_reliability_operations.sql'), 'utf8');
    const added = [...later.matchAll(/INSERT INTO global\.service_level_objectives \(code, objective, window_days\) VALUES([\s\S]*?);/g)].map((x) => x[1]!).join(',');
    const db = [...(block + ',' + added).matchAll(/\('([a-z0-9-]+)', ([0-9.]+), ([0-9]+)\)/g)].map((x) => ({ id: x[1], objective: Number(x[2]), days: Number(x[3]) }));
    const want = yaml.slos.map((s) => ({ id: s.id, objective: Number(s.objective), days: Number(/^(\d+)d$/.exec(s.window)![1]) }));
    expect(db.sort((a, b) => a.id!.localeCompare(b.id!))).toEqual(want.sort((a, b) => a.id.localeCompare(b.id)));
  });

  it('every licence series the commercial alert rules read is one the runner publishes', () => {
    const rules = readFileSync(join(root, 'infra/monitoring/rules/commercial.yaml'), 'utf8');
    const used = new Set([...rules.matchAll(/\b(thyron_(?:licence|commercial_lifecycle)_[a-z_]+)/g)].map((x) => x[1]!));
    const r = new MetricsRegistry();
    recordLicenceMetrics(r, [
      { licence_id: 'l1', licence_model: 'subscription', standing: 'in_term', national_environment: 'AA', term_end: '2027-03-31', grace_end: '2027-04-30',
        maintenance_standing: 'not_applicable', maintenance_end: null, open_alerts: 1, last_run_at: null },
      { licence_id: 'l2', licence_model: 'perpetual', standing: 'in_term', national_environment: 'BB', term_end: null, grace_end: null,
        maintenance_standing: 'current', maintenance_end: '2027-01-01', open_alerts: 0, last_run_at: null }], new Date('2026-12-01T00:00:00Z'));
    const text = r.render();
    for (const name of used) expect(text).toMatch(new RegExp(`^${name}[{ ]`, 'm'));
  });
});

describe('licence metrics', () => {
  const row = { licence_id: 'l1', licence_model: 'subscription', standing: 'in_grace', national_environment: 'AA', term_end: '2026-11-30',
    grace_end: '2026-12-30', maintenance_standing: 'not_applicable', maintenance_end: null, open_alerts: 2, last_run_at: null };

  it('publishes standings, dates as Unix time at the start of the UTC day, open alerts and the last run', () => {
    const r = new MetricsRegistry();
    recordLicenceMetrics(r, [row], new Date('2026-12-01T10:00:00Z'));
    const t = r.render();
    expect(t).toMatch(/thyron_licence_standing\{[^}]*licence_id="l1"[^}]*standing="in_grace"[^}]*\} 1/);
    expect(t).toMatch(new RegExp(`thyron_licence_term_end_timestamp_seconds\\{[^}]*\\} ${Date.UTC(2026, 10, 30) / 1000}`));
    expect(t).toMatch(new RegExp(`thyron_licence_grace_end_timestamp_seconds\\{[^}]*\\} ${Date.UTC(2026, 11, 30) / 1000}`));
    expect(t).toMatch(/thyron_licence_renewal_alerts_open\{[^}]*\} 2/);
    expect(t).toMatch(new RegExp(`thyron_commercial_lifecycle_last_run_timestamp_seconds ${Date.UTC(2026, 11, 1, 10) / 1000}`));
    expect(t).not.toMatch(/thyron_licence_maintenance_end_timestamp_seconds\{/);
  });

  it('replaces the series whole: a licence no longer reported disappears', () => {
    const r = new MetricsRegistry();
    recordLicenceMetrics(r, [row], null);
    recordLicenceMetrics(r, [], null);
    expect(r.render()).not.toMatch(/licence_id="l1"/);
  });

  it('names no customer', () => {
    const r = new MetricsRegistry();
    recordLicenceMetrics(r, [{ ...row, licence_model: 'perpetual', maintenance_standing: 'lapsed', maintenance_end: '2026-10-01' }], null);
    expect(r.render()).not.toMatch(/tenant|legal_name|display_name/);
  });
});

describe('the contract-lifecycle check', () => {
  const base = { DATABASE_URL: 'postgres://app@db/thyron', OIDC_ISSUER: 'https://id.example.test', OIDC_AUDIENCE: 'thyron-api', OIDC_JWKS_URI: 'https://id.example.test/jwks' };

  it('is off without its own login', async () => {
    const runner = new CommercialLifecycleRunner(null, { region: null, minSpacingSeconds: 3240 }, silent, null);
    expect(runner.enabled).toBe(false);
    await expect(runner.runOnce()).resolves.toEqual({ status: 'off', run_id: null, results: {} });
  });

  it('never runs on a data plane', () => {
    expect(() => loadConfig({ ...base, THYRON_PLANE: 'data', THYRON_REGION: 'region-a', COMMERCIAL_LIFECYCLE_DATABASE_URL: 'postgres://lc@db/thyron' }))
      .toThrow(/COMMERCIAL_LIFECYCLE_DATABASE_URL/);
  });

  it('runs about once per interval across regions', () => {
    const c = loadConfig({ ...base, COMMERCIAL_LIFECYCLE_INTERVAL_MS: '3600000' });
    expect(commercialLifecycleSpacingSeconds(c)).toBe(3240);
    expect(c.COMMERCIAL_LIFECYCLE_INTERVAL_MS).toBe(3600000);
  });

  it('runs inside its role, writes one audit record when something changed, and publishes', async () => {
    const queries: string[] = [];
    const client = { query: jest.fn(async (sql: string) => {
      queries.push(sql);
      if (sql.includes('run_lifecycle_check')) return { rows: [{ run_status: 'ran', run_id: 'r1', results: { alerts_opened: 1, amendments_applied: 0 } }] };
      if (sql.includes('lifecycle_snapshot')) return { rows: [{ licence_id: 'l1', licence_model: 'subscription', standing: 'in_term', national_environment: 'AA',
        term_end: '2027-01-31', grace_end: '2027-03-02', maintenance_standing: 'not_applicable', maintenance_end: null, open_alerts: 1, last_run_at: null }] };
      if (sql.includes('lifecycle_last_run')) return { rows: [{ at: new Date('2026-12-01T00:00:00Z') }] };
      return { rows: [] };
    }), release: jest.fn() };
    const pool = { connect: async () => client, end: async () => undefined } as never;
    const metrics = new MetricsRegistry();
    const runner = new CommercialLifecycleRunner(pool, { region: 'region-a', minSpacingSeconds: 3240 }, silent, metrics);
    const run = await runner.runOnce();
    expect(run).toEqual({ status: 'ran', run_id: 'r1', results: { alerts_opened: 1, amendments_applied: 0 } });
    expect(queries[1]).toBe('SET LOCAL ROLE thyron_commercial_lifecycle');
    expect(queries.filter((q) => /INSERT INTO compliance\.audit_events/.test(q))).toHaveLength(1);
    expect(queries.at(-1)).toBe('COMMIT');
    expect(metrics.render()).toMatch(/thyron_commercial_lifecycle_checks_total\{status="ran"\} 1/);
  });
});

describe('contract-lifecycle refusals', () => {
  it.each(['commercial.amendment_invalid', 'commercial.acceptance_evidence_required', 'commercial.decision_reference_required', 'commercial.approver_invalid'])(
    'a rule about the request itself (%s) is 422', (hint) => {
      const p = problemFromDatabase(raised('23514', hint))!;
      expect(p.getStatus()).toBe(422);
      expect(p.code).toBe(hint);
    });

  it.each([['23514', 'commercial.documents_missing', 409], ['23514', 'commercial.approval_required', 409], ['23514', 'commercial.two_person_rule', 409],
           ['23514', 'commercial.milestones_over_100', 409], ['23514', 'commercial.approved_by_derived', 409], ['42501', 'commercial.capacity_required', 403],
           ['42501', 'commercial.acceptor_required', 403]])(
    'a rule about the record\'s state or the caller (%s %s) keeps its status', (code, hint, status) => {
      const p = problemFromDatabase(raised(code, hint))!;
      expect(p.getStatus()).toBe(status);
      expect(p.code).toBe(hint);
    });
});
