import { compareCatalogues } from '@thyron/web-core';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allCatalogues } from '../src/messages/index.js';

const SRC = join(__dirname, '..', 'src');
// French and Arabic are separate chunks in the application; the test loads every catalogue first.
const appCatalogues = await allCatalogues();
const en = appCatalogues.en!;

function sources(dir: string): string {
  return readdirSync(dir).map((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(n) ? readFileSync(p, 'utf8') : '';
  }).join('\n');
}

describe('message catalogues', () => {
  for (const language of ['fr', 'ar']) {
    it(`${language}: every English key, with the same ICU arguments`, () => {
      const r = compareCatalogues(en, appCatalogues[language]!, language);
      expect(r.argumentMismatch).toEqual([]);
      expect(r.extra).toEqual([]);
      // Arabic is a beta language pack; its catalogue is nevertheless complete here.
      expect(r.missing).toEqual([]);
    });
  }

  it('every key the code names exists in English', () => {
    const code = sources(SRC);
    const used = new Set([...code.matchAll(/['"`](app\.[A-Za-z0-9_.]*[A-Za-z0-9_])['"`]/g)].map((m) => m[1]!));
    expect([...used].filter((k) => !(k in en))).toEqual([]);
  });

  it('only app.* keys, and ui.problem.* explanations of domain problem codes', () => {
    expect(Object.keys(en).filter((k) => !k.startsWith('app.') && !/^ui\.problem\.[a-z_]+\.[a-z_]+$/.test(k))).toEqual([]);
  });
});
