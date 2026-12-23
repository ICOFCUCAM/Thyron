// THYRON's installable-app settings (web app manifest), shared by the customer
// applications' builds (apps/*/vite.config.ts, through @thyron/web-core's
// thyronPwa plugin). PROVISIONAL like the theme: the colours are the
// provisional theme's (test/pwa.test.ts holds them to src/themes/provisional.css)
// and the icons are placeholders (make-icons.py) until the owner decides the brand.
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
  themeColor: Object.freeze({ light: '#f4f5f7', dark: '#1b1e24' }),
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
});
