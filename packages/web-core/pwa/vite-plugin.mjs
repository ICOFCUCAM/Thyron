// Vite plugin for an installable THYRON application (mobile access, M15).
// At build time it writes:
//   /manifest.webmanifest   the web app manifest (name, colours, icons);
//   /icons/*                the icon files;
//   /sw.js                  the shell service worker (service-worker.js) with this
//                           build's version and content-hashed files;
// and adds the manifest, icon and theme-colour links to index.html. During
// development it serves the manifest and icons, and no service worker.
// Nothing deployment-specific is built in: /config.json stays the deployment's.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const WORKER = readFileSync(new URL('./service-worker.js', import.meta.url), 'utf8');

/** The web app manifest for `brand` (see packages/ui/brand/pwa.mjs). */
export function webManifest(brand) {
  return {
    id: '/',
    name: brand.name,
    short_name: brand.shortName,
    start_url: '/',
    scope: '/',
    display: 'standalone',
    // No orientation: the applications work in portrait and landscape (WCAG 1.3.4).
    // No lang or dir: one manifest serves every language; the page sets both from the user's choice.
    background_color: brand.backgroundColor,
    theme_color: brand.themeColor.light,
    icons: brand.icons.map((i) => ({ src: `/${i.src}`, sizes: i.sizes, type: i.type, purpose: i.purpose })),
  };
}

/** The service worker's source for a build whose emitted files are `fileNames`. */
export function serviceWorkerSource(fileNames) {
  // Font files are left out: each script's faces are fetched when a page uses them (unicode-range) and kept by the HTTP cache.
  const assets = fileNames.filter((f) => f.startsWith('assets/') && !f.endsWith('.map') && !/\.woff2?$/.test(f)).map((f) => `/${f}`).sort();
  const version = createHash('sha256').update(assets.join('\n')).update(WORKER).digest('hex').slice(0, 16);
  return `self.THYRON_SHELL = ${JSON.stringify({ version, assets })};\n${WORKER}`;
}

const MIME = { '.png': 'image/png', '.svg': 'image/svg+xml' };

export function thyronPwa(brand) {
  const icons = readdirSync(brand.iconsDir).filter((f) => /\.(png|svg)$/.test(f));
  const manifest = `${JSON.stringify(webManifest(brand), null, 2)}\n`;
  return {
    name: 'thyron-pwa',
    transformIndexHtml() {
      return [
        { tag: 'link', attrs: { rel: 'manifest', href: '/manifest.webmanifest' }, injectTo: 'head' },
        { tag: 'link', attrs: { rel: 'icon', href: `/${brand.favicon ?? 'icons/icon.svg'}`, type: 'image/svg+xml' }, injectTo: 'head' },
        { tag: 'link', attrs: { rel: 'apple-touch-icon', href: `/${brand.appleTouchIcon}` }, injectTo: 'head' },
        { tag: 'meta', attrs: { name: 'theme-color', media: '(prefers-color-scheme: light)', content: brand.themeColor.light }, injectTo: 'head' },
        { tag: 'meta', attrs: { name: 'theme-color', media: '(prefers-color-scheme: dark)', content: brand.themeColor.dark }, injectTo: 'head' },
      ];
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0];
        if (path === '/manifest.webmanifest') {
          res.setHeader('Content-Type', 'application/manifest+json');
          return res.end(manifest);
        }
        const icon = path.startsWith('/icons/') ? path.slice('/icons/'.length) : null;
        if (icon && icons.includes(icon)) {
          res.setHeader('Content-Type', MIME[icon.slice(icon.lastIndexOf('.'))]);
          return res.end(readFileSync(join(brand.iconsDir, icon)));
        }
        return next();
      });
    },
    generateBundle(_options, bundle) {
      this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: manifest });
      for (const f of icons) this.emitFile({ type: 'asset', fileName: `icons/${f}`, source: readFileSync(join(brand.iconsDir, f)) });
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: serviceWorkerSource(Object.keys(bundle)) });
    },
  };
}
