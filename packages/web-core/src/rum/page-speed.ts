/**
 * THYRON's own page-speed beacon (M22 workstream C; specification 20 §15.2).
 *
 * No third-party script, no cookie, no storage, no identifier. One small
 * JSON beacon per page load (time to first byte, first and largest
 * contentful paint, load, interaction to next paint, layout shift) and one
 * per screen change inside the application (the time to load its code) is
 * sent to the API's /api/rum/beacon with `credentials: 'omit'`, so no
 * cookie or token goes with it; the page, the query, the user and the
 * device are never part of it. The API only adds it to histograms by
 * application and country (the country from the edge's header, never the
 * address).
 *
 * Off unless the national environment switched it on (`rum: true` in the
 * runtime configuration), and never when the browser asks not to be
 * tracked (Do Not Track or Global Privacy Control).
 */
export type RumApp = 'client-portal' | 'agency-portal' | 'global-admin' | 'partner-portal';

export interface PageSpeedBeacon {
  v: 1;
  app: RumApp;
  nav: 'load' | 'route';
  ttfb?: number; fcp?: number; lcp?: number; load?: number; inp?: number; route?: number;
  cls?: number;
}

export interface PageSpeedOptions {
  app: RumApp;
  /** The runtime configuration's `apiBaseUrl` (ending in /api/v1); the beacon goes to /api/rum/beacon of the same host. */
  apiBaseUrl: string;
  /** The runtime configuration's `rum` switch. */
  enabled: boolean;
  /** For tests: the browser globals. */
  win?: Window & typeof globalThis;
  send?: (url: string, body: string) => void;
}

/** At most this many screen-change beacons per page, so a long session sends little. */
export const ROUTE_BEACONS_MAX = 30;
const MAX_MS = 120000;

/** Whether the browser asked not to be measured: Do Not Track or Global Privacy Control. */
export function trackingRefused(nav: Navigator | undefined): boolean {
  if (!nav) return true;
  const n = nav as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string };
  const w = globalThis as { doNotTrack?: string };
  return n.globalPrivacyControl === true || n.doNotTrack === '1' || n.doNotTrack === 'yes' || n.msDoNotTrack === '1' || w.doNotTrack === '1';
}

/** /api/rum/beacon on the API's host, from the API base URL (…/api/v1). */
export function beaconUrl(apiBaseUrl: string): string {
  const u = new URL(apiBaseUrl);
  u.pathname = u.pathname.replace(/\/v1\/?$/, '').replace(/\/$/, '') + '/rum/beacon';
  u.search = '';
  u.hash = '';
  return u.toString();
}

const clamp = (v: number | undefined): number | undefined =>
  v === undefined || !Number.isFinite(v) || v < 0 ? undefined : Math.min(Math.round(v), MAX_MS);

let active: { opts: PageSpeedOptions; url: string; send: (url: string, body: string) => void; routes: number } | null = null;

function defaultSend(win: Window & typeof globalThis) {
  return (url: string, body: string) => {
    // A simple request (text/plain), kept alive while the page unloads, with no cookie or token.
    win.fetch(url, { method: 'POST', body, keepalive: true, credentials: 'omit', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' } })
      .catch(() => undefined);
  };
}

/**
 * Starts the page-load measurement of this page and arms reportRouteTiming.
 * Returns a function that stops it (tests, sign-out does not need it).
 * Does nothing when switched off or refused.
 */
export function startPageSpeed(opts: PageSpeedOptions): () => void {
  const win = opts.win ?? (typeof window === 'undefined' ? undefined : window);
  if (!opts.enabled || !win || trackingRefused(win.navigator) || typeof win.PerformanceObserver === 'undefined') return () => undefined;
  let url: string;
  try { url = beaconUrl(opts.apiBaseUrl); } catch { return () => undefined; }
  const send = opts.send ?? defaultSend(win);
  active = { opts, url, send, routes: 0 };

  let lcp: number | undefined;
  let inp = 0;
  let cls = 0;
  let sent = false;
  const observers: PerformanceObserver[] = [];
  const observe = (type: string, cb: (e: PerformanceEntry) => void, extra: Record<string, unknown> = {}) => {
    try {
      const o = new win.PerformanceObserver((list) => list.getEntries().forEach(cb));
      o.observe({ type, buffered: true, ...extra } as PerformanceObserverInit);
      observers.push(o);
    } catch { /* not supported by this browser: that timing is left out */ }
  };
  observe('largest-contentful-paint', (e) => { lcp = e.startTime; });
  observe('event', (e) => { if ((e as PerformanceEntry & { interactionId?: number }).interactionId) inp = Math.max(inp, e.duration); }, { durationThreshold: 40 });
  observe('layout-shift', (e) => { const s = e as PerformanceEntry & { value: number; hadRecentInput: boolean }; if (!s.hadRecentInput) cls += s.value; });

  const flush = () => {
    if (sent) return;
    sent = true;
    const navEntry = win.performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const fcp = win.performance.getEntriesByType('paint').find((p) => p.name === 'first-contentful-paint');
    const beacon: PageSpeedBeacon = { v: 1, app: opts.app, nav: 'load' };
    const put = (k: 'ttfb' | 'fcp' | 'lcp' | 'load' | 'inp', v: number | undefined) => { const c = clamp(v); if (c !== undefined) beacon[k] = c; };
    put('ttfb', navEntry?.responseStart);
    put('fcp', fcp?.startTime);
    put('lcp', lcp);
    put('load', navEntry && navEntry.loadEventEnd > 0 ? navEntry.loadEventEnd : undefined);
    if (inp > 0) put('inp', inp);
    beacon.cls = Math.min(Math.round(cls * 1000) / 1000, 100);
    send(url, JSON.stringify(beacon));
  };
  const onHidden = () => { if (win.document.visibilityState === 'hidden') flush(); };
  win.document.addEventListener('visibilitychange', onHidden);
  win.addEventListener('pagehide', flush);
  return () => {
    observers.forEach((o) => o.disconnect());
    win.document.removeEventListener('visibilitychange', onHidden);
    win.removeEventListener('pagehide', flush);
    active = null;
  };
}

/** The time a screen took to load its code after a change inside the application (sent only when startPageSpeed is active). */
export function reportRouteTiming(ms: number): void {
  if (!active || active.routes >= ROUTE_BEACONS_MAX) return;
  const route = clamp(ms);
  if (route === undefined) return;
  active.routes += 1;
  active.send(active.url, JSON.stringify({ v: 1, app: active.opts.app, nav: 'route', route } satisfies PageSpeedBeacon));
}
