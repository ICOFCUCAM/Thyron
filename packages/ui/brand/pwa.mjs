// THYRON's installable-app settings (web app manifest), shared by the
// applications' builds (apps/*/vite.config.ts, through @thyron/web-core's
// thyronPwa plugin). The colours are the THYRON theme's (test/pwa.test.ts
// holds them to src/themes/thyron.css) and the icons are drawn from the brand
// files, docs/brand/logo (make-icons.mjs; D-41).
//
// The name is the brand only, in no language: a manifest has one name for
// every user, and THYRON serves every language.
import { fileURLToPath } from 'node:url';

const icons = new URL('./icons/', import.meta.url);
// Node gives a file: URL; a test runner may serve modules under another scheme.
const iconsDir = icons.protocol === 'file:' ? fileURLToPath(icons) : decodeURIComponent(icons.pathname);

export const THYRON_PWA = Object.freeze({
  name: 'THYRON',
  shortName: 'THYRON',
  /** The header's colour (--thy-color-surface), light and dark, for the browser and status bar. */
  themeColor: Object.freeze({ light: '#f7f8fa', dark: '#0c1322' }),
  /** The page's colour (--thy-color-bg, light), behind the splash screen. */
  backgroundColor: '#ffffff',
  iconsDir,
  icons: Object.freeze([
    { src: 'icons/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ]),
  appleTouchIcon: 'icons/apple-touch-icon.png',
  /** The browser-tab icon (docs/brand/logo/favicon.svg), legible at 16 px. */
  favicon: 'icons/favicon.svg',
});
