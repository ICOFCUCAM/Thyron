import type { Catalogues } from '@thyron/web-core';
import ar from './ar.json' with { type: 'json' };
import en from './en.json' with { type: 'json' };
import fr from './fr.json' with { type: 'json' };

/**
 * The design system's own messages, by language. English is the fallback
 * catalogue for missing keys only; the language shown always comes from the
 * national environment. Add a language by adding its file here.
 */
export const uiCatalogues: Catalogues = { en, fr, ar };

/**
 * Whether each catalogue is complete enough to be offered as a default
 * language ("available") or only as an additional one ("beta"), as the
 * language packs say (migration 0014). Missing keys fail the test for
 * available catalogues and are reported for beta ones.
 */
export const uiCatalogueStatus: Readonly<Record<string, 'available' | 'beta'>> = { en: 'available', fr: 'available', ar: 'beta' };
