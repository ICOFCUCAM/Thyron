import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { THYRON_PWA } from '../brand/pwa.mjs';

// The installable-app settings (mobile access, M15) follow the THYRON theme,
// and the icons they list exist at the sizes they claim, drawn from the brand
// files (docs/brand/logo).
const ICONS = join(__dirname, '..', 'brand', 'icons');
const THEME = readFileSync(join(__dirname, '..', 'src', 'themes', 'thyron.css'), 'utf8');
const lightDark = (prop: string) => {
  const m = THEME.match(new RegExp(`${prop}: light-dark\\((#[0-9a-f]{6}), (#[0-9a-f]{6})\\)`));
  return { light: m![1], dark: m![2] };
};
/** Width and height from a PNG's header. */
const pngSize = (file: string) => { const b = readFileSync(file); return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`; };

describe('THYRON_PWA', () => {
  it('is named THYRON only (no words of any language)', () => {
    expect([THYRON_PWA.name, THYRON_PWA.shortName]).toEqual(['THYRON', 'THYRON']);
  });

  it('takes its colours from the THYRON theme: the header (surface) and the page (background)', () => {
    expect(THYRON_PWA.themeColor).toEqual(lightDark('--thy-color-surface'));
    expect(THYRON_PWA.backgroundColor).toBe(lightDark('--thy-color-bg').light);
  });

  it('points the build at brand/icons/', () => {
    expect(THYRON_PWA.iconsDir.replace(/\\/g, '/')).toMatch(/\/brand\/icons\/?$/);
  });

  it('lists icons that exist, at their stated sizes, including a maskable one', () => {
    for (const icon of THYRON_PWA.icons) {
      const file = join(ICONS, icon.src.replace(/^icons\//, ''));
      expect(existsSync(file), icon.src).toBe(true);
      if (icon.type === 'image/png') expect(pngSize(file), icon.src).toBe(icon.sizes);
      else expect(readFileSync(file, 'utf8')).toMatch(/^<svg [^>]*viewBox="0 0 512 512"/);
    }
    expect(THYRON_PWA.icons.filter((i) => i.purpose === 'maskable').map((i) => i.sizes)).toContain('512x512');
    expect(THYRON_PWA.icons.map((i) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
    expect(pngSize(join(ICONS, THYRON_PWA.appleTouchIcon.replace(/^icons\//, '')))).toBe('180x180');
  });

  it('the icons are the brand files: the app icon and the favicon of docs/brand/logo', () => {
    const LOGO = join(__dirname, '..', '..', '..', 'docs', 'brand', 'logo');
    expect(readFileSync(join(ICONS, 'icon.svg'), 'utf8')).toBe(readFileSync(join(LOGO, 'app-icon.svg'), 'utf8'));
    expect(THYRON_PWA.favicon).toBe('icons/favicon.svg');
    expect(readFileSync(join(ICONS, 'favicon.svg'), 'utf8')).toBe(readFileSync(join(LOGO, 'favicon.svg'), 'utf8'));
  });
});
