#!/usr/bin/env node
// Writes THYRON's application icons (packages/ui/brand/icons/) from the brand
// files in docs/brand/logo (D-41): the SVG files are copied as they are, and
// the PNG files are drawn from them by a real browser (Chromium through the
// end-to-end suite's Playwright), so they match the SVG exactly.
//
//   icon.svg                the app icon (app-icon.svg), for the manifest
//   favicon.svg             the browser-tab icon (favicon.svg), legible at 16 px
//   icon-192.png, icon-512.png   "any": the rounded ink tile of favicon.svg, transparent corners
//   icon-maskable-512.png   "maskable": app-icon.svg, full bleed; the mark sits inside the 80 % safe zone
//   apple-touch-icon.png    180 px, app-icon.svg (the platform rounds the corners)
//
// Run: (cd tests/e2e && npm ci) once, then node packages/ui/brand/make-icons.mjs
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const LOGO = here('../../../docs/brand/logo/');
const OUT = here('./icons/');
const require = createRequire(here('../../../tests/e2e/package.json'));
const { chromium } = require('playwright');

mkdirSync(OUT, { recursive: true });
copyFileSync(`${LOGO}app-icon.svg`, `${OUT}icon.svg`);
copyFileSync(`${LOGO}favicon.svg`, `${OUT}favicon.svg`);

const browser = await chromium.launch();
async function png(source, name, size) {
  const svg = readFileSync(`${LOGO}${source}`, 'utf8').replace(/ width="\d+" height="\d+"/, ` width="${size}" height="${size}"`);
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">${svg}</body></html>`);
  await page.locator('svg').screenshot({ path: `${OUT}${name}`, omitBackground: true });
  await page.close();
}
await png('favicon.svg', 'icon-192.png', 192);
await png('favicon.svg', 'icon-512.png', 512);
await png('app-icon.svg', 'icon-maskable-512.png', 512);
await png('app-icon.svg', 'apple-touch-icon.png', 180);
await browser.close();
console.log('wrote packages/ui/brand/icons/: icon.svg, favicon.svg, icon-192.png, icon-512.png, icon-maskable-512.png, apple-touch-icon.png');
