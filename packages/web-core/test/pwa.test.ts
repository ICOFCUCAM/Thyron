import { describe, expect, it, vi } from 'vitest';
import { serviceWorkerSource, thyronPwa, webManifest, type PwaBrand } from '../pwa/vite-plugin.mjs';
import { registerShellWorker } from '../src/index.js';

// Mobile access (M15): the web app manifest, the shell service worker and its registration.
const BRAND: PwaBrand = {
  name: 'THYRON', shortName: 'THYRON', themeColor: { light: '#eeeeee', dark: '#111111' }, backgroundColor: '#ffffff',
  iconsDir: new URL('../../ui/brand/icons/', import.meta.url).pathname,
  icons: [{ src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' }, { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }],
  appleTouchIcon: 'icons/apple-touch-icon.png',
};
const ORIGIN = 'https://app.example';
const BUILD = ['index.html', 'assets/index-3f2a9c.js', 'assets/index-77aa01.css', 'assets/index-3f2a9c.js.map', 'manifest.webmanifest'];

interface FakeRequest { method: string; url: string; mode: string; headers: Headers }
const req = (path: string, init: Partial<Omit<FakeRequest, 'headers'>> & { headers?: Record<string, string> } = {}): FakeRequest =>
  ({ method: init.method ?? 'GET', url: path.startsWith('http') ? path : ORIGIN + path, mode: init.mode ?? 'cors', headers: new Headers(init.headers ?? {}) });

/** Runs the built worker in a fake service-worker global with in-memory caches and a scripted network. */
function loadWorker(fileNames = BUILD, network: (r: FakeRequest) => Promise<unknown> = async (r) => ({ from: 'network', url: r.url })) {
  const listeners: Record<string, (e: unknown) => void> = {};
  const stores = new Map<string, Map<string, unknown>>();
  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name)!;
    return {
      addAll: async (urls: string[]) => { for (const u of urls) m.set(u, { from: 'cache', url: u }); },
      put: async (u: string, r: unknown) => { m.set(u, r); },
      match: async (r: FakeRequest | string) => m.get(typeof r === 'string' ? r : new URL(r.url).pathname),
    };
  };
  const caches = { open, keys: async () => [...stores.keys()], delete: async (k: string) => stores.delete(k) };
  const self = {
    location: { origin: ORIGIN }, addEventListener: (t: string, f: (e: unknown) => void) => { listeners[t] = f; },
    skipWaiting: vi.fn(async () => undefined), clients: { claim: vi.fn(async () => undefined) },
  } as Record<string, unknown>;
  const fetch = vi.fn(network);
  // A minimal Response: the push-text entry is stored and read back as JSON.
  const FakeResponse = Object.assign(function FakeResponse(this: { body: string }, body: string) { this.body = body; }, { error: () => ({ from: 'error' }) });
  (FakeResponse.prototype as { json(): unknown }).json = function json(this: { body: string }) { return Promise.resolve(JSON.parse(this.body)); };
  new Function('self', 'caches', 'fetch', 'Response', serviceWorkerSource(fileNames))(self, caches, fetch, FakeResponse);
  const route = self.THYRON_SHELL_ROUTE as (r: FakeRequest) => string | null;
  const dispatch = async (type: string, request?: FakeRequest) => {
    let waited: Promise<unknown> | undefined, responded: Promise<unknown> | undefined;
    listeners[type]!({ request, waitUntil: (p: Promise<unknown>) => { waited = p; }, respondWith: (p: Promise<unknown>) => { responded = p; } });
    await waited;
    return responded;
  };
  return { route, dispatch, stores, fetch, self, listeners };
}

describe('the web app manifest', () => {
  it('names THYRON, opens standalone at the root, fixes no orientation, language or direction, and lists maskable icons', () => {
    const m = webManifest(BRAND);
    expect(m).toMatchObject({ id: '/', name: 'THYRON', short_name: 'THYRON', start_url: '/', scope: '/', display: 'standalone', theme_color: '#eeeeee', background_color: '#ffffff' });
    expect(m).not.toHaveProperty('orientation');
    expect(m).not.toHaveProperty('lang');
    expect(m).not.toHaveProperty('dir');
    expect(m.icons.map((i) => i.src)).toEqual(['/icons/icon-192.png', '/icons/icon-maskable-512.png']);
    expect(m.icons.some((i) => i.purpose === 'maskable')).toBe(true);
  });

  it('the plugin links the manifest, icons and theme colours from index.html, and emits manifest, icons and worker', () => {
    const plugin = thyronPwa(BRAND) as unknown as {
      transformIndexHtml: () => { tag: string; attrs: Record<string, string> }[];
      generateBundle: (this: { emitFile: (f: { fileName: string; source: unknown }) => void }, o: unknown, b: Record<string, unknown>) => void;
    };
    const tags = plugin.transformIndexHtml();
    expect(tags.map((t) => t.attrs.rel ?? t.attrs.name)).toEqual(['manifest', 'icon', 'apple-touch-icon', 'theme-color', 'theme-color']);
    const emitted: Record<string, unknown> = {};
    plugin.generateBundle.call({ emitFile: (f) => { emitted[f.fileName] = f.source; } }, {}, Object.fromEntries(BUILD.map((f) => [f, {}])));
    expect(Object.keys(emitted)).toEqual(expect.arrayContaining(['manifest.webmanifest', 'sw.js', 'icons/icon-192.png', 'icons/icon.svg']));
    expect(JSON.parse(String(emitted['manifest.webmanifest'])).name).toBe('THYRON');
    expect(Object.keys(emitted).some((f) => f.includes('config'))).toBe(false);
  });
});

describe('the shell service worker', () => {
  it('lists only the build’s hashed files (no source maps), with a version that changes with them', () => {
    const src = serviceWorkerSource(BUILD);
    const shell = JSON.parse(src.slice('self.THYRON_SHELL = '.length, src.indexOf(';\n')));
    expect(shell.assets).toEqual(['/assets/index-3f2a9c.js', '/assets/index-77aa01.css']);
    expect(serviceWorkerSource(BUILD)).toBe(src);
    expect(serviceWorkerSource(['assets/index-000000.js'])).not.toContain(shell.version);
  });

  it('does not precache font files: a page fetches the faces of its own scripts (unicode-range)', () => {
    const src = serviceWorkerSource([...BUILD, 'assets/ibm-plex-sans-latin-400-normal-a1b2c3.woff2']);
    const shell = JSON.parse(src.slice('self.THYRON_SHELL = '.length, src.indexOf(';\n')));
    expect(shell.assets).toEqual(['/assets/index-3f2a9c.js', '/assets/index-77aa01.css']);
  });

  it('handles only the static shell: never config, the API, the sign-in callback, queries, writes or credentials', () => {
    const { route } = loadWorker();
    expect(route(req('/assets/index-3f2a9c.js'))).toBe('asset');
    expect(route(req('/', { mode: 'navigate' }))).toBe('shell');
    expect(route(req('/content/a1', { mode: 'navigate' }))).toBe('shell');
    for (const r of [
      req('/config.json'), req('/config.json', { mode: 'navigate' }),
      req('/auth/callback?code=c&state=s', { mode: 'navigate' }), req('/auth/callback', { mode: 'navigate' }),
      req('/?code=c&state=s', { mode: 'navigate' }), req('/content?q=x', { mode: 'navigate' }),
      req('https://api.example/api/v1/identity/me'), req('https://id.example/token', { method: 'POST' }),
      req('/assets/index-3f2a9c.js', { method: 'POST' }), req('/assets/index-3f2a9c.js', { headers: { Authorization: 'Bearer x' } }),
      req('/assets/other-000000.js'), req('/sw.js'), req('/manifest.webmanifest'), req('/healthz'), req('/icons/icon-192.png'),
    ]) expect(route(r), `${r.method} ${r.url} ${r.mode}`).toBeNull();
  });

  it('installs the shell into a versioned cache and removes older versions on activation', async () => {
    const w = loadWorker();
    w.stores.set('thyron-shell-old', new Map());
    w.stores.set('someone-else', new Map());
    await w.dispatch('install');
    await w.dispatch('activate');
    const names = [...w.stores.keys()];
    expect(names.filter((n) => n.startsWith('thyron-shell-'))).toHaveLength(1);
    expect(names).toContain('someone-else');
    expect([...w.stores.get(names.find((n) => n.startsWith('thyron-shell-'))!)!.keys()]).toEqual(['/index.html', '/assets/index-3f2a9c.js', '/assets/index-77aa01.css']);
    expect(w.self.skipWaiting).toHaveBeenCalled();
    expect((w.self.clients as { claim: () => unknown }).claim).toHaveBeenCalled();
  });

  it('serves hashed files from the cache, navigations from the network, and the stored shell only when offline', async () => {
    let online = true;
    const w = loadWorker(BUILD, async (r) => { if (!online) throw new TypeError('offline'); return { from: 'network', url: r.url }; });
    await w.dispatch('install');
    expect(await w.dispatch('fetch', req('/assets/index-3f2a9c.js'))).toMatchObject({ from: 'cache' });
    expect(await w.dispatch('fetch', req('/content', { mode: 'navigate' }))).toMatchObject({ from: 'network' });
    online = false;
    expect(await w.dispatch('fetch', req('/content', { mode: 'navigate' }))).toMatchObject({ from: 'cache', url: '/index.html' });
    expect(await w.dispatch('fetch', req('/config.json'))).toBeUndefined(); // not answered: the browser fetches it (and fails offline)
    expect(w.fetch.mock.calls.map(([r]) => (r as FakeRequest).url)).not.toContain(`${ORIGIN}/config.json`);
  });
});

describe('registerShellWorker', () => {
  it('registers /sw.js for the whole origin, bypassing the HTTP cache for updates', async () => {
    const register = vi.fn(async () => ({}) as ServiceWorkerRegistration);
    expect(await registerShellWorker({ container: { register } })).toBe(true);
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/', type: 'classic', updateViaCache: 'none' });
  });

  it('never fails the application: no support, or a refused registration', async () => {
    expect(await registerShellWorker({ container: null })).toBe(false);
    expect(await registerShellWorker({ container: { register: async () => { throw new Error('insecure'); } } })).toBe(false);
    expect(await registerShellWorker()).toBe(false); // node: no navigator.serviceWorker
  });
});

// Web Push (M21): the worker shows only "something needs your attention", in the page's words, and opens the notice.
describe('the shell service worker and Web Push', () => {
  function withPush() {
    const w = loadWorker();
    const shown: { title: string; options: Record<string, unknown> }[] = [];
    const opened: string[] = [];
    w.self.registration = { showNotification: async (title: string, options: Record<string, unknown>) => { shown.push({ title, options }); } };
    w.self.clients = { matchAll: async () => [], openWindow: async (u: string) => { opened.push(u); } };
    const fire = async (type: string, event: Record<string, unknown>) => {
      let waited: Promise<unknown> | undefined;
      const e = { ...event, waitUntil: (p: Promise<unknown>) => { waited = p; } };
      w.listeners[type]!(e);
      await waited;
    };
    return { ...w, shown, opened, fire };
  }

  it('shows the product name and the page\'s words, with the notice id only; nothing from the payload but the id', async () => {
    const w = withPush();
    await w.fire('push', { data: { json: () => ({ type: 'thyron.attention', id: '00000000-0000-4000-8000-000000000001', title: 'leaked?' }) } });
    expect(w.shown).toEqual([{ title: 'THYRON', options: { body: '', tag: 'thyron-00000000-0000-4000-8000-000000000001', data: { id: '00000000-0000-4000-8000-000000000001' }, requireInteraction: true } }]);
    await w.fire('message', { data: { type: 'thyron.push-text', title: 'Something needs your attention', body: 'Open THYRON to see it.' } });
    await w.fire('push', { data: { json: () => ({ type: 'thyron.attention', id: '00000000-0000-4000-8000-000000000002' }) } });
    expect(w.shown[1]).toMatchObject({ title: 'Something needs your attention', options: { body: 'Open THYRON to see it.' } });
    expect(JSON.stringify(w.shown)).not.toContain('leaked');
  });

  it('ignores anything that is not an attention push with an id', async () => {
    const w = withPush();
    await w.fire('push', { data: { json: () => ({ type: 'other', id: 'x' }) } });
    await w.fire('push', { data: { json: () => { throw new Error('not json'); } } });
    await w.fire('push', { data: null });
    expect(w.shown).toEqual([]);
  });

  it('opening the notification opens the application at the notice', async () => {
    const w = withPush();
    await w.fire('notificationclick', { notification: { close: () => undefined, data: { id: '00000000-0000-4000-8000-000000000003' } } });
    expect(w.opened).toEqual(['/?notice=00000000-0000-4000-8000-000000000003']);
  });
});

describe('subscribing this device', () => {
  it('subscribes with the deployment\'s key and returns the endpoint and keys in base64url; gives the worker its words', async () => {
    const { subscribePush, givePushText, pushSupported } = await import('../src/index.js');
    const key = new Uint8Array(65).fill(4);
    let asked: unknown;
    const sub = { endpoint: 'https://push.example/abc', getKey: (n: string) => new Uint8Array(n === 'auth' ? 16 : 65).fill(n === 'auth' ? 251 : 7).buffer };
    const posted: unknown[] = [];
    const reg = { pushManager: { getSubscription: async () => null, subscribe: async (o: unknown) => { asked = o; return sub; } }, active: { postMessage: (m: unknown) => posted.push(m) } };
    const r = await subscribePush(reg as never, Buffer.from(key).toString('base64url'));
    expect((asked as { userVisibleOnly: boolean; applicationServerKey: Uint8Array }).userVisibleOnly).toBe(true);
    expect([...(asked as { applicationServerKey: Uint8Array }).applicationServerKey]).toEqual([...key]);
    expect(r).toEqual({ endpoint: 'https://push.example/abc', keys: { p256dh: Buffer.alloc(65, 7).toString('base64url'), auth: Buffer.alloc(16, 251).toString('base64url') } });
    givePushText(reg as never, { title: 'T', body: 'B' });
    expect(posted).toEqual([{ type: 'thyron.push-text', title: 'T', body: 'B' }]);
    expect(pushSupported({})).toBe(false);
  });
});
