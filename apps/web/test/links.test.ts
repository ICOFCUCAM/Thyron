import { describe, expect, it } from 'vitest';
import { LOCALES, PAGE_IDS, renderSite, type OutputFile } from '../src/render';
import { ASSETS, settings } from './helpers';

/** Link checker: every internal address in every rendered page leads to a file the build writes. */
function urlFor(file: string): string {
  return '/' + file.replace(/index\.html$/, '');
}

function check(files: OutputFile[]) {
  const pages = new Map(files.filter((f) => f.file.endsWith('.html')).map((f) => [urlFor(f.file), f.body]));
  const existing = new Set([...files.map((f) => '/' + f.file), ...pages.keys(), ...Object.values(ASSETS).flatMap((v) => (typeof v === 'string' ? [v] : Object.values(v)))]);
  const ids = (body: string) => new Set([...body.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const dead: string[] = [];
  let checked = 0;
  for (const [url, body] of pages) {
    for (const m of body.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
      const ref = m[1]!;
      if (/^(mailto:|https?:\/\/(127\.0\.0\.1|localhost|site\.test))/.test(ref)) continue;
      checked += 1;
      if (/^[a-z]+:/i.test(ref)) { dead.push(`${url} -> ${ref} (external)`); continue; }
      const [path, hash] = ref.split('#') as [string, string | undefined];
      const target = path === '' ? url : path;
      if (!existing.has(target)) { dead.push(`${url} -> ${ref}`); continue; }
      if (hash && !ids(pages.get(target) ?? '').has(hash)) dead.push(`${url} -> ${ref} (no such fragment)`);
    }
  }
  return { dead, checked, pages: pages.size };
}

describe('internal links', () => {
  it('has no dead internal link or fragment (no site URL)', () => {
    const r = check(renderSite(settings(), ASSETS));
    expect(r.dead).toEqual([]);
    // Every page in every language, plus the root fallback and the 404 page.
    expect(r.pages).toBe(2 + LOCALES.length * PAGE_IDS.length);
    expect(r.checked).toBeGreaterThan(1000);
  });

  it('has no dead link with a site URL (absolute alternates point at the same pages)', () => {
    const files = renderSite(settings({ THYRON_WEB_SITE_URL: 'https://site.test', THYRON_WEB_INDEXING: 'allow' }), ASSETS);
    const r = check(files);
    expect(r.dead).toEqual([]);
    const sitemap = files.find((f) => f.file === 'sitemap.xml')!.body;
    const locs = [...sitemap.matchAll(/<loc>https:\/\/site\.test([^<]+)<\/loc>/g)].map((m) => m[1]);
    // The root redirects, so the sitemap lists every page in every language and not the root.
    expect(locs.length).toBe(LOCALES.length * PAGE_IDS.length);
    const pages = new Set(files.filter((f) => f.file.endsWith('.html') && f.file !== '404.html' && f.file !== 'index.html').map((f) => urlFor(f.file)));
    expect(new Set(locs)).toEqual(pages);
  });
});
