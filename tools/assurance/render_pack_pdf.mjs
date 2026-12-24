#!/usr/bin/env node
// Prints the security and privacy pack's HTML to PDF on the M20 brand (M22 B).
//
//   node tools/assurance/render_pack_pdf.mjs [PACK_DIR]
//
// PACK_DIR defaults to docs/security-pack. Run security_pack.py build first.
// Uses Playwright's Chromium (the end-to-end tests' dependency) and the
// IBM Plex fonts from the @fontsource packages the apps already bundle: no
// font service and no network. The PDF is printed from the HTML that
// security_pack.py check proves current; the PDF itself carries its print
// date, so it is not compared byte for byte.
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const pack = resolve(process.argv[2] ?? join(repo, 'docs/security-pack'));
const html = join(pack, 'security-and-privacy-pack.html');
if (!existsSync(html)) { console.error(`no ${html}: run python3 -I tools/assurance/security_pack.py build first`); process.exit(1); }

function load(name) { try { return require(name); } catch { return null; } }
const pw = load('playwright') ?? load('@playwright/test');
if (!pw) { console.error('Playwright is not installed (npm install, then npx playwright install chromium)'); process.exit(1); }

// Fonts from the repository's own packages, as file URLs.
const faces = [];
for (const [family, pkg, weights] of [['IBM Plex Sans', 'ibm-plex-sans', [400, 600, 700]], ['IBM Plex Mono', 'ibm-plex-mono', [400]]]) {
  for (const w of weights) {
    const f = join(repo, 'node_modules/@fontsource', pkg, 'files', `${pkg}-latin-${w}-normal.woff2`);
    if (existsSync(f)) faces.push(`@font-face{font-family:'${family}';font-weight:${w};src:url('${pathToFileURL(f).href}') format('woff2');}`);
  }
}

const browser = await pw.chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(html).href, { waitUntil: 'load' });
  if (faces.length) await page.addStyleTag({ content: faces.join('\n') });
  await page.evaluate(() => document.fonts.ready);
  const edition = (readFileSync(html, 'utf8').match(/Edition <code>([0-9a-f]+)<\/code>/) ?? [])[1] ?? '';
  const out = join(pack, 'security-and-privacy-pack.pdf');
  await page.pdf({
    path: out, format: 'A4', printBackground: true, displayHeaderFooter: true, preferCSSPageSize: true,
    headerTemplate: '<span></span>',
    footerTemplate: `<div style="font-size:8px;width:100%;padding:0 16mm;color:#535D70;display:flex;justify-content:space-between;font-family:sans-serif">`
      + `<span>THYRON security and privacy pack · edition ${edition} · not a certification</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
  });
  console.log(`security pack PDF: ${out}`);
} finally {
  await browser.close();
}
