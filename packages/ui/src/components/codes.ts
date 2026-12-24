import type { I18n } from '../i18n/ThyronProvider.js';

/** A technical code with a label a person can read: `af-shared-1` → "Africa, shared 1". */
export interface ReadableCode { code: string; label: string; known: boolean }

/**
 * Turns a technical code (a deployment code, a platform region) into
 * plain language, from the catalogue's lexicon of code parts
 * (`ui.code.part.<part>`: geographic prefixes, "shared", "dedicated",
 * "prod" and the like). Numbers stay numbers (in the locale's digits);
 * unknown parts are kept as written. Nothing is assumed about the country
 * or region a code belongs to: the lexicon only names words. `known` is
 * false when no part was recognised, and the label is then the code.
 */
export function readableCode(code: string, { t, translator, fmt }: Pick<I18n, 't' | 'translator' | 'fmt'>): ReadableCode {
  const parts = code.trim().split(/[-_.\s/]+/u).filter(Boolean);
  let known = false;
  const words: string[] = [];
  let number: string | null = null;
  for (const p of parts) {
    const lower = p.toLowerCase();
    if (/^\d+$/.test(p)) { number = number === null ? fmt.number(Number(p)) : `${number}.${fmt.number(Number(p))}`; continue; }
    const key = `ui.code.part.${lower}`;
    if (translator.has(key)) { known = true; words.push(t(key)); }
    else words.push(p.length <= 3 ? p.toUpperCase() : p);
  }
  if (!known) return { code, label: code, known: false };
  const text = words.join(' ');
  const label = number === null ? text : t('ui.code.numbered', { name: text, number });
  return { code, label: label.charAt(0).toLocaleUpperCase() + label.slice(1), known: true };
}
