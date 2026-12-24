#!/usr/bin/env node
// Generates the THYRON theme (src/themes/thyron.css) from the approved brand
// palette, docs/brand/palette.json (owner decision D-41).
//
// Every colour of the theme is a palette entry ("ink.900"), or a mix of two
// palette entries (status tints, a hover shade), or a palette entry with an
// alpha (shadows, the dialog backdrop). No colour is typed in here, so the
// theme cannot drift from the palette: test/theme.test.ts regenerates the
// file and fails when the committed one differs.
//
//   node packages/ui/scripts/theme.mjs          writes src/themes/thyron.css
//   node packages/ui/scripts/theme.mjs --check  exits 1 when it is out of date
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Node gives a file: URL; a test runner may serve modules under another scheme.
const local = (p) => { const u = new URL(p, import.meta.url); return u.protocol === 'file:' ? fileURLToPath(u) : decodeURIComponent(u.pathname); };
export const PALETTE_URL = local('../../../docs/brand/palette.json');
export const THEME_URL = local('../src/themes/thyron.css');
const MARK_ON_DARK_URL = local('../../../docs/brand/logo/thyron-mark-on-dark.svg');

/** "ink.900" → "#0c1322" (lower case, as the theme writes colours). */
export function colour(palette, ref) {
  const [family, shade] = ref.split('.');
  const hex = palette.palette[family]?.[shade];
  if (!hex) throw new Error(`palette.json has no ${ref}`);
  return hex.toLowerCase();
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

/** `weight` of `a` mixed with the rest of `b`, in sRGB: a tint or a shade of a palette colour. */
export function mix(palette, a, b, weight) {
  const [x, y] = [rgb(colour(palette, a)), rgb(colour(palette, b))];
  return toHex(x.map((v, i) => v * weight + y[i] * (1 - weight)));
}

const alpha = (palette, ref, a) => `rgb(${rgb(colour(palette, ref)).join(' ')} / ${a})`;

/** A value of the theme: a palette reference, ['mix', a, b, weight] or ['alpha', ref, opacity]. */
function value(palette, v) {
  if (Array.isArray(v)) return v[0] === 'mix' ? mix(palette, v[1], v[2], v[3]) : v[0] === 'alpha' ? alpha(palette, v[1], v[2]) : v[1];
  return colour(palette, v);
}

/**
 * The roles of docs/brand/BRAND.md §3: in light, Ink text and Ink primary
 * buttons with white text, Meridian 600 links; in dark, Ink 950/900/800
 * surfaces, the Aurum 400 primary button with Ink text, Meridian 300 links.
 * Focus rings are Meridian. Aurum is never text on white (--thy-color-brand
 * is for lines, marks and the active item only).
 * Each entry: [light, dark].
 */
export const ROLES = {
  // Surfaces and text
  '--thy-color-bg': ['neutral.0', 'ink.950'],
  '--thy-color-surface': ['neutral.25', 'ink.900'],
  '--thy-color-surface-raised': ['neutral.0', 'ink.800'],
  '--thy-color-surface-sunken': ['neutral.50', 'ink.950'],
  '--thy-color-text': ['ink.900', 'neutral.text-on-dark'],
  '--thy-color-text-muted': ['neutral.600', 'neutral.muted-on-dark'],
  // Borders of controls: Neutral 500 in light, not 400, so that they reach 3:1 on the light surface (Neutral 25) too.
  '--thy-color-border': ['neutral.500', 'neutral.500'],
  '--thy-color-border-subtle': ['neutral.100', 'ink.700'],
  // Action and focus
  '--thy-color-accent': ['ink.900', 'aurum.400'],
  '--thy-color-accent-hover': ['ink.700', 'aurum.300'],
  '--thy-color-on-accent': ['neutral.0', 'ink.900'],
  '--thy-color-accent-subtle': ['neutral.50', 'ink.700'],
  '--thy-color-link': ['meridian.600', 'meridian.300'],
  '--thy-color-focus': ['meridian.600', 'meridian.400'],
  '--thy-color-brand': ['aurum.600', 'aurum.400'],
  '--thy-color-danger': ['danger.600', 'danger.300'],
  '--thy-color-danger-hover': [['mix', 'danger.600', 'ink.950', 0.82], ['mix', 'danger.300', 'neutral.0', 0.8]],
  '--thy-color-on-danger': ['neutral.0', 'ink.900'],
  '--thy-color-error-text': ['danger.600', 'danger.300'],
  '--thy-color-success': ['success.600', 'success.300'],
  '--thy-color-warning': ['warning.600', 'warning.300'],
  '--thy-color-backdrop': [['alpha', 'ink.950', 0.5], ['alpha', 'ink.950', 0.72]],
  // Status tones (badges, toasts): foreground on its own tinted background
  '--thy-tone-neutral-bg': ['neutral.50', 'ink.700'],
  '--thy-tone-neutral-fg': ['neutral.700', 'neutral.text-on-dark'],
  '--thy-tone-info-bg': [['mix', 'meridian.600', 'neutral.0', 0.09], ['mix', 'meridian.300', 'ink.900', 0.14]],
  '--thy-tone-info-fg': ['meridian.700', 'meridian.300'],
  '--thy-tone-success-bg': [['mix', 'success.600', 'neutral.0', 0.09], ['mix', 'success.300', 'ink.900', 0.12]],
  '--thy-tone-success-fg': ['success.600', 'success.300'],
  '--thy-tone-warning-bg': [['mix', 'warning.300', 'neutral.0', 0.16], ['mix', 'warning.300', 'ink.900', 0.12]],
  '--thy-tone-warning-fg': ['warning.600', 'warning.300'],
  '--thy-tone-danger-bg': [['mix', 'danger.600', 'neutral.0', 0.08], ['mix', 'danger.300', 'ink.900', 0.12]],
  '--thy-tone-danger-fg': ['danger.600', 'danger.300'],
  // The logo drawn by the theme (the "auto" logo components): the tile, the arc, the bar and the wordmark.
  '--thy-logo-tile': ['ink.900', 'logo.tile-on-dark'],
  '--thy-logo-arc': ['aurum.400', 'aurum.400'],
  '--thy-logo-bar': ['neutral.0', 'neutral.0'],
  '--thy-logo-word': ['ink.900', 'neutral.0'],
};

/**
 * Elevation colours: soft, ink-tinted shadows in light and deeper ones in
 * dark. light-dark() takes colours only, so the theme gives the shadow
 * colours and tokens.css composes --thy-shadow-1..3 from them.
 */
const SHADOWS = {
  '--thy-shadow-color-soft': [['alpha', 'ink.900', 0.06], ['alpha', 'ink.950', 0.45]],
  '--thy-shadow-color': [['alpha', 'ink.900', 0.1], ['alpha', 'ink.950', 0.6]],
  '--thy-shadow-color-strong': [['alpha', 'ink.900', 0.18], ['alpha', 'ink.950', 0.8]],
};

/**
 * High contrast: near-black on white and white on near-black, every text pair
 * at 7:1 or more (AAA), borders and focus at full strength. The status colours
 * are deepened (light) with Ink so they reach 7:1.
 */
export const HIGH_CONTRAST = {
  '--thy-color-bg': ['neutral.0', 'ink.950'],
  '--thy-color-surface': ['neutral.0', 'ink.950'],
  '--thy-color-surface-raised': ['neutral.0', 'ink.950'],
  '--thy-color-surface-sunken': ['neutral.0', 'ink.950'],
  '--thy-color-text': ['ink.950', 'neutral.0'],
  '--thy-color-text-muted': ['ink.800', 'neutral.text-on-dark'],
  '--thy-color-border': ['ink.950', 'neutral.0'],
  '--thy-color-border-subtle': ['neutral.700', 'neutral.200'],
  '--thy-color-accent': ['ink.950', 'aurum.300'],
  '--thy-color-accent-hover': ['ink.700', 'aurum.200'],
  '--thy-color-on-accent': ['neutral.0', 'ink.950'],
  '--thy-color-accent-subtle': ['neutral.0', 'ink.950'],
  '--thy-color-link': ['meridian.700', 'meridian.300'],
  '--thy-color-focus': ['ink.950', 'neutral.0'],
  '--thy-color-brand': ['aurum.700', 'aurum.300'],
  '--thy-color-danger': [['mix', 'danger.600', 'ink.950', 0.75], 'danger.300'],
  '--thy-color-danger-hover': [['mix', 'danger.600', 'ink.950', 0.55], 'neutral.0'],
  '--thy-color-on-danger': ['neutral.0', 'ink.950'],
  '--thy-color-error-text': [['mix', 'danger.600', 'ink.950', 0.75], 'danger.300'],
  '--thy-color-success': [['mix', 'success.600', 'ink.950', 0.7], 'success.300'],
  '--thy-color-warning': [['mix', 'warning.600', 'ink.950', 0.8], 'warning.300'],
  '--thy-color-backdrop': [['alpha', 'ink.950', 0.7], ['alpha', 'ink.950', 0.85]],
  '--thy-tone-neutral-bg': ['neutral.0', 'ink.950'],
  '--thy-tone-neutral-fg': ['ink.950', 'neutral.0'],
  '--thy-tone-info-bg': ['neutral.0', 'ink.950'],
  '--thy-tone-info-fg': ['meridian.700', 'meridian.300'],
  '--thy-tone-success-bg': ['neutral.0', 'ink.950'],
  '--thy-tone-success-fg': [['mix', 'success.600', 'ink.950', 0.7], 'success.300'],
  '--thy-tone-warning-bg': ['neutral.0', 'ink.950'],
  '--thy-tone-warning-fg': [['mix', 'warning.600', 'ink.950', 0.8], 'warning.300'],
  '--thy-tone-danger-bg': ['neutral.0', 'ink.950'],
  '--thy-tone-danger-fg': [['mix', 'danger.600', 'ink.950', 0.75], 'danger.300'],
};

/** The palette with the on-dark logo tile, which docs/brand/logo/thyron-mark-on-dark.svg defines. */
export function withLogo(palette) {
  const svg = readFileSync(MARK_ON_DARK_URL, 'utf8');
  const tile = /<rect [^>]*rx="15" fill="(#[0-9A-Fa-f]{6})"/.exec(svg)?.[1];
  if (!tile) throw new Error('no tile colour in thyron-mark-on-dark.svg');
  return { ...palette, palette: { ...palette.palette, logo: { 'tile-on-dark': tile } } };
}

const FONTS = [
  '  /* Typography (BRAND.md §4): IBM Plex, served from THYRON\'s own files (src/fonts.css), then Noto Sans and system fonts for other scripts. */',
  '  --thy-font-family: "IBM Plex Sans", "IBM Plex Sans Arabic", "Noto Sans", system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif;',
  '  --thy-font-family-arabic: "IBM Plex Sans Arabic", "IBM Plex Sans", "Noto Sans Arabic", "Noto Sans", system-ui, "Segoe UI", Tahoma, sans-serif;',
  '  --thy-font-family-mono: "IBM Plex Mono", ui-monospace, "SFMono-Regular", Menlo, Consolas, "Noto Sans Mono", monospace;',
];

const pair = ([light, dark]) => `light-dark(${light}, ${dark})`;

/** The theme's CSS text for `palette` (the parsed palette.json). */
export function renderTheme(rawPalette) {
  const palette = withLogo(rawPalette);
  const lines = (roles, indent) => Object.entries(roles).map(([k, v]) => `${indent}${k}: ${pair(v.map((x) => value(palette, x)))};`);
  const chart = rawPalette.chart.light.map((light, i) => `  --thy-chart-${i + 1}: light-dark(${light.toLowerCase()}, ${rawPalette.chart.dark[i].toLowerCase()});`);
  if (chart.length !== 8 || rawPalette.chart.dark.length !== 8) throw new Error('palette.json must give eight chart colours per theme');
  const hc = lines(HIGH_CONTRAST, '  ');
  return [
    '/*',
    ' * THYRON design system: THE THYRON THEME (approved identity, D-41).',
    ' *',
    ' * GENERATED from docs/brand/palette.json by packages/ui/scripts/theme.mjs:',
    ' * do not edit by hand. Change the palette (an owner decision, docs/brand/BRAND.md)',
    ' * or the roles in the script, then run `node packages/ui/scripts/theme.mjs`.',
    ' * test/theme.test.ts fails when this file and the palette disagree, and',
    ' * test/contrast.test.ts holds every pair of tokens to WCAG 2.2 AA (7:1 text in high contrast).',
    ' *',
    ' * Light and dark come from `light-dark()`: the page follows the operating',
    ' * system unless an ancestor sets data-theme="light" or data-theme="dark".',
    ' * High contrast applies with prefers-contrast: more, or data-contrast="more"',
    ' * (data-contrast="standard" opts out).',
    ' */',
    '',
    ':root {',
    '  color-scheme: light dark;',
    '',
    ...FONTS,
    '',
    ...lines(ROLES, '  '),
    '',
    '  /* Elevation (tokens.css composes the shadows) */',
    ...lines(SHADOWS, '  '),
    '',
    '  /* Charts (palette.json chart.light / chart.dark): eight colours each, at least 3:1 on the background, apart under colour-vision deficiencies. */',
    ...chart,
    '}',
    '',
    '[data-theme="light"] { color-scheme: light; }',
    '[data-theme="dark"] { color-scheme: dark; }',
    '',
    '/* High contrast (explicit choice) */',
    '[data-contrast="more"] {',
    ...hc,
    '}',
    '',
    '/* High contrast (operating system preference); must equal the block above (the contrast test checks it). */',
    '@media (prefers-contrast: more) {',
    '  :root:not([data-contrast="standard"]) {',
    ...lines(HIGH_CONTRAST, '    '),
    '  }',
    '}',
    '',
  ].join('\n');
}

export function readPalette() {
  return JSON.parse(readFileSync(PALETTE_URL, 'utf8'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const css = renderTheme(readPalette());
  if (process.argv.includes('--check')) {
    const ok = readFileSync(THEME_URL, 'utf8') === css;
    console.log(ok ? 'thyron.css is up to date' : 'thyron.css is out of date: run node packages/ui/scripts/theme.mjs');
    process.exit(ok ? 0 : 1);
  }
  writeFileSync(THEME_URL, css);
  console.log('wrote src/themes/thyron.css from docs/brand/palette.json');
}
