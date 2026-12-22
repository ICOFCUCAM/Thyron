import type { components } from '../api/generated/schema.js';

export type LanguagePack = components['schemas']['LanguagePack'];
export type TextDirection = 'ltr' | 'rtl';

/**
 * The catalogue used for a key that the chosen language lacks. It is the
 * only language named in this package, and it is never chosen for a user:
 * the user's language always comes from the national environment.
 */
export const FALLBACK_LANGUAGE = 'en';

/**
 * What a national environment says about language, time and money (the
 * `languages`, `time_zones` and `currency` of its configuration package,
 * migration 0014). Each application obtains it from the API at run time.
 */
export interface NationalLocaleSettings {
  defaultLanguage: string;
  additionalLanguages: readonly string[];
  /** IANA time zones of the environment; the first is its main one. */
  timeZones: readonly string[];
  /** ISO 4217 currency of the environment; null when it has none set. */
  currency: string | null;
}

/** Reads the locale settings out of a national configuration package. */
export function settingsFromPackage(pkg: unknown): NationalLocaleSettings {
  const p = (pkg ?? {}) as { languages?: { default?: unknown; additional?: unknown }; time_zones?: unknown; currency?: unknown };
  const def = p.languages?.default;
  if (typeof def !== 'string' || !def) throw new TypeError('The configuration package has no default language');
  const additional = Array.isArray(p.languages?.additional) ? (p.languages.additional as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  const zones = Array.isArray(p.time_zones) ? (p.time_zones as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  if (zones.length === 0) throw new TypeError('The configuration package has no time zone');
  return { defaultLanguage: def, additionalLanguages: additional, timeZones: zones, currency: typeof p.currency === 'string' && p.currency ? p.currency : null };
}

export interface LocaleInputs {
  environment: NationalLocaleSettings;
  /** Language packs from `GET /global/language-packs`. */
  languagePacks: readonly LanguagePack[];
  /** The user's own choice of language, if any (saved preference or picker). */
  userLanguage?: string | null;
  /** The user's own choice of time zone, if any. */
  userTimeZone?: string | null;
  /** The browser's preferred languages (`navigator.languages`), used when the user chose nothing. */
  browserLanguages?: readonly string[];
}

export interface OfferedLanguage {
  code: string;
  name: string;
  direction: TextDirection;
  beta: boolean;
}

export interface LocaleContext {
  /** BCP 47 tag of the language in use; one the environment offers. */
  language: string;
  direction: TextDirection;
  timeZone: string;
  /** The environment's currency, or null. Money is always formatted with an explicit currency. */
  currency: string | null;
  /** The languages the environment offers, default first. */
  languages: readonly OfferedLanguage[];
  /** Whether the language in use is a beta pack (some text may fall back). */
  beta: boolean;
}

/** Scripts written right to left, for a language that has no pack yet. */
const RTL_LANGUAGES = new Set(['ar', 'arc', 'ckb', 'dv', 'fa', 'he', 'iw', 'ks', 'ku', 'ps', 'sd', 'syr', 'ug', 'ur', 'yi']);
const RTL_SCRIPTS = new Set(['Arab', 'Hebr', 'Syrc', 'Thaa', 'Nkoo', 'Adlm', 'Rohg', 'Mand', 'Samr']);

function canonical(tag: string): string | null {
  try { return Intl.getCanonicalLocales(tag)[0] ?? null; } catch { return null; }
}

function baseOf(tag: string): string {
  return tag.split('-')[0]!.toLowerCase();
}

/** Text direction of a language: from its pack, else from the script. */
export function directionOf(tag: string, packs: readonly LanguagePack[] = []): TextDirection {
  const pack = packs.find((p) => p.code.toLowerCase() === tag.toLowerCase()) ?? packs.find((p) => p.code.toLowerCase() === baseOf(tag));
  if (pack) return pack.direction;
  try {
    const loc = new Intl.Locale(tag).maximize();
    if (loc.script) return RTL_SCRIPTS.has(loc.script) ? 'rtl' : 'ltr';
  } catch { /* fall through */ }
  return RTL_LANGUAGES.has(baseOf(tag)) ? 'rtl' : 'ltr';
}

export function isValidTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat(FALLBACK_LANGUAGE, { timeZone: tz }); return true; } catch { return false; }
}

/** Picks from `offered` the best match for `wanted`: exact tag, then same base language. */
export function matchLanguage(wanted: string, offered: readonly string[]): string | null {
  const w = canonical(wanted);
  if (!w) return null;
  const exact = offered.find((o) => o.toLowerCase() === w.toLowerCase());
  if (exact) return exact;
  const base = baseOf(w);
  return offered.find((o) => o.toLowerCase() === base) ?? offered.find((o) => baseOf(o) === base) ?? null;
}

/**
 * Resolves the locale of a session. The language is the user's choice if the
 * environment offers it, else the browser's first offered preference, else
 * the environment's default language. The time zone is the user's choice if
 * it is a real IANA zone, else the environment's first. Nothing falls back
 * to a built-in country, language, zone or currency.
 */
export function resolveLocale(input: LocaleInputs): LocaleContext {
  const env = input.environment;
  const packs = input.languagePacks;
  const usable = (code: string) => packs.length === 0 || packs.some((p) => p.code.toLowerCase() === code.toLowerCase() && p.status !== 'withdrawn');
  const offeredCodes = [env.defaultLanguage, ...env.additionalLanguages].filter((c, i, a) => a.indexOf(c) === i).filter(usable);
  if (offeredCodes.length === 0) throw new TypeError('The national environment offers no usable language');

  let language: string | null = null;
  for (const wanted of [input.userLanguage, ...(input.browserLanguages ?? [])]) {
    if (!wanted) continue;
    language = matchLanguage(wanted, offeredCodes);
    if (language) break;
  }
  language ??= offeredCodes[0]!;

  if (env.timeZones.length === 0) throw new TypeError('The national environment has no time zone');
  const timeZone = input.userTimeZone && isValidTimeZone(input.userTimeZone) ? input.userTimeZone : env.timeZones[0]!;

  const languages: OfferedLanguage[] = offeredCodes.map((code) => {
    const pack = packs.find((p) => p.code.toLowerCase() === code.toLowerCase());
    return { code, name: pack?.name ?? code, direction: directionOf(code, packs), beta: pack?.status === 'beta' };
  });
  const current = languages.find((l) => l.code === language)!;
  return { language, direction: current.direction, timeZone, currency: env.currency, languages, beta: current.beta };
}
