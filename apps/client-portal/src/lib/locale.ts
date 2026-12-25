import { FALLBACK_LANGUAGE, matchLanguage, type LanguagePack, type NationalLocaleSettings } from '@thyron/web-core';

/**
 * Where the session's language, time zones and currency come from.
 *
 * The national environment decides them (specification 20; migration 0014).
 * After sign-in the portal reads them from GET /organisation/locale: the
 * environment's languages (those this application has a catalogue for), its
 * time zones, the first its main one, and its currency. Before sign-in, and
 * if that route cannot be read, the portal offers the platform's language
 * packs and the device's time zone, and says so on the Settings screen.
 * Nothing is compiled in: every value comes from the API, the browser or the
 * user.
 */
export type LocaleSource = 'pre_session' | 'national_environment' | 'platform_packs';

/** What GET /organisation/locale returns. */
export interface EnvironmentLocale { default_language: string; additional_languages: string[]; time_zones: string[]; currency: string | null }

/** The languages this application has catalogues for (English is the fallback catalogue). */
export function catalogueLanguages(catalogues: Record<string, unknown>): string[] {
  return Object.keys(catalogues);
}

/** The time zone of the user's device (not a default of this application). */
export function deviceTimeZone(): string | null {
  try { return new Intl.DateTimeFormat(FALLBACK_LANGUAGE).resolvedOptions().timeZone || null; } catch { return null; }
}

export function deviceLanguages(): readonly string[] {
  return typeof navigator === 'undefined' ? [] : (navigator.languages ?? [navigator.language]).filter(Boolean);
}

function orderByBrowser(codes: string[], browser: readonly string[]): string[] {
  for (const b of browser) {
    const m = matchLanguage(b, codes);
    if (m) return [m, ...codes.filter((c) => c !== m)];
  }
  return codes;
}

/** Before sign-in: the catalogues this application has, the device's preferred language first, and the device's time zone. */
export function preSessionSettings(available: string[], browser: readonly string[] = deviceLanguages()): NationalLocaleSettings {
  const codes = orderByBrowser(available.includes(FALLBACK_LANGUAGE) ? available : [FALLBACK_LANGUAGE, ...available], browser);
  const zone = deviceTimeZone();
  return { defaultLanguage: codes[0]!, additionalLanguages: codes.slice(1), timeZones: zone ? [zone] : [], currency: null };
}

/**
 * After sign-in, until the API reports the national environment: the
 * platform's language packs (not withdrawn) that this application has a
 * catalogue for, and the device's time zone. No currency: amounts are shown
 * only in the currency the API sends with them.
 */
export function platformPackSettings(packs: readonly LanguagePack[], available: string[], browser: readonly string[] = deviceLanguages()): NationalLocaleSettings {
  const usable = packs.filter((p) => p.status !== 'withdrawn' && available.includes(p.code)).map((p) => p.code);
  if (usable.length === 0) return preSessionSettings(available, browser);
  const codes = orderByBrowser(usable, browser);
  const zone = deviceTimeZone();
  return { defaultLanguage: codes[0]!, additionalLanguages: codes.slice(1), timeZones: zone ? [zone] : [], currency: null };
}

/**
 * After sign-in: the caller's national environment. Its languages in its own
 * order, without those this application has no catalogue for (or whose pack
 * is withdrawn); its time zones; its currency. If none of its languages can
 * be shown, the platform's packs; if it lists no time zone, the device's.
 */
export function environmentSettings(env: EnvironmentLocale, packs: readonly LanguagePack[], available: string[], browser: readonly string[] = deviceLanguages()): NationalLocaleSettings {
  const withdrawn = new Set(packs.filter((p) => p.status === 'withdrawn').map((p) => p.code.toLowerCase()));
  const codes = [env.default_language, ...env.additional_languages]
    .map((c) => matchLanguage(c, available) ?? null)
    .filter((c): c is string => !!c && !withdrawn.has(c.toLowerCase()))
    .filter((c, i, a) => a.indexOf(c) === i);
  const fallback = platformPackSettings(packs, available, browser);
  const zone = deviceTimeZone();
  const timeZones = env.time_zones.length > 0 ? [...env.time_zones] : zone ? [zone] : [];
  return codes.length > 0
    ? { defaultLanguage: codes[0]!, additionalLanguages: codes.slice(1), timeZones, currency: env.currency ?? null }
    : { ...fallback, timeZones, currency: env.currency ?? null };
}
