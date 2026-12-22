import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { compareCatalogues, STATUS_VALUES } from '@thyron/web-core';
import { describe, expect, it } from 'vitest';
import ar from '../gallery/messages/ar.json' with { type: 'json' };
import galleryEn from '../gallery/messages/en.json' with { type: 'json' };
import fr from '../gallery/messages/fr.json' with { type: 'json' };
import { uiCatalogues, uiCatalogueStatus } from '../src/index.js';

const en = uiCatalogues.en!;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(n) ? [readFileSync(p, 'utf8')] : [];
  });
}

describe('message catalogues', () => {
  for (const [language, catalogue] of Object.entries(uiCatalogues)) {
    if (language === 'en') continue;
    it(`${language}: every English key exists, or is reported for a beta language`, () => {
      const r = compareCatalogues(en, catalogue, language);
      expect(r.argumentMismatch, 'a translation drops or renames an ICU argument').toEqual([]);
      expect(r.extra, 'keys the English catalogue does not have').toEqual([]);
      if (uiCatalogueStatus[language] === 'beta') {
        if (r.missing.length) console.warn(`[catalogue] ${language} (beta) lacks ${r.missing.length} keys, shown in English: ${r.missing.join(', ')}`);
      } else {
        expect(r.missing).toEqual([]);
      }
    });
  }

  it('the gallery catalogues match too', () => {
    for (const [lang, c] of Object.entries({ fr, ar })) {
      const r = compareCatalogues(galleryEn, c, lang);
      expect([r.missing, r.extra, r.argumentMismatch]).toEqual([[], [], []]);
    }
  });

  it('every status value of the API contract has a label', () => {
    expect(STATUS_VALUES.filter((s) => !(`ui.status.${s}` in en))).toEqual([]);
  });

  it('every key the components use exists in the English catalogue', () => {
    const used = new Set<string>();
    for (const src of sources(join(__dirname, '..', 'src'))) {
      for (const m of src.matchAll(/\bt\(\s*['`](ui\.[a-zA-Z0-9_.]+)['`]/g)) used.add(m[1]!);
      for (const m of src.matchAll(/\bt\(\s*\w+\s*\?\s*'(ui\.[\w.]+)'\s*:\s*'(ui\.[\w.]+)'/g)) { used.add(m[1]!); used.add(m[2]!); }
      if (src.includes('`ui.date.${part}`')) for (const p of ['day', 'month', 'year']) used.add(`ui.date.${p}`);
    }
    expect(used.size).toBeGreaterThan(20);
    expect([...used].filter((k) => !(k in en))).toEqual([]);
  });

  it('the sign-in label the end-to-end tests click is "Sign in"', () => {
    expect(en['ui.auth.signIn']).toBe('Sign in');
  });

  it('every catalogue parses as ICU', async () => {
    const { IntlMessageFormat } = await import('intl-messageformat');
    for (const [lang, c] of Object.entries({ ...uiCatalogues, galleryEn, fr, ar })) {
      for (const [k, v] of Object.entries(c)) expect(() => new IntlMessageFormat(v, lang === 'galleryEn' ? 'en' : lang), `${lang} ${k}`).not.toThrow();
    }
  });
});
