import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanTree } from '../../web-core/test/support/no-defaults.js';

const SRC = join(__dirname, '..', 'src');

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p, ext) : ext.test(n) ? [p] : [];
  });
}

describe('source rules of @thyron/ui', () => {
  it('no country, currency, language, time zone or region compiled in', () => {
    expect(scanTree(SRC, () => false)).toEqual([]);
  });

  it('no hard-coded user-facing text in components: every string comes from a catalogue', () => {
    const found: string[] = [];
    for (const f of files(SRC, /\.tsx$/)) {
      const src = readFileSync(f, 'utf8').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
      // JSX text with letters (×, *, ›, ‹ are symbols, hidden from assistive technology).
      // Type arguments (`Promise<void>`, `Record<a, b>`) are not text: skip `=>` and typed fragments.
      for (const m of src.matchAll(/(?<!=)>\s*([^<>{}\n]*\p{L}[^<>{}\n]*)\s*</gu)) {
        if (/[:,;()=|]/.test(m[1]!) || /^\s*(Promise|Record|Omit|Pick|Partial|Readonly)\s*$/.test(m[1]!)) continue;
        found.push(`${relative(SRC, f)}: ${m[1]!.trim()}`);
      }
      for (const m of src.matchAll(/\b(aria-label|title|placeholder|alt|label)="([^"]*\p{L}[^"]*)"/gu)) found.push(`${relative(SRC, f)}: ${m[1]}="${m[2]}"`);
    }
    expect(found).toEqual([]);
  });

  it('the text check finds hard-coded text', () => {
    const sample = '<p>Save changes</p><button aria-label="Close">x</button>';
    expect([...sample.matchAll(/(?<!=)>\s*([^<>{}\n]*\p{L}[^<>{}\n]*)\s*</gu)].map((m) => m[1])).toEqual(['Save changes', 'x']);
  });

  it('no inline styles (the content security policy has no unsafe-inline)', () => {
    const found = files(SRC, /\.tsx$/).filter((f) => /\bstyle=\{/.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f));
    expect(found).toEqual([]);
  });

  it('no token or storage of tokens in the design system', () => {
    for (const f of files(SRC, /\.tsx?$/)) expect(readFileSync(f, 'utf8'), relative(SRC, f)).not.toMatch(/localStorage|sessionStorage|getAccessToken/);
  });
});
