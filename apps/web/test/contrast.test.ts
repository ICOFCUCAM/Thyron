import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import palette from '../../../docs/brand/palette.json';

/**
 * Colour contrast of the site's theme (WCAG 2.2 AA: 4.5:1 for text, 3:1 for
 * focus indicators and other non-text contrast). axe cannot measure text on the
 * hero's gradient, so every pair the style sheets use is checked here. The
 * palette is styles/brand.css (which must equal docs/brand/palette.json); the
 * roles are the custom properties of styles/site.css that name palette colours.
 */
const read = (f: string) => readFileSync(new URL(`../src/styles/${f}`, import.meta.url), 'utf8');
const brandCss = read('brand.css');
const siteCss = read('site.css');
const pagesCss = read('pages.css');
const brand = Object.fromEntries([...brandCss.matchAll(/--(brand-[\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [m[1]!, m[2]!.toLowerCase()]));
const roles = Object.fromEntries([...siteCss.matchAll(/--([\w-]+):\s*var\(--(brand-[\w-]+)\)\s*;/g)].map((m) => [m[1]!, m[2]!]));

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function luminance([r, g, b]: [number, number, number]) {
  const c = [r, g, b].map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
function ratio(a: [number, number, number], b: [number, number, number]) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
/** A site role (site.css) or a palette entry (brand-…), as RGB. */
const v = (name: string): [number, number, number] => {
  const key = name.startsWith('brand-') ? name : roles[name];
  if (!key) throw new Error(`--${name} is not a colour role`);
  const hex = brand[key];
  if (!hex) throw new Error(`--${key} is not in brand.css`);
  return rgb(hex);
};
const mix = (fg: [number, number, number], bg: [number, number, number], a: number) =>
  fg.map((c, i) => Math.round(c * a + bg[i]! * (1 - a))) as [number, number, number];
/** The lightest point of the hero: the Meridian glow (--glow, 20%) over the lighter ink. */
const glow = mix(v('brand-meridian-600'), v('ink-2'), 0.2);

describe('brand palette', () => {
  it('brand.css holds exactly the values of docs/brand/palette.json', () => {
    const expected: Record<string, string> = {};
    for (const [fam, vals] of Object.entries(palette.palette)) for (const [k, hex] of Object.entries(vals)) expected[`brand-${fam}-${k}`] = hex.toLowerCase();
    for (const theme of ['light', 'dark'] as const) palette.chart[theme].forEach((hex, i) => { expected[`brand-chart-${theme}-${i + 1}`] = hex.toLowerCase(); });
    expect(brand).toEqual(expected);
  });

  it('no other style sheet writes a colour value: only brand.css does', () => {
    for (const [name, css] of [['site.css', siteCss], ['pages.css', pagesCss]] as const) {
      const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
      expect(code.match(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/gi), name).toBeNull();
    }
  });
});

const TEXT: [string, [number, number, number], [number, number, number]][] = [
  ['text on paper', v('text'), v('paper')],
  ['text on surface', v('text'), v('surface')],
  ['muted on paper', v('muted'), v('paper')],
  ['muted on surface', v('muted'), v('surface')],
  ['muted on related band', v('muted'), v('brand-neutral-50')],
  ['link on paper', v('accent'), v('paper')],
  ['link on surface', v('accent'), v('surface')],
  ['link hover on paper', v('accent-hover'), v('paper')],
  ['kicker and step number (Aurum 700) on paper', v('brand-aurum-700'), v('paper')],
  ['kicker and step number (Aurum 700) on surface', v('brand-aurum-700'), v('surface')],
  ['button text on accent', v('on-accent'), v('accent')],
  ['primary button on light (text on ink 900)', v('on-ink'), v('ink-2')],
  ['gold button text', v('ink-2'), v('gold')],
  ['gold button hover text', v('ink-2'), v('gold-soft')],
  ['text on ink', v('on-ink'), v('ink')],
  ['muted text on ink', v('on-ink-muted'), v('ink')],
  ['muted text on ink-2', v('on-ink-muted'), v('ink-2')],
  ['muted text on ink-3 (open menu, cards on dark)', v('on-ink-muted'), v('ink-3')],
  ['accent text on ink', v('on-ink-accent'), v('ink')],
  ['eyebrow (Aurum 300) on ink', v('gold-soft'), v('ink')],
  ['eyebrow (Aurum 300) on hero glow', v('gold-soft'), glow],
  ['text on hero glow', v('on-ink'), glow],
  ['muted text on hero glow', v('on-ink-muted'), glow],
  ['accent text on hero glow', v('on-ink-accent'), glow],
  ['status line text', v('on-ink-muted'), v('ink-2')],
  ['ink on light button', v('ink'), v('on-ink')],
  ['in-development badge', v('dev-fg'), v('dev-bg')],
  ['in-development badge on surface', v('dev-fg'), v('surface')],
  ['planned badge', v('planned-fg'), v('planned-bg')],
  ['planned badge on surface', v('planned-fg'), v('surface')],
  ['draft banner', v('text'), v('draft-bg')],
];
const NON_TEXT: [string, [number, number, number], [number, number, number]][] = [
  ['focus on paper', v('focus'), v('paper')],
  ['focus on surface', v('focus'), v('surface')],
  ['focus on ink', v('focus-on-ink'), v('ink')],
  ['focus on hero glow', v('focus-on-ink'), glow],
  ['secondary button border on paper', v('accent'), v('paper')],
  ['secondary button border on ink', v('on-ink-muted'), v('ink')],
  ['gold button on ink', v('gold'), v('ink')],
  ['current navigation marker (gold) on ink', v('gold'), v('ink')],
  ['draft banner line', v('draft-line'), v('draft-bg')],
];

describe('theme contrast', () => {
  for (const [name, fg, bg] of TEXT) it(`${name} ≥ 4.5:1`, () => expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5));
  for (const [name, fg, bg] of NON_TEXT) it(`${name} ≥ 3:1`, () => expect(ratio(fg, bg)).toBeGreaterThanOrEqual(3));
});
