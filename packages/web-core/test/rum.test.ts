import { afterEach, describe, expect, it, vi } from 'vitest';
import { beaconUrl, parseRuntimeConfig, reportRouteTiming, ROUTE_BEACONS_MAX, startPageSpeed, trackingRefused } from '../src/index.js';

// THYRON's own page-speed beacon (M22 workstream C): off by default, no cookie, nothing personal, DNT and GPC respected.
const BASE = { issuer: 'https://id.example', clientId: 'c', apiBaseUrl: 'https://api.example/api/v1' };

type Listener = () => void;
function fakeWindow(nav: Record<string, unknown> = {}) {
  const doc: { visibilityState: string; listeners: Record<string, Listener> } & Record<string, unknown> = {
    visibilityState: 'visible', listeners: {},
  };
  doc.addEventListener = (t: string, l: Listener) => { doc.listeners[t] = l; };
  doc.removeEventListener = (t: string) => { delete doc.listeners[t]; };
  const observers: Array<{ type: string; cb: (l: { getEntries: () => unknown[] }) => void }> = [];
  class PO {
    constructor(private readonly cb: (l: { getEntries: () => unknown[] }) => void) {}
    observe(o: { type: string }) { observers.push({ type: o.type, cb: this.cb }); }
    disconnect() { /* nothing */ }
  }
  const listeners: Record<string, Listener> = {};
  const fetch = vi.fn(async () => ({ ok: true }));
  const win = {
    navigator: { doNotTrack: null, ...nav }, document: doc, PerformanceObserver: PO, fetch,
    addEventListener: (t: string, l: Listener) => { listeners[t] = l; }, removeEventListener: (t: string) => { delete listeners[t]; },
    performance: {
      getEntriesByType: (t: string) => t === 'navigation' ? [{ responseStart: 120.4, loadEventEnd: 930.6 }]
        : t === 'paint' ? [{ name: 'first-contentful-paint', startTime: 410.2 }] : [],
    },
  };
  const emit = (type: string, entries: unknown[]) => observers.filter((o) => o.type === type).forEach((o) => o.cb({ getEntries: () => entries }));
  return { win: win as unknown as Window & typeof globalThis, doc, listeners, emit, fetch };
}

let stop: (() => void) | null = null;
afterEach(() => { stop?.(); stop = null; });

describe('page-speed beacon', () => {
  it('is off unless the runtime configuration says rum: true', () => {
    expect(parseRuntimeConfig(BASE).rum).toBeUndefined();
    expect(parseRuntimeConfig({ ...BASE, rum: true }).rum).toBe(true);
    expect(() => parseRuntimeConfig({ ...BASE, rum: 'yes' })).toThrow(/rum must be true or false/);
    const f = fakeWindow();
    const send = vi.fn();
    stop = startPageSpeed({ app: 'client-portal', apiBaseUrl: BASE.apiBaseUrl, enabled: false, win: f.win, send });
    f.listeners.pagehide?.();
    reportRouteTiming(100);
    expect(send).not.toHaveBeenCalled();
  });

  it('never measures a browser with Do Not Track or Global Privacy Control', () => {
    expect(trackingRefused({ doNotTrack: '1' } as unknown as Navigator)).toBe(true);
    expect(trackingRefused({ globalPrivacyControl: true } as unknown as Navigator)).toBe(true);
    expect(trackingRefused({ doNotTrack: '0' } as unknown as Navigator)).toBe(false);
    for (const nav of [{ doNotTrack: '1' }, { globalPrivacyControl: true }]) {
      const f = fakeWindow(nav);
      const send = vi.fn();
      stop = startPageSpeed({ app: 'client-portal', apiBaseUrl: BASE.apiBaseUrl, enabled: true, win: f.win, send });
      f.listeners.pagehide?.();
      reportRouteTiming(100);
      expect(send).not.toHaveBeenCalled();
      stop();
    }
  });

  it('sends one beacon of fixed timings when the page is hidden, to the API host, with no cookie', async () => {
    const f = fakeWindow();
    stop = startPageSpeed({ app: 'agency-portal', apiBaseUrl: 'https://api.example/api/v1/', enabled: true, win: f.win });
    f.emit('largest-contentful-paint', [{ startTime: 650.7 }]);
    f.emit('layout-shift', [{ value: 0.05, hadRecentInput: false }, { value: 0.5, hadRecentInput: true }]);
    f.emit('event', [{ interactionId: 3, duration: 88 }, { interactionId: 0, duration: 900 }]);
    f.doc.visibilityState = 'hidden';
    f.doc.listeners.visibilitychange!();
    f.listeners.pagehide!();
    expect(f.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = f.fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.example/api/rum/beacon');
    expect(init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'omit', mode: 'no-cors' });
    expect(JSON.parse(init.body as string)).toEqual({ v: 1, app: 'agency-portal', nav: 'load', ttfb: 120, fcp: 410, lcp: 651, load: 931, inp: 88, cls: 0.05 });
  });

  it('reports screen changes, at most a fixed number per page', () => {
    const f = fakeWindow();
    const send = vi.fn();
    stop = startPageSpeed({ app: 'global-admin', apiBaseUrl: BASE.apiBaseUrl, enabled: true, win: f.win, send });
    reportRouteTiming(-1);
    reportRouteTiming(Number.NaN);
    for (let i = 0; i < ROUTE_BEACONS_MAX + 5; i++) reportRouteTiming(250 + i);
    expect(send).toHaveBeenCalledTimes(ROUTE_BEACONS_MAX);
    expect(JSON.parse(send.mock.calls[0]![1] as string)).toEqual({ v: 1, app: 'global-admin', nav: 'route', route: 250 });
    reportRouteTiming(999999);
    stop();
    reportRouteTiming(10);
    expect(send).toHaveBeenCalledTimes(ROUTE_BEACONS_MAX);
  });

  it('derives the beacon address from the API base URL only', () => {
    expect(beaconUrl('https://api.example/api/v1')).toBe('https://api.example/api/rum/beacon');
    expect(beaconUrl('http://localhost:3000/api/v1?x=1#y')).toBe('http://localhost:3000/api/rum/beacon');
  });
});
