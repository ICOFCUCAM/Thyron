import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, partnerExpirySpacingSeconds } from '../../src/config/config';
import { MetricsRegistry } from '../../src/metrics/registry';
import { PartnerExpiryRunner } from '../../src/global/partner-expiry.runner';
import { ARRANGEMENT_STATUSES, CERTIFICATION_STATUSES, ENGINEER_STATUSES, LEVELS, PARTNER_STATUSES, SCOPES, SUPPORT_TIERS, TERMS_STATUSES }
  from '../../src/global/partners.controller';
import { problemFromDatabase } from '../../src/http/pg-errors';

// Milestone M15: the certified-partner programme (migration 0030).
const raised = (code: string, hint: string) => ({ code, hint, routine: 'exec_stmt_raise', message: 'refused' });
const migration = readFileSync(join(__dirname, '../../../../database/migrations/0030_partner_programme.sql'), 'utf8');
const silent = { info: () => undefined, error: () => undefined } as never;

describe('partner refusals', () => {
  it.each(['partner.reason_required', 'partner.arrangement_period', 'partner.notice_invalid', 'partner.customer_environment'])(
    'a rule about the request itself (%s) is 422', (hint) => {
      const p = problemFromDatabase(raised('23514', hint))!;
      expect(p.getStatus()).toBe(422);
      expect(p.code).toBe(hint);
    });

  it.each([['23514', 'partner.not_certified', 409], ['23514', 'partner.second_person_required', 409], ['23514', 'partner.invalid_transition', 409],
           ['23514', 'partner.arrangements_live', 409], ['42501', 'partner.not_permitted', 403]])(
    'a rule about the record\'s state or the caller (%s %s) keeps its status', (code, hint, status) => {
      const p = problemFromDatabase(raised(code, hint))!;
      expect(p.getStatus()).toBe(status);
      expect(p.code).toBe(hint);
    });
});

describe('the API and the database name the same values', () => {
  const check = (column: string) => {
    const m = new RegExp(`${column}\\s+text[^\\n]*?CHECK \\(${column} IN \\(([^)]*)\\)\\)`).exec(migration);
    if (!m) throw new Error(`no CHECK for ${column}`);
    return m[1]!.split(',').map((v) => v.trim().replace(/'/g, ''));
  };
  it('levels and terms states', () => {
    expect(check('level')).toEqual([...LEVELS]);
    expect(check('commercial_terms_status')).toEqual([...TERMS_STATUSES]);
  });
  it('lifecycles, scopes and tiers appear in the migration', () => {
    for (const v of [...PARTNER_STATUSES, ...CERTIFICATION_STATUSES, ...ENGINEER_STATUSES, ...ARRANGEMENT_STATUSES, ...SCOPES, ...SUPPORT_TIERS]) {
      expect(migration).toContain(`'${v}'`);
    }
  });
});

describe('the expiry check', () => {
  const settings = { noticeDays: 30, region: 'region-a', minSpacingSeconds: 3240 };
  const base = { NODE_ENV: 'test', DATABASE_URL: 'postgres://x/thyron', OIDC_ISSUER: 'https://idp.example/', OIDC_AUDIENCE: 'thyron-api', OIDC_JWKS_URI: 'https://idp.example/jwks' };
  const control = { ...base, THYRON_PLANE: 'control', THYRON_REGION: 'region-a', CONTROL_PLANE_REGIONS: 'region-a,region-b',
    PLATFORM_OIDC_ISSUER: 'https://staff.example/', PLATFORM_OIDC_AUDIENCE: 'thyron-global-admin', PLATFORM_OIDC_JWKS_URI: 'https://staff.example/jwks',
    PLATFORM_DATABASE_URL: 'postgres://x/thyron' };

  /** A pool whose one client answers each query from a script and records what it was asked. */
  function scripted(answer: (sql: string, values?: unknown[]) => unknown[]) {
    const queries: { sql: string; values?: unknown[] }[] = [];
    let released = 0;
    let ended = 0;
    const client = { query: async (sql: string, values?: unknown[]) => { queries.push({ sql, values }); return { rows: answer(sql, values) }; }, release: () => { released++; } };
    const pool = { connect: async () => client, end: async () => { ended++; } } as never;
    return { pool, queries, released: () => released, ended: () => ended };
  }
  const health = { certifications_expiring: '3', certifications_overdue: '0', arrangements_with_gaps: '1', last_run_at: new Date('2026-12-01T00:00:00Z') };

  it('does nothing without its own login', async () => {
    const runner = new PartnerExpiryRunner(null, settings, silent);
    expect(runner.enabled).toBe(false);
    runner.start(60000);
    expect(await runner.runOnce()).toEqual({ status: 'off', run_id: null, results: [] });
    await runner.onModuleDestroy();
  });

  it('runs hourly by default and announces 60 days ahead; both are bounded; the regions space their runs by 90% of the interval', () => {
    const c = loadConfig(base);
    expect(c.PARTNER_EXPIRY_INTERVAL_MS).toBe(3600000);
    expect(c.PARTNER_EXPIRY_NOTICE_DAYS).toBe(60);
    expect(partnerExpirySpacingSeconds(c)).toBe(3240);
    expect(partnerExpirySpacingSeconds(loadConfig({ ...base, PARTNER_EXPIRY_INTERVAL_MS: '86400000' }))).toBe(77760);
    expect(() => loadConfig({ ...base, PARTNER_EXPIRY_NOTICE_DAYS: '0' })).toThrow();
    expect(() => loadConfig({ ...base, PARTNER_EXPIRY_INTERVAL_MS: '10' })).toThrow();
  });

  it('its login belongs to the control plane (or development), never to a data plane', () => {
    const url = 'postgres://partner-expiry@db.example/thyron';
    expect(loadConfig({ ...control, PARTNER_EXPIRY_DATABASE_URL: url }).PARTNER_EXPIRY_DATABASE_URL).toBe(url);
    expect(loadConfig({ ...base, PARTNER_EXPIRY_DATABASE_URL: url }).PARTNER_EXPIRY_DATABASE_URL).toBe(url);
    expect(() => loadConfig({ ...base, THYRON_PLANE: 'data', THYRON_REGION: 'region-a', PARTNER_EXPIRY_DATABASE_URL: url }))
      .toThrow(/PARTNER_EXPIRY_DATABASE_URL: the partner-expiry check runs on the global control plane/);
    expect(() => loadConfig({ ...base, PARTNER_EXPIRY_DATABASE_URL: 'mysql://x/y' })).toThrow(/PARTNER_EXPIRY_DATABASE_URL/);
  });

  it('runs with its own role, outside any tenant, asks the database for its turn and audits a run that changed something', async () => {
    const results = [{ certification_id: 'c1', partner_id: 'p1', engineer_id: null, scope: 'support', expires_on: '2027-01-01', outcome: 'expired', live_arrangements: 2 }];
    const s = scripted((sql) => sql.includes('run_partner_expiry_check') ? [{ run_status: 'ran', run_id: '7', results }] : sql.includes('partner_programme_health') ? [health] : []);
    const metrics = new MetricsRegistry();
    const runner = new PartnerExpiryRunner(s.pool, settings, silent, metrics);
    expect(await runner.runOnce()).toEqual({ status: 'ran', run_id: '7', results });
    const sqls = s.queries.map((q) => q.sql);
    expect(sqls[0]).toBe('BEGIN');
    expect(sqls[1]).toBe('SET LOCAL ROLE thyron_partner_expiry');
    expect(sqls.some((q) => q.includes('thyron_worker'))).toBe(false);
    expect(s.queries.find((q) => q.sql.includes('run_partner_expiry_check'))!.values).toEqual([30, 'region-a', 3240]);
    expect(s.queries.find((q) => q.sql.includes('compliance.audit_events'))!.values).toContain('global.partner.expiry_checked');
    expect(sqls[sqls.length - 1]).toBe('COMMIT');
    const text = metrics.render();
    expect(text).toMatch(/^thyron_partner_certifications_expiring 3$/m);
    expect(text).toMatch(/^thyron_partner_arrangements_cover_gaps 1$/m);
    expect(text).toMatch(/^thyron_partner_expiry_last_run_timestamp_seconds 1796083200$/m);
    expect(text).toMatch(/^thyron_partner_expiry_checks_total\{status="ran"\} 1$/m);
    expect(s.released()).toBe(1);
    await runner.onModuleDestroy();
    expect(s.ended()).toBe(1);
  });

  it.each(['replica', 'busy', 'recent'] as const)('a round the database declines (%s) changes nothing and writes no audit record, but still publishes the counts', async (status) => {
    const s = scripted((sql) => sql.includes('run_partner_expiry_check') ? [{ run_status: status, run_id: null, results: [] }] : sql.includes('partner_programme_health') ? [health] : []);
    const metrics = new MetricsRegistry();
    const runner = new PartnerExpiryRunner(s.pool, settings, silent, metrics);
    expect(await runner.runOnce()).toEqual({ status, run_id: null, results: [] });
    expect(s.queries.some((q) => q.sql.includes('compliance.audit_events'))).toBe(false);
    expect(metrics.render()).toContain(`thyron_partner_expiry_checks_total{status="${status}"} 1`);
    expect(metrics.render()).toMatch(/^thyron_partner_certifications_expiring 3$/m);
  });

  it('serialises runs and rolls back a failed one', async () => {
    const s = scripted((sql) => { if (sql.includes('run_partner_expiry_check')) throw new Error('boom'); return []; });
    const metrics = new MetricsRegistry();
    const runner = new PartnerExpiryRunner(s.pool, settings, silent, metrics);
    await expect(runner.runOnce()).rejects.toThrow('boom');
    expect(s.queries.map((q) => q.sql)).toContain('ROLLBACK');
    expect(s.released()).toBe(1);
    expect(metrics.render()).toMatch(/^thyron_partner_expiry_failures_total 1$/m);
  });
});
