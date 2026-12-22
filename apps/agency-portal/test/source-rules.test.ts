import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanTree } from '../../../packages/web-core/test/support/no-defaults.js';

const APP = join(__dirname, '..');
const SRC = join(APP, 'src');

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p, ext) : ext.test(n) ? [p] : [];
  });
}

describe('source rules of the agency portal', () => {
  it('no country, currency, language, time zone or region compiled in', () => {
    expect(scanTree(SRC, () => false)).toEqual([]);
  });

  it('no hard-coded user-facing text: every string comes from a catalogue', () => {
    const found: string[] = [];
    for (const f of files(SRC, /\.tsx$/)) {
      const src = readFileSync(f, 'utf8').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
      for (const m of src.matchAll(/(?<!=)>\s*([^<>{}\n]*\p{L}[^<>{}\n]*)\s*</gu)) {
        if (/[:,;()=|&?]/.test(m[1]!) || /^\s*(Promise|Record|Omit|Pick|Partial|Readonly|Set|Map)\s*$/.test(m[1]!)) continue;
        found.push(`${relative(SRC, f)}: ${m[1]!.trim()}`);
      }
      for (const m of src.matchAll(/\b(aria-label|title|placeholder|alt|label)="([^"]*\p{L}[^"]*)"/gu)) found.push(`${relative(SRC, f)}: ${m[1]}="${m[2]}"`);
    }
    expect(found).toEqual([]);
  });

  it('no inline styles or scripts (the content security policy has no unsafe-inline)', () => {
    expect(files(SRC, /\.tsx$/).filter((f) => /\bstyle=\{|dangerouslySetInnerHTML/.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f))).toEqual([]);
    const html = readFileSync(join(APP, 'index.html'), 'utf8');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(html).not.toMatch(/\sstyle=|<style/);
  });

  it('tokens are never stored: only the connection hand-off (no token) uses session storage', () => {
    for (const f of files(SRC, /\.tsx?$/)) {
      const src = readFileSync(f, 'utf8');
      expect(src, relative(SRC, f)).not.toMatch(/localStorage|indexedDB|document\.cookie/);
      if (/sessionStorage/.test(src)) expect(relative(SRC, f)).toBe(join('pages', 'ConnectCallback.tsx'));
    }
  });

  it('no former product name and no AI model identifiers', () => {
    for (const f of files(APP, /\.(tsx?|json|html|css|md)$/).filter((p) => !p.includes('node_modules') && !p.includes(`${APP}/dist`))) {
      const src = readFileSync(f, 'utf8');
      expect(src, relative(APP, f)).not.toMatch(new RegExp(['civic', 'intel'].join(''), 'i'));
      expect(src, relative(APP, f)).not.toMatch(/\b(claude|gpt|gemini|llama|mistral)-[a-z0-9]/i);
    }
  });
});
