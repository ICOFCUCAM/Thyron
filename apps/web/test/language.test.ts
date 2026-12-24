import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderSite } from '../src/render';
import { LOCALES, REFERENCE_LOCALE } from '../src/site';
import { ASSETS, settings } from './helpers';

/**
 * Language selection at the root (/). The server (nginx/nginx.conf) redirects
 * to the home page in the visitor's preferred language; this test checks its
 * two maps against src/site.ts and runs the same expression on examples
 * (nginx uses PCRE; the expression is also valid JavaScript). test_nginx.py
 * checks the real server, the browser suite a real browser.
 */
const conf = readFileSync(new URL('../nginx/nginx.conf', import.meta.url), 'utf8');
const tagMap = /map \$http_accept_language \$thyron_language_tag \{\s*default (\w+);\s*"~\*([^"]+)" \$1;\s*\}/.exec(conf);
const caseMap = /map \$thyron_language_tag \$thyron_language \{([^}]+)\}/.exec(conf);

function choose(acceptLanguage: string): string {
  const m = new RegExp(tagMap![2]!, 'i').exec(acceptLanguage);
  return (m ? m[1]! : tagMap![1]!).toLowerCase();
}

describe('language selection at the root', () => {
  it('lists exactly the site languages, and falls back to the reference language', () => {
    expect(tagMap, 'the Accept-Language map').toBeTruthy();
    expect(tagMap![1]).toBe(REFERENCE_LOCALE);
    const alternatives = /\((\w+(?:\|\w+)*)\)/.exec(tagMap![2]!)![1]!.split('|').sort();
    expect(alternatives).toEqual(LOCALES.map((l) => l.code).sort());
    const lower = [...caseMap![1]!.matchAll(/~\*\^(\w+)\$ (\w+);/g)].map((m) => [m[1], m[2]]);
    expect(lower).toEqual(LOCALES.map((l) => [l.code, l.code]));
    expect(/default (\w+);/.exec(caseMap![1]!)![1]).toBe(REFERENCE_LOCALE);
    expect(conf).toMatch(/location = \/ \{[\s\S]*?add_header Vary "Accept-Language" always;\s*return 302 \/\$thyron_language\/;/);
  });

  it.each([
    ['', 'en'],
    ['fr', 'fr'],
    ['fr-CA,fr;q=0.9,en;q=0.8', 'fr'],
    ['ar-EG', 'ar'],
    ['AR-EG,ar;q=0.9', 'ar'],
    ['de-DE,de;q=0.9,ar;q=0.5,fr;q=0.4', 'ar'],
    ['de, FR ;q=0.7', 'fr'],
    ['en-001,fr;q=0.5', 'en'],
    ['fr;q=0,en;q=0.5', 'en'],
    ['fr;q=0.0,ar;q=0.3', 'ar'],
    ['fr;q=0.05', 'fr'],
    ['*', 'en'],
    ['de,es,pt-BR', 'en'],
    ['frx,arabic', 'en'],
    ['sw,lg;q=0.8', 'en'],
  ])('Accept-Language %j opens /%s/', (header, expected) => {
    expect(choose(header)).toBe(expected);
  });

  it('the static root page (for hosts without the server) has no splash: it sends the browser on to the reference language', () => {
    const root = renderSite(settings(), ASSETS).find((f) => f.file === 'index.html')!.body;
    expect(root).toContain(`<meta http-equiv="refresh" content="0; url=/${REFERENCE_LOCALE}/"/>`);
    expect(root).toContain('<meta name="robots" content="noindex, nofollow"/>');
    for (const l of LOCALES) expect(root).toContain(`href="/${l.code}/" hrefLang="${l.code}"`);
  });

  it('every page has a language switcher to the same page in every language', () => {
    for (const { file, body } of renderSite(settings(), ASSETS)) {
      const m = /^(en|fr|ar)\/(.*)index\.html$/.exec(file);
      if (!m) continue;
      for (const l of LOCALES) expect(body, file).toContain(`href="/${l.code}/${m[2]}" lang="${l.code}" hrefLang="${l.code}"`);
    }
  });
});
