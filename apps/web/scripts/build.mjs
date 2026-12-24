#!/usr/bin/env node
/**
 * Writes the static site to dist/: content-hashed assets (style sheet, fonts,
 * social card), one HTML file per page and language, robots.txt, sitemap.xml
 * when a site URL is set, security.txt when a security contact is set, and a
 * gzip copy of every compressible file (served by nginx gzip_static).
 *
 * Run after `vite build --ssr src/render.tsx --outDir .ssr` (npm run build does both).
 * Settings: see src/config.ts.
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const dist = join(root, 'dist');
const require = createRequire(join(root, 'package.json'));

const ssr = join(root, '.ssr', 'render.js');
if (!existsSync(ssr)) {
  console.error('build: .ssr/render.js is missing; run `npm run build` (it bundles src/render.tsx first)');
  process.exit(1);
}
const site = await import(pathToFileURL(ssr).href);

let settings;
try {
  settings = site.readSettings(process.env);
} catch (e) {
  console.error(`build: ${e.message}`);
  process.exit(1);
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'assets'), { recursive: true });

const hash = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 12);
function emitAsset(name, ext, buf) {
  const file = `${name}.${hash(buf)}.${ext}`;
  writeFileSync(join(dist, 'assets', file), buf);
  return `/assets/${file}`;
}
const fontFile = (pkg, file) => readFileSync(join(dirname(require.resolve(`${pkg}/package.json`)), 'files', file));

// IBM Plex (BRAND.md §4): Latin and Latin Extended of Plex Sans in four weights, the Arabic of Plex Sans Arabic in two.
const fonts = {};
for (const w of [400, 500, 600, 700]) {
  fonts[`PLEX_SANS_LATIN_${w}`] = emitAsset(`plex-sans-latin-${w}`, 'woff2', fontFile('@fontsource/ibm-plex-sans', `ibm-plex-sans-latin-${w}-normal.woff2`));
  fonts[`PLEX_SANS_LATIN_EXT_${w}`] = emitAsset(`plex-sans-latin-ext-${w}`, 'woff2', fontFile('@fontsource/ibm-plex-sans', `ibm-plex-sans-latin-ext-${w}-normal.woff2`));
}
for (const w of [400, 600]) {
  fonts[`PLEX_ARABIC_${w}`] = emitAsset(`plex-sans-arabic-${w}`, 'woff2', fontFile('@fontsource/ibm-plex-sans-arabic', `ibm-plex-sans-arabic-arabic-${w}-normal.woff2`));
}
// The fonts' licences travel with them.
mkdirSync(join(dist, 'assets', 'licenses'), { recursive: true });
for (const [pkg, name] of [['@fontsource/ibm-plex-sans', 'IBMPlexSans-OFL.txt'], ['@fontsource/ibm-plex-sans-arabic', 'IBMPlexSansArabic-OFL.txt']]) {
  cpSync(join(dirname(require.resolve(`${pkg}/package.json`)), 'LICENSE'), join(dist, 'assets', 'licenses', name));
}

// One style sheet: the brand palette, the base styles (with the fonts), then the page system.
let css = ['brand.css', 'site.css', 'pages.css'].map((f) => readFileSync(join(root, 'src', 'styles', f), 'utf8')).join('\n');
for (const [key, url] of Object.entries(fonts)) css = css.replaceAll(`__FONT_${key}__`, url);
if (/__FONT_\w+__/.test(css)) throw new Error('build: an unknown font placeholder is left in the style sheets');
// Light minification: comments and surplus whitespace.
css = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*\n\s*/g, '\n').replace(/\n+/g, '\n').trim() + '\n';

const assets = {
  css: emitAsset('site', 'css', Buffer.from(css)),
  favicon: '/favicon.svg',
  ogImage: emitAsset('thyron-card', 'png', readFileSync(join(root, 'public', 'thyron-card.png'))),
  fonts: { latin: fonts.PLEX_SANS_LATIN_400, arabic: fonts.PLEX_ARABIC_400 },
};
cpSync(join(root, 'public', 'favicon.svg'), join(dist, 'favicon.svg'));

for (const { file, body } of site.renderSite(settings, assets)) {
  const out = join(dist, file);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, body);
}

// Pre-compressed copies for nginx gzip_static (the image has no brotli module, so no .br files).
const COMPRESSIBLE = /\.(html|css|svg|txt|xml)$/;
let count = 0;
let bytes = 0;
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { walk(p); continue; }
    count += 1;
    bytes += statSync(p).size;
    if (COMPRESSIBLE.test(name) && statSync(p).size >= 1024) writeFileSync(`${p}.gz`, gzipSync(readFileSync(p), { level: 9 }));
  }
})(dist);

const mode = settings.indexing ? 'indexable' : 'not indexable (noindex)';
console.log(`build: ${count} files, ${(bytes / 1024).toFixed(0)} KiB in ${relative(process.cwd(), dist) || '.'}; ${mode}; `
  + `site URL ${settings.siteUrl ?? 'unset (no canonical addresses, no sitemap)'}; `
  + `enquiry address ${settings.enquiryEmail ? 'set' : 'unset'}; security contact ${settings.securityContact ? 'set' : 'unset'}`);
