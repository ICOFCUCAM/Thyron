import type { Catalogues } from '@thyron/web-core';
import ar from './ar.json' with { type: 'json' };
import en from './en.json' with { type: 'json' };
import fr from './fr.json' with { type: 'json' };

/** The application's messages, merged over the design system's. English is the fallback catalogue for missing keys only. */
export const appCatalogues: Catalogues = { en, fr, ar };

/** Complete catalogues are offered as available; beta ones may fall back to English for some keys (reported by the catalogue test). */
export const appCatalogueStatus: Readonly<Record<string, 'available' | 'beta'>> = { en: 'available', fr: 'available', ar: 'beta' };

export const appLanguages: readonly string[] = Object.keys(appCatalogues);

/** The name of a language in that language, from its own catalogue. */
export function languageName(code: string): string {
  return appCatalogues[code]?.['app.language.name'] ?? code;
}
