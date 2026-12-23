import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Colour contrast of the site's theme (WCAG 2.2 AA: 4.5:1 for text, 3:1 for
 * focus indicators and other non-text contrast). axe cannot measure text on the
 * hero's gradient, so every pair the style sheet uses is checked here from the
 * custom properties in src/styles/site.css.
 */
const css = readFileSync(new URL('../src/styles/site.css', import.meta.url), 'utf8');
const vars = Object.fromEntries([...css.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [m[1]!, m[2]!]));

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
const v = (name: string) => { const h = vars[name]; if (!h) throw new Error(`--${name} is not defined`); return rgb(h); };
/** The lightest point of the hero: the blue glow (rgb(47 111 190) at 22%) over the darker ink. */
const glow: [number, number, number] = v('ink-2').map((c, i) => Math.round(c * 0.78 + [47, 111, 190][i]! * 0.22)) as [number, number, number];
const utility = rgb('#0c1015');

const TEXT: [string, [number, number, number], [number, number, number]][] = [
  ['text on paper', v('text'), v('paper')],
  ['text on surface', v('text'), v('surface')],
  ['muted on paper', v('muted'), v('paper')],
  ['muted on surface', v('muted'), v('surface')],
  ['link on paper', v('accent'), v('paper')],
  ['link on surface', v('accent'), v('surface')],
  ['link hover on paper', v('accent-hover'), v('paper')],
  ['button text on accent', v('on-accent'), v('accent')],
  ['text on ink', v('on-ink'), v('ink')],
  ['muted text on ink', v('on-ink-muted'), v('ink')],
  ['muted text on ink-2', v('on-ink-muted'), v('ink-2')],
  ['accent text on ink', v('on-ink-accent'), v('ink')],
  ['text on hero glow', v('on-ink'), glow],
  ['muted text on hero glow', v('on-ink-muted'), glow],
  ['accent text on hero glow', v('on-ink-accent'), glow],
  ['muted text on utility bar', v('on-ink-muted'), utility],
  ['ink on light button', v('ink'), v('on-ink')],
  ['in-development badge', v('dev-fg'), v('dev-bg')],
  ['planned badge', v('planned-fg'), v('planned-bg')],
  ['draft banner', v('text'), v('draft-bg')],
];
const NON_TEXT: [string, [number, number, number], [number, number, number]][] = [
  ['focus on paper', v('focus'), v('paper')],
  ['focus on surface', v('focus'), v('surface')],
  ['focus on ink', v('focus-on-ink'), v('ink')],
  ['focus on hero glow', v('focus-on-ink'), glow],
  ['secondary button border on paper', v('accent'), v('paper')],
  ['secondary button border on ink', v('on-ink-muted'), v('ink')],
];

describe('theme contrast', () => {
  for (const [name, fg, bg] of TEXT) it(`${name} ≥ 4.5:1`, () => expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5));
  for (const [name, fg, bg] of NON_TEXT) it(`${name} ≥ 3:1`, () => expect(ratio(fg, bg)).toBeGreaterThanOrEqual(3));
});
