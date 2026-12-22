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

describe('source rules of the staff console', () => {
  it('no country, currency, language, time zone or region compiled in', () => {
    expect(scanTree(SRC, () => false)).toEqual([]);
  });

  it('no hard-coded user-facing text: every string comes from a catalogue', () => {
    const found: string[] = [];
    for (const f of files(SRC, /\.tsx$/)) {
      const src = readFileSync(f, 'utf8').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
      for (const m of src.matchAll(/(?<!=)>\s*([^<>{}\n]*\p{L}[^<>{}\n]*)\s*</gu)) {
        if (/[:,;()=|&]/.test(m[1]!) || /^\s*[a-z_]+\.[a-z_]+\s*$/.test(m[1]!) || /^\s*(Promise|Record|Omit|Pick|Partial|Readonly|HTMLDivElement|HTMLTextAreaElement)\s*$/.test(m[1]!)) continue;
        found.push(`${relative(SRC, f)}: ${m[1]!.trim()}`);
      }
      for (const m of src.matchAll(/\b(aria-label|title|placeholder|alt|label)="([^"]*\p{L}[^"]*)"/gu)) found.push(`${relative(SRC, f)}: ${m[1]}="${m[2]}"`);
    }
    expect(found).toEqual([]);
  });

  it('no inline styles or scripts (strict content security policy)', () => {
    expect(files(SRC, /\.tsx$/).filter((f) => /\bstyle=\{|dangerouslySetInnerHTML/.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f))).toEqual([]);
    const html = readFileSync(join(APP, 'index.html'), 'utf8');
    expect(html).not.toMatch(/<style|style=|<script(?![^>]*\bsrc=)/);
  });

  it('never stores tokens', () => {
    for (const f of files(SRC, /\.tsx?$/)) expect(readFileSync(f, 'utf8'), relative(SRC, f)).not.toMatch(/localStorage|sessionStorage/);
  });

  it('CSS uses logical properties only (right to left needs no overrides)', () => {
    const css = readFileSync(join(SRC, 'app.css'), 'utf8');
    expect(css).not.toMatch(/\b(margin|padding|border)-(left|right)\b|\b(left|right)\s*:|text-align:\s*(left|right)|float:\s*(left|right)/);
  });
});
