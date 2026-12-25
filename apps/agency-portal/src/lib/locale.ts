import { FALLBACK_LANGUAGE, directionOf, resolveLocale, type LanguagePack, type LocaleContext } from '@thyron/web-core';
import { appCatalogueStatus, appLanguages, languageName } from '../messages/index.js';

/**
 * The device's time zone (the session's, as the browser reports it). The
 * language argument only keeps the runtime's default locale out of the call;
 * the resolved time zone does not depend on it.
 */
export function deviceTimeZone(): string {
  return new Intl.DateTimeFormat(FALLBACK_LANGUAGE).resolvedOptions().timeZone;
}

/** Language packs for the application's own catalogues, before the API can be asked (the sign-in page). */
export function cataloguePacks(): LanguagePack[] {
  return appLanguages.map((code) => ({
    code, name: languageName(code), direction: directionOf(code), completeness: appCatalogueStatus[code] === 'beta' ? 50 : 100,
    status: appCatalogueStatus[code] === 'beta' ? 'beta' : 'available',
  }));
}

/** What GET /organisation/locale returns: the caller's national environment's languages, time zones and currency. */
export interface EnvironmentLocale { default_language: string; additional_languages: string[]; time_zones: string[]; currency: string | null }

/** The route's answer, if it has the shape this application needs; else null (the platform's packs and the device's zone are used). */
export function environmentLocale(v: unknown): EnvironmentLocale | null {
  const r = v as Partial<EnvironmentLocale> | null;
  if (!r || typeof r.default_language !== 'string' || !Array.isArray(r.time_zones)) return null;
  return { default_language: r.default_language, additional_languages: Array.isArray(r.additional_languages) ? r.additional_languages : [],
    time_zones: r.time_zones, currency: typeof r.currency === 'string' ? r.currency : null };
}

export interface SessionLocaleInputs {
  /** Language packs from `GET /global/language-packs`; null before sign-in. */
  packs: readonly LanguagePack[] | null;
  /** The user's own choice in the language picker. */
  userLanguage: string | null;
  browserLanguages: readonly string[];
  timeZone: string;
  /** The national environment, once read: its languages (in its order) and currency decide. */
  environment?: EnvironmentLocale | null;
}

/**
 * The session's locale. Once signed in, the national environment decides
 * (GET /organisation/locale): its languages that this application has
 * catalogues for, in its order, its first time zone (the caller passes it)
 * and its currency. Before sign-in, or if it cannot be read, the platform's
 * packs this application has catalogues for and the device's time zone.
 * Nothing is compiled in: with no match the language is the fallback
 * catalogue's.
 */
export function sessionLocale({ packs, userLanguage, browserLanguages, timeZone, environment = null }: SessionLocaleInputs): LocaleContext {
  const offeredPacks = (packs ?? cataloguePacks())
    .filter((p) => p.status !== 'withdrawn' && appLanguages.some((c) => c.toLowerCase() === p.code.toLowerCase()));
  const platform = offeredPacks.length > 0 ? offeredPacks : cataloguePacks();
  const fromEnvironment = environment
    ? [environment.default_language, ...environment.additional_languages]
        .map((code) => platform.find((p) => baseOf(p.code) === baseOf(code)))
        .filter((p, i, a): p is LanguagePack => !!p && a.indexOf(p) === i)
    : [];
  const usable = fromEnvironment.length > 0 ? fromEnvironment : platform;
  const codes = usable.map((p) => p.code);
  const defaultLanguage = fromEnvironment.length > 0 ? codes[0]! : codes.find((c) => c === FALLBACK_LANGUAGE) ?? codes[0]!;
  const resolved = resolveLocale({
    environment: { defaultLanguage, additionalLanguages: codes.filter((c) => c !== defaultLanguage), timeZones: [timeZone], currency: environment?.currency ?? null },
    languagePacks: usable,
    userLanguage,
    userTimeZone: timeZone,
    browserLanguages,
  });
  return { ...resolved, language: regionalTag(resolved.language, browserLanguages) };
}

const baseOf = (tag: string) => tag.split('-')[0]!.toLowerCase();

/**
 * Packs name bare languages ("en"); formatting with a bare tag would apply
 * one region's conventions to everyone (dates, hours, first day of the
 * week). The browser's own tag for the same language carries the person's
 * region ("en-GH"), so it is used for formatting; messages fall back from
 * it to the pack's catalogue.
 */
export function regionalTag(language: string, browserLanguages: readonly string[]): string {
  for (const tag of browserLanguages) {
    let canonical: string | undefined;
    try { canonical = Intl.getCanonicalLocales(tag)[0]; } catch { continue; }
    if (canonical && baseOf(canonical) === baseOf(language) && canonical.includes('-')) return canonical;
  }
  return language;
}

/** The offered language a tag belongs to ("en-GH" is English). */
export function offeredCode(locale: LocaleContext): string {
  return locale.languages.find((l) => baseOf(l.code) === baseOf(locale.language))?.code ?? locale.language;
}
