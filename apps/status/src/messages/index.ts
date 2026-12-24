import type { Catalogues } from '@thyron/web-core';
import ar from './ar.json' with { type: 'json' };
import en from './en.json' with { type: 'json' };
import fr from './fr.json' with { type: 'json' };

/** The status page's messages, merged over the design system's. The page's languages are these catalogues: there is no default. */
export const appCatalogues: Catalogues = { en, fr, ar };

export const appLanguages: readonly string[] = Object.keys(appCatalogues);

/** The name of a language in that language, from its own catalogue. */
export function languageName(code: string): string {
  return appCatalogues[code]?.['st.language.name'] ?? code;
}
