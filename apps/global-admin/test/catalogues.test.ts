import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../src/i18n/messages/en.json';
import fr from '../src/i18n/messages/fr.json';
import ar from '../src/i18n/messages/ar.json';
import uiEn from '../../../packages/ui/src/messages/en.json';

const SRC = join(__dirname, '..', 'src');
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(n) ? [readFileSync(p, 'utf8')] : [];
  });
}

describe('message catalogues', () => {
  const catalogues = { fr, ar } as Record<string, Record<string, string>>;
  for (const [lang, cat] of Object.entries(catalogues)) {
    it(`${lang} has every English key, with the same placeholders`, () => {
      expect(Object.keys(cat).sort()).toEqual(Object.keys(en).sort());
      for (const [k, v] of Object.entries(en)) expect(placeholders(cat[k]!), `${lang} ${k}`).toEqual(placeholders(v));
    });
  }

  it('every literal key the console uses is in a catalogue', () => {
    const known = new Set([...Object.keys(en), ...Object.keys(uiEn)]);
    const used = new Set(sources(SRC).flatMap((s) => [...s.matchAll(/t\('((?:ga|ui)\.[A-Za-z0-9_.]+)'/g)].map((m) => m[1]!)));
    expect([...used].filter((k) => !known.has(k))).toEqual([]);
  });

  it('no empty message and the product is named THYRON', () => {
    for (const c of [en, fr, ar] as Record<string, string>[]) for (const [k, v] of Object.entries(c)) expect(v.trim(), k).not.toBe('');
    expect(en['ga.brand.title']).toContain('THYRON');
  });
});
