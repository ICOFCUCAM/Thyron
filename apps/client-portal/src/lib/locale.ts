import { FALLBACK_LANGUAGE, matchLanguage, type LanguagePack, type NationalLocaleSettings } from '@thyron/web-core';

/**
 * Where the session's language, time zones and currency come from.
 *
 * The national environment decides them (specification 20; migration 0014),
 * but the API does not yet tell a customer's member what their environment
 * offers: the configuration package is staff-only and GET /identity/me does
 * not carry it (README, gap G-1). Until it does, the portal offers the
 * language packs of the platform for which it has a catalogue, and the time
 * zone of the user's own device, and says so on the Settings screen. Nothing
 * is compiled in: every value comes from the API, the browser or the user.
 */
export type LocaleSource = 'pre_session' | 'platform_packs';

/** The languages this application has catalogues for (English is the fallback catalogue). */
export function catalogueLanguages(catalogues: Record<string, unknown>): string[] {
  return Object.keys(catalogues);
}

/** The time zone of the user's device (not a default of this application). */
export function deviceTimeZone(): string | null {
  try { return new Intl.DateTimeFormat(FALLBACK_LANGUAGE).resolvedOptions().timeZone || null; } catch { return null; }
}

function deviceLanguages(): readonly string[] {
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
