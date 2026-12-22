import type { Catalogues } from '@thyron/web-core';
import ar from './ar.json' with { type: 'json' };
import en from './en.json' with { type: 'json' };
import fr from './fr.json' with { type: 'json' };

/**
 * The client portal's catalogues, merged over the design system's. English
 * is complete and is the fallback; French is complete; Arabic is beta
 * (missing keys fall back and are reported by the catalogue test).
 */
export const appCatalogues: Catalogues = { en, fr, ar };
