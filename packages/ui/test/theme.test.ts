import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain Node script, untyped
import { HIGH_CONTRAST, ROLES, readPalette, renderTheme } from '../scripts/theme.mjs';
// @ts-expect-error: a plain Node script, untyped
import { packageDir, renderFonts } from '../scripts/fonts.mjs';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// The theme cannot drift from the approved palette (docs/brand/palette.json,
// D-41): the committed CSS must be exactly what the generator writes from it.
describe('the THYRON theme is generated from docs/brand/palette.json', () => {
  it('src/themes/thyron.css is up to date (run node packages/ui/scripts/theme.mjs)', () => {
    expect(read('src/themes/thyron.css')).toBe(renderTheme(readPalette()));
  });

  it('a change of the palette changes the theme', () => {
    const palette = readPalette();
    palette.palette.ink['900'] = '#000001';
    expect(renderTheme(palette)).toContain('--thy-color-text: light-dark(#000001,');
  });

  it('a role that names a colour missing from the palette fails', () => {
    const palette = readPalette();
    delete palette.palette.meridian['600'];
    expect(() => renderTheme(palette)).toThrow(/palette.json has no meridian.600/);
  });

  it('every semantic token of the standard theme is also set for high contrast, except the logo and elevation', () => {
    const missing = Object.keys(ROLES).filter((k) => !k.startsWith('--thy-logo-') && !(k in HIGH_CONTRAST));
    expect(missing).toEqual([]);
  });

  it('the brand roles of BRAND.md §3', () => {
    const css = read('src/themes/thyron.css');
    const role = (t: string) => new RegExp(`${t}: light-dark\\((#[0-9a-f]{6}), (#[0-9a-f]{6})\\)`).exec(css)!.slice(1);
    const p = readPalette().palette;
    const lc = (s: string) => s.toLowerCase();
    expect(role('--thy-color-text')[0]).toBe(lc(p.ink['900']));                                   // light: Ink text
    expect(role('--thy-color-accent')).toEqual([lc(p.ink['900']), lc(p.aurum['400'])]);          // primary: Ink (light), Aurum 400 (dark)
    expect(role('--thy-color-on-accent')).toEqual([lc(p.neutral['0']), lc(p.ink['900'])]);       // white on Ink, Ink on Aurum
    expect(role('--thy-color-link')).toEqual([lc(p.meridian['600']), lc(p.meridian['300'])]);    // links
    expect(role('--thy-color-focus').every((c) => (Object.values(p.meridian) as string[]).map(lc).includes(c))).toBe(true); // Meridian focus
    expect([role('--thy-color-bg')[1], role('--thy-color-surface')[1], role('--thy-color-surface-raised')[1]]).toEqual([p.ink['950'], p.ink['900'], p.ink['800']].map(lc));
  });

  it('the eight chart colours of each theme, in order, as --thy-chart-1..8', () => {
    const css = read('src/themes/thyron.css');
    const { chart } = readPalette();
    for (let i = 0; i < 8; i++) expect(css).toContain(`--thy-chart-${i + 1}: light-dark(${chart.light[i].toLowerCase()}, ${chart.dark[i].toLowerCase()});`);
    expect(css).not.toContain('--thy-chart-9');
  });

  it('nothing refers to the provisional theme any more', () => {
    expect(existsSync(join(ROOT, 'src/themes/provisional.css'))).toBe(false);
    for (const f of ['src/styles.css', 'scripts/copy-css.mjs', 'package.json', 'README.md']) expect(read(f), f).not.toMatch(/provisional\.css/);
  });
});

describe('fonts: IBM Plex, self-hosted', () => {
  it('src/fonts.css is up to date (run node packages/ui/scripts/fonts.mjs)', () => {
    expect(read('src/fonts.css')).toBe(renderFonts());
  });

  it('Plex Sans 400–700, Plex Sans Arabic 400 and 600, Plex Mono 400 and 500; woff2 only, each with a unicode range', () => {
    const css = read('src/fonts.css');
    const faces = [...css.matchAll(/@font-face \{([^}]*)\}/g)].map((m) => m[1]!);
    const weights = (family: string) => [...new Set(faces.filter((f) => f.includes(`font-family: "${family}";`)).map((f) => /font-weight: (\d+)/.exec(f)![1]))].sort();
    expect(weights('IBM Plex Sans')).toEqual(['400', '500', '600', '700']);
    expect(weights('IBM Plex Sans Arabic')).toEqual(['400', '600']);
    expect(weights('IBM Plex Mono')).toEqual(['400', '500']);
    for (const f of faces) {
      expect(f).toMatch(/unicode-range: U\+/);
      expect(f).toMatch(/font-display: swap/);
      expect(f).not.toMatch(/\.woff\)|format\("woff"\)/);
    }
  });

  it('every font address is a file of an installed @fontsource package (no font service, no third-party request)', () => {
    const urls = [...read('src/fonts.css').matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(20);
    for (const u of urls) {
      expect(u).toMatch(/^@fontsource\/ibm-plex-[a-z-]+\/files\/[\w-]+\.woff2$/);
      const [scope, name, ...rest] = u.split('/');
      expect(existsSync(join(packageDir(`${scope}/${name}`), ...rest)), u).toBe(true);
    }
  });

  it('the theme names Plex first, then Noto Sans and system fonts, and the styles load the fonts first', () => {
    const css = read('src/themes/thyron.css');
    expect(css).toMatch(/--thy-font-family: "IBM Plex Sans", "IBM Plex Sans Arabic", "Noto Sans", system-ui/);
    expect(css).toMatch(/--thy-font-family-mono: "IBM Plex Mono",/);
    expect(read('src/styles.css').split('\n').find((l) => l.startsWith('@import'))).toBe('@import "./fonts.css";');
  });
});
