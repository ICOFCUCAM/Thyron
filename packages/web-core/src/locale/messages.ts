import { IntlMessageFormat } from 'intl-messageformat';
import { FALLBACK_LANGUAGE } from './resolve.js';

/** A message catalogue: keys to ICU MessageFormat strings. */
export type Catalogue = Readonly<Record<string, string>>;

/** Catalogues by language tag (`fr`, `fr-CM`, `ar`, ...). The fallback catalogue is required. */
export type Catalogues = Readonly<Record<string, Catalogue>>;

export type MessageValues = Record<string, string | number | boolean | Date | null | undefined>;

export interface Translator {
  readonly language: string;
  /** Formats a message; falls back to the language's base, then to the fallback catalogue, then shows the key. */
  t(key: string, values?: MessageValues): string;
  has(key: string): boolean;
}

export interface TranslatorOptions {
  language: string;
  catalogues: Catalogues;
  timeZone?: string;
  /** Reports a key missing from the language (and found, or not, in the fallback). Never throws. */
  onMissing?: (key: string, language: string) => void;
}

/** Merges catalogues language by language (application catalogues over the design system's). */
export function mergeCatalogues(...sets: Catalogues[]): Catalogues {
  const out: Record<string, Record<string, string>> = {};
  for (const set of sets) for (const [lang, cat] of Object.entries(set)) out[lang] = { ...out[lang], ...cat };
  return out;
}

function chainFor(language: string, catalogues: Catalogues): string[] {
  const chain: string[] = [];
  const parts = language.split('-');
  for (let i = parts.length; i > 0; i--) {
    const tag = parts.slice(0, i).join('-');
    const found = Object.keys(catalogues).find((k) => k.toLowerCase() === tag.toLowerCase());
    if (found && !chain.includes(found)) chain.push(found);
  }
  if (catalogues[FALLBACK_LANGUAGE] && !chain.includes(FALLBACK_LANGUAGE)) chain.push(FALLBACK_LANGUAGE);
  return chain;
}

/**
 * ICU MessageFormat translation (plural, select, number and date arguments)
 * through intl-messageformat, with compiled messages cached. Arguments are
 * formatted in the session language even when the text came from the
 * fallback catalogue.
 */
export function createTranslator(opts: TranslatorOptions): Translator {
  if (!opts.catalogues[FALLBACK_LANGUAGE]) throw new TypeError(`The ${FALLBACK_LANGUAGE} fallback catalogue is required`);
  const chain = chainFor(opts.language, opts.catalogues);
  const compiled = new Map<string, IntlMessageFormat>();
  const formats = opts.timeZone
    ? { date: { short: { timeZone: opts.timeZone, dateStyle: 'short' as const }, medium: { timeZone: opts.timeZone, dateStyle: 'medium' as const }, long: { timeZone: opts.timeZone, dateStyle: 'long' as const } },
        time: { short: { timeZone: opts.timeZone, timeStyle: 'short' as const } } }
    : undefined;

  function lookup(key: string): { text: string; lang: string } | null {
    for (const lang of chain) {
      const text = opts.catalogues[lang]?.[key];
      if (typeof text === 'string') return { text, lang };
    }
    return null;
  }

  return {
    language: opts.language,
    has: (key) => lookup(key) !== null,
    t(key, values) {
      const hit = lookup(key);
      if (!hit) { opts.onMissing?.(key, opts.language); return key; }
      if (hit.lang !== chain[0]) opts.onMissing?.(key, opts.language);
      let mf = compiled.get(key);
      if (!mf) {
        try {
          mf = new IntlMessageFormat(hit.text, opts.language, formats as never, { ignoreTag: true });
        } catch {
          opts.onMissing?.(key, opts.language);
          return key;
        }
        compiled.set(key, mf);
      }
      const out = mf.format(values as Record<string, never>);
      return Array.isArray(out) ? out.join('') : String(out);
    },
  };
}

export interface CatalogueReport {
  language: string;
  /** Keys of the fallback catalogue the language lacks. */
  missing: string[];
  /** Keys the language has that the fallback catalogue does not (likely stale). */
  extra: string[];
  /** Keys whose ICU arguments differ from the fallback's (a translation that would drop a value). */
  argumentMismatch: string[];
}

function argumentsOf(message: string): string[] {
  // Top-level and nested `{name` / `{name, type` openings; `#` is not an argument.
  const names = new Set<string>();
  for (const m of message.matchAll(/\{\s*([A-Za-z_][\w]*)\s*(?:[,}])/g)) names.add(m[1]!);
  return [...names].sort();
}

/** Compares a catalogue with the fallback catalogue, key by key. */
export function compareCatalogues(fallback: Catalogue, other: Catalogue, language: string): CatalogueReport {
  const missing = Object.keys(fallback).filter((k) => !(k in other)).sort();
  const extra = Object.keys(other).filter((k) => !(k in fallback)).sort();
  const argumentMismatch = Object.keys(fallback)
    .filter((k) => k in other && argumentsOf(fallback[k]!).join() !== argumentsOf(other[k]!).join())
    .sort();
  return { language, missing, extra, argumentMismatch };
}
