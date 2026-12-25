import { describe, expect, it } from 'vitest';
import { diffLines } from '../src/lib/diff.js';
import { listOf } from '../src/lib/list.js';
import { accessTo } from '../src/lib/permissions.js';
import { loadPreferences, savePreferences } from '../src/lib/preferences.js';
import { zonedToInstant } from '../src/lib/time.js';
import { environmentSettings } from '../src/lib/locale.js';

describe('diffLines', () => {
  it('marks added, removed and unchanged lines', () => {
    expect(diffLines('a\nb\nc', 'a\nc\nd')).toEqual([
      { kind: 'same', text: 'a' }, { kind: 'removed', text: 'b' }, { kind: 'same', text: 'c' }, { kind: 'added', text: 'd' },
    ]);
  });
  it('a text too long for the table is a whole replacement', () => {
    expect(diffLines('a\nb', 'c', 1)).toEqual([{ kind: 'removed', text: 'a' }, { kind: 'removed', text: 'b' }, { kind: 'added', text: 'c' }]);
  });
});

describe('zonedToInstant (test zones only: the app takes the zone from the session)', () => {
  it('converts a wall-clock time in a zone without daylight saving', () => {
    expect(zonedToInstant('2026-12-22', '14:30', 'Africa/Accra')).toBe('2026-12-22T14:30:00.000Z');
    expect(zonedToInstant('2026-12-22', '14:30', 'Asia/Kolkata')).toBe('2026-12-22T09:00:00.000Z');
  });
  it('follows daylight saving time', () => {
    expect(zonedToInstant('2026-07-01', '12:00', 'Europe/Oslo')).toBe('2026-07-01T10:00:00.000Z');
    expect(zonedToInstant('2026-01-15', '12:00', 'America/Bogota')).toBe('2026-01-15T17:00:00.000Z');
  });
  it('refuses what is not a date and a time', () => {
    expect(zonedToInstant('2026-12-22', '25:00', 'Africa/Accra')).toBeNull();
    expect(zonedToInstant('22/12/2026', '10:00', 'Africa/Accra')).toBeNull();
  });
});

describe('accessTo (from the contract’s x-thyron-roles and x-thyron-module)', () => {
  it('needs one of the operation’s roles', () => {
    expect(accessTo('createPublishingJobs', ['publishing_operator'], null)).toBe('allowed');
    expect(accessTo('createPublishingJobs', ['content_creator'], null)).toBe('role_missing');
  });
  it('a module the tenant has not enabled closes the screen; unknown modules leave it to the API', () => {
    expect(accessTo('getAnalyticsOverview', ['analyst'], new Set(['comms_ops']))).toBe('module_off');
    expect(accessTo('getAnalyticsOverview', ['analyst'], new Set(['analytics']))).toBe('allowed');
    expect(accessTo('getAnalyticsOverview', ['analyst'], null)).toBe('allowed');
  });
  it('any_authenticated operations are open to every member', () => {
    expect(accessTo('getMe', [], null)).toBe('allowed');
  });
});

describe('preferences', () => {
  it('are kept per user and hold only a language and a time zone', () => {
    savePreferences('idp|a', { language: 'fr', timeZone: 'Africa/Accra' });
    expect(loadPreferences('idp|a')).toEqual({ language: 'fr', timeZone: 'Africa/Accra' });
    expect(loadPreferences('idp|b')).toEqual({});
    expect(loadPreferences(null)).toEqual({});
    localStorage.setItem('thyron.client-portal.preferences.idp|c', '{"language":3,"token":"x"}');
    expect(loadPreferences('idp|c')).toEqual({});
  });
});

describe('listOf', () => {
  it('accepts an array or a single object (contract gap C-1)', () => {
    expect(listOf([1, 2])).toEqual([1, 2]);
    expect(listOf({ a: 1 })).toEqual([{ a: 1 }]);
    expect(listOf(undefined)).toEqual([]);
  });
});

describe('the national environment decides languages, time zones and currency (gap G-1)', () => {
  const packs = [
    { code: 'en', name: 'English', direction: 'ltr', completeness: 100, status: 'available' },
    { code: 'fr', name: 'Français', direction: 'ltr', completeness: 100, status: 'available' },
    { code: 'ar', name: 'العربية', direction: 'rtl', completeness: 60, status: 'withdrawn' },
  ] as const;
  const available = ['en', 'fr', 'ar'];

  it('in the environment\'s order, with its zones and currency; the browser does not reorder them', () => {
    expect(environmentSettings({ default_language: 'fr', additional_languages: ['en'], time_zones: ['Pacific/Chatham', 'Pacific/Auckland'], currency: 'XTS' },
      packs as never, available, ['en-GB'])).toEqual({ defaultLanguage: 'fr', additionalLanguages: ['en'], timeZones: ['Pacific/Chatham', 'Pacific/Auckland'], currency: 'XTS' });
  });
  it('leaves out languages with no catalogue or a withdrawn pack, and matches a regional tag to its catalogue', () => {
    const s = environmentSettings({ default_language: 'sw', additional_languages: ['fr-CA', 'ar'], time_zones: ['Africa/Kampala'], currency: null }, packs as never, available, []);
    expect(s).toMatchObject({ defaultLanguage: 'fr', additionalLanguages: [], timeZones: ['Africa/Kampala'], currency: null });
  });
  it('with none of its languages shown here, the platform\'s packs, still in the environment\'s zones', () => {
    const s = environmentSettings({ default_language: 'sw', additional_languages: [], time_zones: ['Africa/Kampala'], currency: 'UGX' }, packs as never, available, []);
    expect(s).toMatchObject({ defaultLanguage: 'en', additionalLanguages: ['fr'], timeZones: ['Africa/Kampala'], currency: 'UGX' });
  });
});
