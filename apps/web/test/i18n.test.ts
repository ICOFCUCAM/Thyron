import { describe, expect, it } from 'vitest';
import { CATALOGUES } from '../src/i18n';
import { LOCALES, PAGE_IDS, isPageId } from '../src/site';

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

/** Keys whose values are codes, identical in every language (never translated). */
const CODE_KEYS = new Set(['id', 'status', 'page', 'setting', 'tone']);
const PLACEHOLDER = /\{(\w+)\}/g;
const placeholders = (s: string) => [...s.matchAll(PLACEHOLDER)].map((m) => m[1]).sort();

/** Walks the reference and the translation together and reports every difference. */
function compare(ref: Json, other: Json, path: string, problems: string[]) {
  if (typeof ref === 'string') {
    if (typeof other !== 'string') { problems.push(`${path}: expected text`); return; }
    if (other.trim() === '') problems.push(`${path}: empty`);
    const key = path.split('.').pop()!.replace(/\[\d+\]$/, '');
    if (CODE_KEYS.has(key) && other !== ref) problems.push(`${path}: code "${other}" differs from "${ref}"`);
    if (placeholders(ref).join() !== placeholders(other).join()) problems.push(`${path}: placeholders differ`);
    return;
  }
  if (Array.isArray(ref)) {
    if (!Array.isArray(other)) { problems.push(`${path}: expected a list`); return; }
    if (ref.length !== other.length) problems.push(`${path}: ${other.length} items, reference has ${ref.length}`);
    ref.forEach((r, i) => other[i] !== undefined && compare(r, other[i]!, `${path}[${i}]`, problems));
    return;
  }
  if (ref && typeof ref === 'object') {
    if (!other || typeof other !== 'object' || Array.isArray(other)) { problems.push(`${path}: expected an object`); return; }
    for (const k of Object.keys(ref)) {
      if (!(k in other)) problems.push(`${path}.${k}: missing`);
      else compare(ref[k]!, other[k]!, `${path}.${k}`, problems);
    }
    for (const k of Object.keys(other)) if (!(k in ref)) problems.push(`${path}.${k}: not in the reference`);
  }
}

describe('message catalogues', () => {
  const en = CATALOGUES.en as unknown as Json;

  it('has a catalogue for every site language and no other', () => {
    expect(Object.keys(CATALOGUES).sort()).toEqual(LOCALES.map((l) => l.code).sort());
  });

  it('gives every page its messages and navigation label', () => {
    for (const l of LOCALES) {
      const m = CATALOGUES[l.code]!;
      expect(Object.keys(m.pages).sort()).toEqual([...PAGE_IDS].sort());
      expect(Object.keys(m.common.nav).sort()).toEqual([...PAGE_IDS].sort());
    }
  });

  for (const l of LOCALES.filter((x) => x.code !== 'en')) {
    it(`${l.code}: every key of the English reference, same structure, same codes and placeholders, nothing empty`, () => {
      const problems: string[] = [];
      compare(en, CATALOGUES[l.code] as unknown as Json, l.code, problems);
      expect(problems).toEqual([]);
    });
  }

  it('en: no empty text', () => {
    const problems: string[] = [];
    compare(en, en, 'en', problems);
    expect(problems).toEqual([]);
  });

  it('links only to pages that exist, and section ids are unique per page', () => {
    for (const l of LOCALES) {
      for (const [pid, page] of Object.entries(CATALOGUES[l.code]!.pages)) {
        const links = [...(page.hero.actions ?? []), ...page.sections.flatMap((s) => s.links ?? [])];
        for (const link of links) expect(isPageId(link.page), `${l.code}/${pid} links to ${link.page}`).toBe(true);
        const ids = page.sections.map((s) => s.id);
        expect(new Set(ids).size, `${l.code}/${pid} section ids`).toBe(ids.length);
      }
    }
  });
});
