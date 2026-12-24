#!/usr/bin/env node
// Renders public/thyron-card.png (1200x630) from scripts/social-card.html with headless Chromium
// (the end-to-end suite's Playwright: cd tests/e2e && npm ci). The fonts come from @fontsource.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'package.json'));
const { chromium } = createRequire(join(root, '../../tests/e2e/package.json'))('playwright');
// Inlined as data: addresses (a page made with setContent may not load file: addresses).
const font = (w) => `data:font/woff2;base64,${readFileSync(join(dirname(require.resolve('@fontsource/ibm-plex-sans/package.json')), 'files', `ibm-plex-sans-latin-${w}-normal.woff2`)).toString('base64')}`;
const html = readFileSync(join(root, 'scripts', 'social-card.html'), 'utf8').replace('__PLEX_600__', font(600)).replace('__PLEX_400__', font(400));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.setContent(html, { waitUntil: 'load' });
await page.evaluate(async () => { await document.fonts.ready; if (![...document.fonts].every((f) => f.status === 'loaded')) throw new Error('a font did not load'); });
await page.screenshot({ path: join(root, 'public', 'thyron-card.png') });
await browser.close();
console.log('wrote public/thyron-card.png');
