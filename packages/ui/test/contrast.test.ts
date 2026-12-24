import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTRAST_PAIRS } from '../src/themes/contrast-pairs.js';

// Parses the THYRON theme: each block's custom properties, with light-dark()
// split into its light and dark values.
const THEME = readFileSync(join(__dirname, '..', 'src', 'themes', 'thyron.css'), 'utf8');
const PALETTE = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'docs', 'brand', 'palette.json'), 'utf8')) as {
  contrast: { use: string; fg: string; bg: string; ratio: number; min: number }[];
};

function block(selector: string): Record<string, string> {
  const start = THEME.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no block ${selector}`);
  const body = THEME.slice(start + selector.length + 2, THEME.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--thy-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

function side(value: string, scheme: 'light' | 'dark'): string {
  const m = /^light-dark\(\s*([^,]+?)\s*,\s*([^)]+?)\s*\)$/.exec(value);
  return m ? (scheme === 'light' ? m[1]! : m[2]!) : value;
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

const base = block(':root');
const highContrast = { ...base, ...block('[data-contrast="more"]') };

describe('theme contrast (WCAG 2.2 AA)', () => {
  it('the contrast formula is right', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
  });

  for (const [name, tokens] of [['standard', base], ['high contrast', highContrast]] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      it(`${name}, ${scheme}: every token pair used for text meets 4.5:1 and every component pair 3:1`, () => {
        const failures: string[] = [];
        for (const p of CONTRAST_PAIRS) {
          const fg = tokens[p.fg], bg = tokens[p.bg];
          if (!fg || !bg) { failures.push(`${p.fg} on ${p.bg}: not defined`); continue; }
          const ratio = contrast(side(fg, scheme), side(bg, scheme));
          const need = name === 'high contrast' && p.min === 4.5 ? 7 : p.min; // high contrast aims at AAA for text
          if (process.env.THY_CONTRAST_REPORT) console.log(name, scheme, p.fg, p.bg, ratio.toFixed(2));
          if (ratio < need) failures.push(`${p.fg} on ${p.bg} (${p.use}): ${ratio.toFixed(2)} < ${need}`);
        }
        expect(failures).toEqual([]);
      });
    }
  }

  it('the operating-system high contrast block equals the explicit one', () => {
    const media = THEME.slice(THEME.indexOf('@media (prefers-contrast: more)'));
    const inner = Object.fromEntries([...media.matchAll(/(--thy-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
    expect(inner).toEqual(block('[data-contrast="more"]'));
  });

  /** Pairings of palette.json that the theme replaces with a stronger one, and why. */
  const STRONGER: Record<string, string> = {
    'light: input border on background (non-text)': 'borders use Neutral 500, which also reaches 3:1 on the light surface (Neutral 400 gives 2.88:1 there)',
  };

  it('every pairing recorded in palette.json is a pair of the theme (or replaced by a stronger one), and meets its minimum', () => {
    const missing: string[] = [];
    for (const entry of PALETTE.contrast) {
      if (STRONGER[entry.use]) continue;
      const scheme = entry.use.startsWith('dark') ? 'dark' : 'light';
      expect(contrast(entry.fg, entry.bg), entry.use).toBeGreaterThanOrEqual(entry.min);
      expect(contrast(entry.fg, entry.bg), entry.use).toBeCloseTo(entry.ratio, 1);
      const used = CONTRAST_PAIRS.some((p) => p.min <= entry.min + 1e-9 && p.min >= entry.min - 1e-9
        && side(base[p.fg] ?? '', scheme) === entry.fg.toLowerCase() && side(base[p.bg] ?? '', scheme) === entry.bg.toLowerCase());
      if (!used) missing.push(`${entry.use} (${entry.fg} on ${entry.bg})`);
    }
    expect(missing).toEqual([]);
    expect(Object.keys(STRONGER).every((u) => PALETTE.contrast.some((e) => e.use === u))).toBe(true);
    // The replacement is at least as strong as the recorded pairing, on every light surface.
    const border = side(base['--thy-color-border']!, 'light');
    for (const s of ['--thy-color-bg', '--thy-color-surface', '--thy-color-surface-raised']) expect(contrast(border, side(base[s]!, 'light'))).toBeGreaterThanOrEqual(3);
  });

  it('Aurum is never body text on white: no text pair puts the brand gold on a light surface', () => {
    const gold = ['#a8711a', '#e0a43a', '#f0c46e', '#f6dda8', '#7e540f'];
    const offenders = CONTRAST_PAIRS.filter((p) => p.min === 4.5 && gold.includes(side(base[p.fg] ?? '', 'light')));
    expect(offenders.map((p) => p.fg)).toEqual([]);
  });
});
