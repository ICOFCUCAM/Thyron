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

export interface SessionLocaleInputs {
  /** Language packs from `GET /global/language-packs`; null before sign-in. */
  packs: readonly LanguagePack[] | null;
  /** The user's own choice in the language picker. */
  userLanguage: string | null;
  browserLanguages: readonly string[];
  timeZone: string;
}

/**
 * The session's locale. The national environment's languages, time zones
 * and currency are not readable by customer users through the API yet (see
 * README, "Contract gaps"), so the languages offered are those the platform
 * publishes as packs and this application has catalogues for; the time zone
 * is the device's. Nothing is compiled in: with no match the language is
 * the fallback catalogue's.
 */
export function sessionLocale({ packs, userLanguage, browserLanguages, timeZone }: SessionLocaleInputs): LocaleContext {
  const offeredPacks = (packs ?? cataloguePacks())
    .filter((p) => p.status !== 'withdrawn' && appLanguages.some((c) => c.toLowerCase() === p.code.toLowerCase()));
  const usable = offeredPacks.length > 0 ? offeredPacks : cataloguePacks();
  const codes = usable.map((p) => p.code);
  const defaultLanguage = codes.find((c) => c === FALLBACK_LANGUAGE) ?? codes[0]!;
  const resolved = resolveLocale({
    environment: { defaultLanguage, additionalLanguages: codes.filter((c) => c !== defaultLanguage), timeZones: [timeZone], currency: null },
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
