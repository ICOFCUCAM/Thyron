/**
 * Every pair of theme tokens that components use together, foreground on
 * background, with the WCAG 2.2 AA minimum it must meet: 4.5:1 for text,
 * 3:1 for user-interface components and focus indicators (1.4.3, 1.4.11).
 * The THYRON theme (src/themes/thyron.css) passes this list in light, dark
 * and high contrast (test/contrast.test.ts), and the list covers every
 * pairing that docs/brand/palette.json records.
 */
export interface ContrastPair {
  fg: string;
  bg: string;
  min: 4.5 | 3;
  use: string;
}

const text = (fg: string, bg: string, use: string): ContrastPair => ({ fg, bg, min: 4.5, use });
const ui = (fg: string, bg: string, use: string): ContrastPair => ({ fg, bg, min: 3, use });

const SURFACES = ['--thy-color-bg', '--thy-color-surface', '--thy-color-surface-raised'];

export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  ...SURFACES.flatMap((s) => [
    text('--thy-color-text', s, 'body text'),
    text('--thy-color-text-muted', s, 'hints and secondary text'),
    text('--thy-color-link', s, 'links'),
    text('--thy-color-error-text', s, 'field errors'),
    text('--thy-color-accent', s, 'secondary button text and borders'),
    ui('--thy-color-border', s, 'input borders'),
    ui('--thy-color-focus', s, 'focus indicator'),
    ui('--thy-color-accent', s, 'primary button against the page'),
    ui('--thy-color-danger', s, 'danger button against the page'),
    ui('--thy-color-brand', s, 'brand gold line: the active item, the logo arc (never text)'),
    text('--thy-color-success', s, 'success text'),
    text('--thy-color-warning', s, 'warning text'),
  ]),
  text('--thy-color-text', '--thy-color-accent-subtle', 'text on a hovered surface'),
  text('--thy-color-link', '--thy-color-accent-subtle', 'ghost button text, hovered'),
  text('--thy-color-on-accent', '--thy-color-accent', 'primary button text'),
  text('--thy-color-on-accent', '--thy-color-accent-hover', 'primary button text, hovered'),
  text('--thy-color-on-danger', '--thy-color-danger', 'danger button text'),
  text('--thy-color-on-danger', '--thy-color-danger-hover', 'danger button text, hovered'),
  ...['neutral', 'info', 'success', 'warning', 'danger'].map((t) => text(`--thy-tone-${t}-fg`, `--thy-tone-${t}-bg`, `${t} badge and toast`)),
  ...['--thy-chart-1', '--thy-chart-2', '--thy-chart-3', '--thy-chart-4', '--thy-chart-5', '--thy-chart-6', '--thy-chart-7', '--thy-chart-8']
    .map((c) => ui(c, '--thy-color-bg', 'chart marks on the page')),
];
