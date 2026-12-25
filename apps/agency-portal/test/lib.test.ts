import { describe, expect, it } from 'vitest';
import { addDays, addMonths, firstDayOfWeek, groupByDay, isIsoDate, isoWeekday, rangeFor, shift, startOfWeek, weeks, zonedDay, zonedInstant } from '../src/lib/calendar.js';
import { allows, grantableRoles, isWorkspaceRole, TENANT_ROLES, WORKSPACE_ROLES } from '../src/lib/roles.js';
import { parseBulk } from '../src/pages/bulk.js';
import { attentionReasons, jobWhen } from '../src/pages/model.js';
import type { SocialAccount, PublishingJob } from '../src/app/types.js';

// Time zones here are test data: the application takes the session's.
describe('calendar arithmetic, in the session time zone', () => {
  it('places an instant on the day of the time zone it is seen from', () => {
    const t = '2026-03-12T23:30:00Z';
    expect(zonedDay(t, 'Africa/Accra')).toBe('2026-03-12');
    expect(zonedDay(t, 'Asia/Kolkata')).toBe('2026-03-13');
    expect(zonedDay(t, 'America/Lima')).toBe('2026-03-12');
  });

  it('finds the instant a local day starts, across a daylight-saving change', () => {
    expect(zonedInstant('2026-03-29', 'Europe/Berlin').toISOString()).toBe('2026-03-28T23:00:00.000Z');
    expect(zonedInstant('2026-03-30', 'Europe/Berlin').toISOString()).toBe('2026-03-29T22:00:00.000Z');
    expect(zonedInstant('2026-03-12', 'Africa/Accra', 10).toISOString()).toBe('2026-03-12T10:00:00.000Z');
  });

  it('adds days and months on calendar dates', () => {
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
    expect(isoWeekday('2026-03-12')).toBe(4);
    expect(isIsoDate('2026-03-12')).toBe(true);
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('12/03/2026')).toBe(false);
  });

  it('starts weeks on the day the language and region use', () => {
    expect(startOfWeek('2026-03-12', 1)).toBe('2026-03-09');
    expect(startOfWeek('2026-03-12', 7)).toBe('2026-03-08');
    expect(startOfWeek('2026-03-12', 6)).toBe('2026-03-07');
    expect([1, 6, 7]).toContain(firstDayOfWeek('ar'));
    expect(firstDayOfWeek('not a language')).toBe(1);
  });

  it('builds day, week and month ranges, and moves through them', () => {
    expect(rangeFor('day', '2026-03-12', 1).days).toEqual(['2026-03-12']);
    const w = rangeFor('week', '2026-03-12', 1);
    expect([w.start, w.end, w.days.length]).toEqual(['2026-03-09', '2026-03-15', 7]);
    const m = rangeFor('month', '2026-03-12', 1);
    expect(m.month).toBe('2026-03-01');
    expect(m.start).toBe('2026-02-23');
    expect(m.end).toBe('2026-04-05');
    expect(weeks(m.days).every((wk) => wk.length === 7)).toBe(true);
    expect(shift('month', '2026-03-31', 1)).toBe('2026-04-30');
    expect(shift('week', '2026-03-12', -1)).toBe('2026-03-05');
    expect(shift('day', '2026-03-12', 1)).toBe('2026-03-13');
  });

  it('groups items by their local day', () => {
    const g = groupByDay([{ at: '2026-03-12T23:30:00Z' }, { at: '2026-03-12T01:00:00Z' }, { at: null }], (x) => x.at, 'Asia/Kolkata');
    expect([...g.keys()].sort()).toEqual(['2026-03-12', '2026-03-13']);
  });
});

describe('who may grant what (ADR-0027: nobody grants more than they hold)', () => {
  it('a tenant owner grants tenant roles tenant-wide and workspace roles in a workspace', () => {
    expect(grantableRoles(['tenant_owner'], [], null)).toEqual([...TENANT_ROLES]);
    expect(grantableRoles(['tenant_owner'], [], 'w1')).toEqual([...WORKSPACE_ROLES]);
  });
  it('a client administrator grants workspace roles except client administrator, in its own workspace only', () => {
    const r = grantableRoles([], ['client_admin'], 'w1');
    expect(r).not.toContain('client_admin');
    expect(r).toContain('content_creator');
    expect(r.every(isWorkspaceRole)).toBe(true);
    expect(grantableRoles([], ['client_admin'], null)).toEqual([]);
  });
  it('anyone else grants nothing', () => {
    expect(grantableRoles(['tenant_operator'], ['editorial_manager'], 'w1')).toEqual([]);
    expect(grantableRoles([], ['publishing_operator'], 'w1')).toEqual([]);
  });
  it('mirrors the contract for operations', () => {
    expect(allows('listPublishingJobs', ['tenant_owner'])).toBe(false);
    expect(allows('listPublishingJobs', ['publishing_operator'])).toBe(true);
    expect(allows('registerAccount', ['client_admin'])).toBe(true);
  });
});

describe('bulk registration text', () => {
  it('reads comma- and tab-separated lines, skipping blanks and comments', () => {
    const r = parseBulk('# platform, name, type, identity\nfacebook, Volta Health, official_page, Volta Health (official)\n\nyoutube\tVolta TV\tchannel\t@voltatv\tUC123\n', 'w1');
    expect(r.errors).toEqual([]);
    expect(r.lines).toEqual([2, 4]);
    expect(r.accounts).toEqual([
      { workspace_id: 'w1', platform: 'facebook', account_name: 'Volta Health', account_type: 'official_page', public_identity: 'Volta Health (official)' },
      { workspace_id: 'w1', platform: 'youtube', account_name: 'Volta TV', account_type: 'channel', public_identity: '@voltatv', external_account_id: 'UC123' },
    ]);
  });
  it('reports each bad line by number', () => {
    const r = parseBulk('facebook, only two\nfacebook, Name, billboard, id', 'w1');
    expect(r.accounts).toEqual([]);
    expect(r.errors).toEqual([{ line: 1, problem: 'columns' }, { line: 2, problem: 'account_type' }]);
  });
});

describe('account attention and job time', () => {
  const base = { id: 'a', workspace_id: 'w', platform_id: 'p', account_name: 'n', account_type: 'official_page', public_identity: 'i', ownership_status: 'verified', connection_status: 'connected' } as SocialAccount;
  it('flags what needs a person', () => {
    expect(attentionReasons(base)).toEqual([]);
    expect(attentionReasons({ ...base, ownership_status: 'pending', connection_status: 'expired' }).length).toBeGreaterThanOrEqual(2);
    expect(attentionReasons({ ...base, last_health_status: 'permission_lost' }).length).toBe(1);
    expect(attentionReasons({ ...base, connection_status: 'revoked' })).toEqual([]);
  });
  it('uses the scheduled time, else when it ran, else when it was queued', () => {
    const j = { id: 'j', workspace_id: 'w', version_id: 'v', account_id: 'a', approval_id: 'p', status: 'queued', attempts_made: 0, created_at: '2026-03-01T00:00:00Z' } as PublishingJob;
    expect(jobWhen(j)).toBe('2026-03-01T00:00:00Z');
    expect(jobWhen({ ...j, scheduled_at: '2026-03-02T00:00:00Z' })).toBe('2026-03-02T00:00:00Z');
  });
});

describe('formatting follows the person’s region, not one compiled in', () => {
  it('uses the browser’s tag for the chosen language, else the bare language', async () => {
    const { regionalTag, sessionLocale, offeredCode } = await import('../src/lib/locale.js');
    expect(regionalTag('en', ['en-GH', 'fr'])).toBe('en-GH');
    expect(regionalTag('fr', ['en-GH', 'fr-CI'])).toBe('fr-CI');
    expect(regionalTag('ar', ['en-GH'])).toBe('ar');
    const packs = [{ code: 'en', name: 'English', direction: 'ltr', completeness: 100, status: 'available' }] as const;
    const l = sessionLocale({ packs: [...packs], userLanguage: null, browserLanguages: ['en-GH'], timeZone: 'Africa/Accra' });
    expect(l.language).toBe('en-GH');
    expect(offeredCode(l)).toBe('en');
    expect(l.currency).toBeNull();
  });
});

describe('the national environment decides, once signed in (gap G-1)', () => {
  const packs = [
    { code: 'en', name: 'English', direction: 'ltr', completeness: 100, status: 'available' },
    { code: 'fr', name: 'Français', direction: 'ltr', completeness: 100, status: 'available' },
    { code: 'ar', name: 'العربية', direction: 'rtl', completeness: 60, status: 'beta' },
  ] as const;
  it('offers its languages in its order, in its zone and currency', async () => {
    const { sessionLocale, environmentLocale } = await import('../src/lib/locale.js');
    const environment = environmentLocale({ default_language: 'fr', additional_languages: ['ar', 'sw'], time_zones: ['Pacific/Chatham'], currency: 'XTS' });
    const l = sessionLocale({ packs: [...packs], userLanguage: null, browserLanguages: [], timeZone: environment!.time_zones[0]!, environment });
    expect(l.languages.map((x) => x.code)).toEqual(['fr', 'ar']);
    expect(l.language).toBe('fr');
    expect(l.timeZone).toBe('Pacific/Chatham');
    expect(l.currency).toBe('XTS');
  });
  it('an answer without the expected shape is not used', async () => {
    const { environmentLocale } = await import('../src/lib/locale.js');
    expect(environmentLocale([])).toBeNull();
    expect(environmentLocale({ default_language: 'en' })).toBeNull();
  });
});
