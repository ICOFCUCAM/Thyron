import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../../src/config/config';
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
  it('does nothing without the workers\' login', async () => {
    const runner = new PartnerExpiryRunner(null, { noticeDays: 30 }, silent);
    expect(runner.enabled).toBe(false);
    runner.start(60000);
    expect(await runner.runOnce()).toEqual([]);
    await runner.onModuleDestroy();
  });

  it('runs hourly by default and announces 60 days ahead; both are bounded', () => {
    const base = { NODE_ENV: 'test', DATABASE_URL: 'postgres://x/thyron', OIDC_ISSUER: 'https://idp.example/', OIDC_AUDIENCE: 'thyron-api', OIDC_JWKS_URI: 'https://idp.example/jwks' };
    const c = loadConfig(base);
    expect(c.PARTNER_EXPIRY_INTERVAL_MS).toBe(3600000);
    expect(c.PARTNER_EXPIRY_NOTICE_DAYS).toBe(60);
    expect(() => loadConfig({ ...base, PARTNER_EXPIRY_NOTICE_DAYS: '0' })).toThrow();
    expect(() => loadConfig({ ...base, PARTNER_EXPIRY_INTERVAL_MS: '10' })).toThrow();
  });

  it('serialises runs and rolls back a failed one', async () => {
    const queries: string[] = [];
    let released = 0;
    const client = { query: async (sql: string) => { queries.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
        if (sql.includes('expire_partner_certifications')) throw new Error('boom'); return { rows: [] }; }, release: () => { released++; } };
    const pool = { connect: async () => client } as never;
    const runner = new PartnerExpiryRunner(pool, { noticeDays: 30 }, silent);
    await expect(runner.runOnce()).rejects.toThrow('boom');
    expect(queries).toContain('ROLLBACK');
    expect(queries).toContain('SET LOCAL ROLE');
    expect(released).toBe(1);
  });
});
