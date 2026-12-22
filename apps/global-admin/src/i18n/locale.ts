import { FALLBACK_LANGUAGE, isValidTimeZone, resolveLocale, type Catalogues, type LanguagePack, type LocaleContext } from '@thyron/web-core';
import ar from './messages/ar.json' with { type: 'json' };
import en from './messages/en.json' with { type: 'json' };
import fr from './messages/fr.json' with { type: 'json' };

/** The console's own catalogues, merged over the design system's. English is complete; the others are checked by a test. */
export const appCatalogues: Catalogues = { en, fr, ar };

const base = (tag: string) => tag.split('-')[0]!.toLowerCase();
const translated = new Set(Object.keys(appCatalogues));

/**
 * The staff member's own time zone, as the browser reports it. Staff work
 * across countries, so the console is not tied to one national environment:
 * times are shown in the person's zone, and the zone is named on screen.
 */
export function browserTimeZone(): string | null {
  const tz = new Intl.DateTimeFormat(FALLBACK_LANGUAGE).resolvedOptions().timeZone;
  return tz && isValidTimeZone(tz) ? tz : null;
}

export function browserLanguages(): readonly string[] {
  return typeof navigator === 'undefined' ? [] : navigator.languages ?? [];
}

/**
 * The languages the console offers: the platform's language packs (GET
 * /global/language-packs) that are not withdrawn and that the console has a
 * catalogue for. Before sign-in, when the packs cannot be read yet, the
 * console's catalogues themselves.
 */
export function offeredLanguages(packs: readonly LanguagePack[]): string[] {
  const usable = packs.filter((p) => p.status !== 'withdrawn' && translated.has(base(p.code))).map((p) => p.code);
  return usable.length > 0 ? usable : [...translated];
}

/**
 * The session's locale. Nothing is assumed about a country: the language is
 * the person's choice, else the browser's first offered preference, else the
 * fallback catalogue's language; the time zone is the browser's; there is no
 * currency (money is always shown with the currency of the record).
 */
export function staffLocale(packs: readonly LanguagePack[], userLanguage: string | null, timeZone: string): LocaleContext {
  const offered = offeredLanguages(packs);
  const first = offered.find((c) => c === FALLBACK_LANGUAGE) ?? offered[0]!;
  return resolveLocale({
    environment: { defaultLanguage: first, additionalLanguages: offered.filter((c) => c !== first), timeZones: [timeZone], currency: null },
    languagePacks: packs,
    userLanguage,
    userTimeZone: timeZone,
    browserLanguages: browserLanguages(),
  });
}

/** A language's own name (autonym), for the language picker. */
export function autonym(code: string, fallback: string): string {
  try {
    return new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? fallback;
  } catch {
    return fallback;
  }
}
