import { describe, expect, it, vi } from 'vitest';
import {
  compareCatalogues, createFormatters, createTranslator, dateFieldOrder, directionOf, mergeCatalogues, normaliseDigits, resolveLocale, settingsFromPackage,
  type LanguagePack, type NationalLocaleSettings,
} from '../src/index.js';

// Two example national environments, as the API would describe them. They
// are test data: the package itself holds no country.
const packs: LanguagePack[] = [
  { code: 'en', name: 'English', direction: 'ltr', completeness: 100, status: 'available' },
  { code: 'fr', name: 'French', direction: 'ltr', completeness: 100, status: 'available' },
  { code: 'en-GH', name: 'English (Ghana)', direction: 'ltr', completeness: 90, status: 'available' },
  { code: 'ar', name: 'Arabic', direction: 'rtl', completeness: 60, status: 'beta' },
  { code: 'nb', name: 'Norwegian Bokmål', direction: 'ltr', completeness: 100, status: 'available' },
  { code: 'lg', name: 'Luganda', direction: 'ltr', completeness: 40, status: 'withdrawn' },
];
const ghana: NationalLocaleSettings = { defaultLanguage: 'en-GH', additionalLanguages: ['fr', 'ar'], timeZones: ['Africa/Accra'], currency: 'GHS' };
const norway: NationalLocaleSettings = { defaultLanguage: 'nb', additionalLanguages: ['en', 'lg'], timeZones: ['Europe/Oslo'], currency: 'NOK' };

describe('resolveLocale', () => {
  it('uses the environment default when the user chose nothing', () => {
    expect(resolveLocale({ environment: ghana, languagePacks: packs })).toMatchObject({ language: 'en-GH', direction: 'ltr', timeZone: 'Africa/Accra', currency: 'GHS', beta: false });
    expect(resolveLocale({ environment: norway, languagePacks: packs })).toMatchObject({ language: 'nb', timeZone: 'Europe/Oslo', currency: 'NOK' });
  });

  it('honours the user choice when the environment offers it, matching by base language', () => {
    expect(resolveLocale({ environment: ghana, languagePacks: packs, userLanguage: 'ar' })).toMatchObject({ language: 'ar', direction: 'rtl', beta: true });
    expect(resolveLocale({ environment: ghana, languagePacks: packs, userLanguage: 'fr-FR' }).language).toBe('fr');
    expect(resolveLocale({ environment: ghana, languagePacks: packs, userLanguage: 'en-GB' }).language).toBe('en-GH');
    // Not offered by the environment: back to its default, never to a built-in language.
    expect(resolveLocale({ environment: norway, languagePacks: packs, userLanguage: 'ar' }).language).toBe('nb');
  });

  it('falls back to the browser preferences, then the default; withdrawn packs are not offered', () => {
    expect(resolveLocale({ environment: ghana, languagePacks: packs, browserLanguages: ['de-DE', 'ar-EG'] }).language).toBe('ar');
    const r = resolveLocale({ environment: norway, languagePacks: packs, userLanguage: 'lg' });
    expect(r.language).toBe('nb');
    expect(r.languages.map((l) => l.code)).toEqual(['nb', 'en']);
  });

  it('time zone: the user choice if valid, else the environment first zone', () => {
    expect(resolveLocale({ environment: ghana, languagePacks: packs, userTimeZone: 'Asia/Tokyo' }).timeZone).toBe('Asia/Tokyo');
    expect(resolveLocale({ environment: ghana, languagePacks: packs, userTimeZone: 'Mars/Olympus' }).timeZone).toBe('Africa/Accra');
  });

  it('refuses an environment with no usable language or no time zone', () => {
    expect(() => resolveLocale({ environment: { ...norway, defaultLanguage: 'lg', additionalLanguages: [] }, languagePacks: packs })).toThrow(/no usable language/);
    expect(() => resolveLocale({ environment: { ...norway, timeZones: [] }, languagePacks: packs })).toThrow(/no time zone/);
  });

  it('reads the settings from a configuration package', () => {
    const pkg = { languages: { default: 'en-GH', additional: ['fr'] }, time_zones: ['Africa/Accra'], currency: 'GHS' };
    expect(settingsFromPackage(pkg)).toEqual({ defaultLanguage: 'en-GH', additionalLanguages: ['fr'], timeZones: ['Africa/Accra'], currency: 'GHS' });
    expect(settingsFromPackage({ ...pkg, currency: null }).currency).toBeNull();
    expect(() => settingsFromPackage({ ...pkg, time_zones: [] })).toThrow();
  });

  it('direction comes from the pack, else from the script', () => {
    expect(directionOf('ar', packs)).toBe('rtl');
    expect(directionOf('ar-EG', packs)).toBe('rtl');
    expect(directionOf('he')).toBe('rtl');
    expect(directionOf('fa-IR')).toBe('rtl');
    expect(directionOf('ur')).toBe('rtl');
    expect(directionOf('sw')).toBe('ltr');
    expect(directionOf('ja')).toBe('ltr');
  });
});

describe('formatters', () => {
  const instant = '2027-01-15T23:30:00Z';

  it('dates follow the session time zone and language', () => {
    const paris = createFormatters({ language: 'fr', timeZone: 'Europe/Paris', currency: 'EUR' });
    const tokyo = createFormatters({ language: 'en', timeZone: 'Asia/Tokyo', currency: null });
    expect(paris.date(instant, 'long')).toMatch(/16 janvier 2027/); // 00:30 the next day in Paris (UTC+1)
    expect(tokyo.date(instant, 'long')).toMatch(/January 16, 2027/);
    expect(paris.time(instant)).toMatch(/00:30/);
    expect(createFormatters({ language: 'en-GH', timeZone: 'Africa/Accra', currency: 'GHS' }).time(instant)).toMatch(/11:30|23:30/); // Accra is UTC+0
    expect(createFormatters({ language: 'ar-EG', timeZone: 'Africa/Cairo', currency: 'EGP' }).date(instant, 'long')).toMatch(/[\u0660-\u0669]/);
  });

  it('a calendar date does not move with the time zone', () => {
    const f = createFormatters({ language: 'en', timeZone: 'Pacific/Kiritimati', currency: null });
    expect(f.calendarDate('2027-03-01', 'long')).toBe('March 1, 2027');
    expect(() => f.calendarDate('1 March')).toThrow();
  });

  it('date parts for chart axes, day keys and hours follow the session time zone; calendar dates do not move', () => {
    const paris = createFormatters({ language: 'fr', timeZone: 'Europe/Paris', currency: null });
    const tokyo = createFormatters({ language: 'en', timeZone: 'Asia/Tokyo', currency: null });
    expect(paris.dayKey(instant)).toBe('2027-01-16');
    expect(createFormatters({ language: 'ar-EG', timeZone: 'America/Lima', currency: null }).dayKey(instant)).toBe('2027-01-15');
    expect(paris.hourOf(instant)).toBe(0);
    expect(tokyo.hourOf(instant)).toBe(8);
    expect(paris.dateParts(instant, { day: 'numeric', month: 'short' })).toMatch(/16 janv/);
    expect(tokyo.dateParts('2027-03-01', { day: 'numeric', month: 'long' })).toBe('March 1');
    expect(createFormatters({ language: 'en', timeZone: 'Pacific/Kiritimati', currency: null }).dateParts('2027-03-01', { weekday: 'short' })).toBe('Mon');
    expect(createFormatters({ language: 'ar-EG', timeZone: 'Africa/Cairo', currency: null }).dateParts('2027-03-01', { day: 'numeric' })).toMatch(/[\u0660-\u0669]/);
    expect(paris.firstDayOfWeek).toBeGreaterThanOrEqual(1);
    expect(paris.firstDayOfWeek).toBeLessThanOrEqual(7);
  });

  it('numbers, percentages and lists in the language', () => {
    const nb = createFormatters({ language: 'nb', timeZone: 'Europe/Oslo', currency: 'NOK' });
    expect(nb.number(1234567.5)).toBe('1\u00a0234\u00a0567,5');
    expect(nb.percent(0.256)).toMatch(/26\s?%/);
    expect(nb.list(['a', 'b', 'c'])).toBe('a, b og c');
    expect(createFormatters({ language: 'fr', timeZone: 'Europe/Paris', currency: 'EUR' }).list(['a', 'b'], 'disjunction')).toBe('a ou b');
  });

  it('money always names its currency; minor units follow the currency', () => {
    const f = createFormatters({ language: 'en-GH', timeZone: 'Africa/Accra', currency: 'GHS' });
    expect(f.environmentMoney(15000)).toMatch(/15,000\.00/);
    expect(f.environmentMoney(15000)).toMatch(/GH|₵/);
    expect(f.money(12.5, 'EUR')).toMatch(/€\s?12\.50/);
    expect(f.moneyMinor(1250, 'USD')).toMatch(/12\.50/);
    expect(f.moneyMinor(1250, 'JPY')).toMatch(/1,250/); // no minor unit
    expect(f.moneyMinor(1250, 'KWD')).toMatch(/1\.250/); // three minor digits
    expect(() => f.money(1, 'dollars')).toThrow(/ISO 4217/);
    expect(() => createFormatters({ language: 'en', timeZone: 'UTC', currency: null }).environmentMoney(1)).toThrow(/no currency/);
  });

  it('relative times pick the largest unit', () => {
    const f = createFormatters({ language: 'en', timeZone: 'UTC', currency: null });
    const now = '2027-01-15T12:00:00Z';
    expect(f.relativeTime('2027-01-15T09:00:00Z', now)).toBe('3 hours ago');
    expect(f.relativeTime('2027-01-17T12:00:00Z', now)).toBe('in 2 days');
    expect(f.relativeTime('2027-01-14T12:00:00Z', now)).toBe('yesterday');
    expect(createFormatters({ language: 'ar', timeZone: 'UTC', currency: null }).relativeTime('2027-01-15T11:58:00Z', now)).toMatch(/دقيقت/);
  });

  it('display names are in the session language', () => {
    const f = createFormatters({ language: 'fr', timeZone: 'UTC', currency: null });
    expect(f.displayName('CM', 'region')).toBe('Cameroun');
    expect(f.displayName('ar', 'language')).toBe('arabe');
  });

  it('date fields follow the locale order', () => {
    expect(dateFieldOrder('en-US')).toEqual(['month', 'day', 'year']);
    expect(dateFieldOrder('fr')).toEqual(['day', 'month', 'year']);
    expect(dateFieldOrder('ja')).toEqual(['year', 'month', 'day']);
  });

  it('digits of any script are understood', () => {
    expect(normaliseDigits('٢٠٢٧-٠٣-٠١')).toBe('2027-03-01');
    expect(normaliseDigits('۱۲۳')).toBe('123');
    expect(normaliseDigits('१२३४')).toBe('1234');
    expect(normaliseDigits('๑๐')).toBe('10');
    expect(normaliseDigits('１２')).toBe('12');
    expect(normaliseDigits('𝟙𝟚')).toBe('12');
    expect(normaliseDigits('a1-b9')).toBe('a1-b9');
  });
});

describe('messages', () => {
  const catalogues = {
    en: { 'items.count': '{count, plural, one {# item} other {# items}}', 'hello': 'Hello {name}', 'only.en': 'Only in English' },
    fr: { 'items.count': '{count, plural, one {# élément} other {# éléments}}', 'hello': 'Bonjour {name}' },
    'fr-FR': { 'hello': 'Bonjour {name} !' },
    ar: { 'items.count': '{count, plural, zero {لا عناصر} one {عنصر واحد} two {عنصران} few {# عناصر} many {# عنصرًا} other {# عنصر}}' },
  };

  it('formats ICU plurals per language, with fallback from region to base to the fallback catalogue', () => {
    const missing = vi.fn();
    const fr = createTranslator({ language: 'fr-FR', catalogues, onMissing: missing });
    expect(fr.t('hello', { name: 'Amina' })).toBe('Bonjour Amina !');
    expect(fr.t('items.count', { count: 1 })).toBe('1 élément');
    expect(fr.t('items.count', { count: 2000 })).toBe('2\u202f000 éléments');
    expect(fr.t('only.en')).toBe('Only in English');
    expect(missing).toHaveBeenCalledWith('only.en', 'fr-FR');
    expect(fr.t('nowhere')).toBe('nowhere');

    const ar = createTranslator({ language: 'ar-EG', catalogues }); // arab digits in Egypt; plain 'ar' uses Latin digits in current CLDR
    expect(ar.t('items.count', { count: 0 })).toBe('لا عناصر');
    expect(ar.t('items.count', { count: 2 })).toBe('عنصران');
    expect(ar.t('items.count', { count: 3 })).toBe('٣ عناصر');
  });

  it('needs the fallback catalogue; merges application catalogues over the design system', () => {
    expect(() => createTranslator({ language: 'fr', catalogues: { fr: {} } })).toThrow(/fallback catalogue/);
    const merged = mergeCatalogues({ en: { a: '1', b: '2' } }, { en: { b: 'two' }, fr: { a: 'un' } });
    expect(merged).toEqual({ en: { a: '1', b: 'two' }, fr: { a: 'un' } });
  });

  it('compares catalogues: missing, extra and changed arguments', () => {
    const r = compareCatalogues(catalogues.en, { hello: 'Bonjour {nom}', stale: 'x' }, 'fr');
    expect(r).toEqual({ language: 'fr', missing: ['items.count', 'only.en'], extra: ['stale'], argumentMismatch: ['hello'] });
    expect(compareCatalogues(catalogues.en, catalogues.ar, 'ar').argumentMismatch).toEqual([]);
  });
});
