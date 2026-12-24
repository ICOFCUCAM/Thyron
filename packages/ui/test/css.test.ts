import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const SHEETS = ['src/tokens/tokens.css', 'src/themes/thyron.css', 'src/fonts.css', 'src/components/components.css', 'src/components/shell.css', 'src/charts/charts.css', 'gallery/gallery.css'];

/** Declarations that depend on left and right, so would not mirror right to left. */
export function physicalDeclarations(css: string): string[] {
  const out: string[] = [];
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of body.matchAll(/([a-z-]+)\s*:\s*([^;{}]+)/g)) {
    const [prop, value] = [m[1]!, m[2]!.trim()];
    if (/(^|-)(left|right)(-|$)/.test(prop)) out.push(`${prop}: ${value}`);
    if (/^(float|clear|text-align|justify-self|caption-side)$/.test(prop) && /\b(left|right)\b/.test(value)) out.push(`${prop}: ${value}`);
    if (/^(margin|padding|inset|border-width|border-style|border-color|scroll-margin|scroll-padding)$/.test(prop)) {
      const v = value.split(/\s+(?![^(]*\))/);
      if (v.length === 4 && v[1] !== v[3]) out.push(`${prop}: ${value} (inline sides differ)`);
    }
    if (prop === 'border-radius') {
      const v = value.split(/\s+(?![^(]*\))/);
      if ((v.length === 2 || v.length === 3) && v[0] !== v[1]) out.push(`${prop}: ${value} (corners differ)`);
      if (v.length === 4 && (v[0] !== v[1] || v[2] !== v[3])) out.push(`${prop}: ${value} (corners differ)`);
    }
  }
  return out;
}

describe('style sheets use logical properties only', () => {
  it('the check catches physical declarations', () => {
    expect(physicalDeclarations('.a { margin-left: 1px; text-align: right; float: left; padding: 0 1px 0 2px; border-radius: 1px 0 0 0; left: 0 }')).toHaveLength(6);
    expect(physicalDeclarations('.a { margin-inline-start: 1px; text-align: start; padding: 0 1px; inset-inline-end: 0; border-radius: 4px 4px 0 0 }')).toEqual([]);
  });

  for (const sheet of SHEETS) {
    it(sheet, () => {
      expect(physicalDeclarations(readFileSync(join(ROOT, sheet), 'utf8'))).toEqual([]);
    });
  }

  for (const sheet of ['src/components/components.css', 'src/components/shell.css', 'src/charts/charts.css']) {
    it(`components read colours only from theme properties (${sheet})`, () => {
      const css = readFileSync(join(ROOT, sheet), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(css.match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/gi) ?? []).toEqual([]);
    });
  }

  it('the chart layer reads the chart palette by its names, --thy-chart-1..8', () => {
    const css = readFileSync(join(ROOT, 'src/charts/charts.css'), 'utf8');
    for (let i = 1; i <= 8; i++) expect(css).toContain(`var(--thy-chart-${i},`);
  });

  it('the html of the gallery has no inline style or script (the CSP forbids them)', () => {
    const html = readFileSync(join(ROOT, 'gallery/index.html'), 'utf8');
    expect(html).not.toMatch(/<style|style=|<script(?![^>]*\bsrc=)/);
    expect(readdirSync(join(ROOT, 'gallery')).filter((f) => f.endsWith('.html'))).toEqual(['index.html']);
  });
});
