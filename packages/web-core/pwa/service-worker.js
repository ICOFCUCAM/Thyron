/*
 * THYRON shell service worker (mobile access, M15). The build (vite-plugin.mjs)
 * writes it to /sw.js after a line that sets self.THYRON_SHELL to this build's
 * version and its content-hashed files.
 *
 * It keeps ONLY the static application shell: index.html and the build's own
 * content-hashed files. They are the same for every deployment, customer and
 * user. It never stores or answers anything else:
 *   - never the runtime configuration (/config.json), which belongs to the deployment;
 *   - never an API or identity provider response (other origins are not touched);
 *   - never the sign-in callback, nor any address with a query (codes and state);
 *   - never a request that is not a GET, or that carries credentials.
 * Tokens stay in the page's memory: this worker never sees one.
 *
 * Navigations go to the network first; the stored index.html is used only
 * when the network cannot be reached, so the application can say it is
 * offline in the user's language instead of the browser's error page.
 */
/* global self, caches, fetch, URL */
const SHELL = self.THYRON_SHELL;
const PREFIX = 'thyron-shell-';
const CACHE = PREFIX + SHELL.version;
const INDEX = '/index.html';
const ASSETS = new Set(SHELL.assets);
const NEVER = new Set(['/config.json', '/sw.js', '/healthz', '/manifest.webmanifest']);

/** What this worker does with a request: 'asset' (cache first), 'shell' (network first) or null (the browser's own handling). */
function route(request) {
  if (request.method !== 'GET') return null;
  if (request.headers.has('authorization')) return null;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return null;
  if (NEVER.has(url.pathname)) return null;
  if (url.search !== '') return null;
  if (request.mode === 'navigate') return url.pathname.startsWith('/auth/') ? null : 'shell';
  return ASSETS.has(url.pathname) ? 'asset' : null;
}
self.THYRON_SHELL_ROUTE = route; // for the unit tests

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll([INDEX, ...ASSETS])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const kind = route(event.request);
  if (kind === 'asset') {
    event.respondWith(caches.open(CACHE).then((c) => c.match(event.request).then((hit) => hit || fetch(event.request))));
  } else if (kind === 'shell') {
    event.respondWith(fetch(event.request).catch(() => caches.open(CACHE).then((c) => c.match(INDEX)).then((hit) => hit || Response.error())));
  }
});
