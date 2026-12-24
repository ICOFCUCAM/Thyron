import { describe, expect, it, vi } from 'vitest';
import { createLiveFeed, liveBackoff, LIVE_MAX_BACKOFF_MS, readEvents, type LiveChange, type LiveState } from '../src/lib/live.js';

// The live feed of M21: one server-sent event stream per tab, read with
// fetch (it needs the bearer header), resumed from the last event.
const enc = new TextEncoder();
function body(chunks: string[], keepOpen = false) {
  return new ReadableStream<Uint8Array>({
    start(c) { for (const x of chunks) c.enqueue(enc.encode(x)); if (!keepOpen) c.close(); },
  });
}
const sse = (chunks: string[], keepOpen = false) => new Response(body(chunks, keepOpen), { status: 200, headers: { 'content-type': 'text/event-stream' } });
const ev = (seq: number, kind = 'alert', id = `id-${seq}`) => `id: ${seq}\nevent: change\ndata: ${JSON.stringify({ seq, kind, change: 'created', id })}\n\n`;

describe('liveBackoff', () => {
  it('doubles from a second, with jitter, to at most thirty seconds', () => {
    expect(liveBackoff(1, () => 0)).toBe(500);
    expect(liveBackoff(1, () => 1)).toBe(1000);
    expect(liveBackoff(3, () => 1)).toBe(4000);
    expect(liveBackoff(20, () => 1)).toBe(LIVE_MAX_BACKOFF_MS);
    expect(liveBackoff(20, () => 0)).toBe(LIVE_MAX_BACKOFF_MS / 2);
  });
});

describe('readEvents', () => {
  it('parses events split across chunks, ignores comments and foreign data', async () => {
    const got: LiveChange[] = [];
    const whole = `: heartbeat\n\n${ev(1)}data: not json\n\n${ev(2, 'incident')}`;
    await readEvents(body([whole.slice(0, 17), whole.slice(17, 60), whole.slice(60)]), (e) => got.push(e), new AbortController().signal);
    expect(got.map((e) => [e.seq, e.kind])).toEqual([[1, 'alert'], [2, 'incident']]);
  });
});

describe('createLiveFeed', () => {
  const opts = (fetch: typeof globalThis.fetch, extra: Record<string, unknown> = {}) => ({
    baseUrl: 'https://api.test/api/v1/', authorization: () => 'tok', getWorkspaceId: () => 'ws-1', fetch,
    sleep: async () => undefined, random: () => 0, ...extra,
  });

  it('sends the credential and workspace, delivers each kind to its listeners, and resumes after the last event', async () => {
    const urls: string[] = [];
    const heads: Headers[] = [];
    let n = 0;
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      urls.push(url); heads.push(new Headers(init.headers));
      expect(init.credentials).toBe('omit');
      n++;
      return n === 1 ? sse([ev(4), ev(5, 'case')]) : sse([ev(6)], true);
    }) as unknown as typeof globalThis.fetch;
    const feed = createLiveFeed(opts(fetch));
    const alerts: number[] = [];
    const off = feed.subscribe(['alert'], (c) => alerts.push(c.seq));
    await vi.waitFor(() => expect(alerts).toEqual([4, 6]));
    expect(urls[0]).toBe('https://api.test/api/v1/intelligence/stream');
    expect(urls[1]).toBe('https://api.test/api/v1/intelligence/stream?after=5');
    expect(heads[0]!.get('authorization')).toBe('Bearer tok');
    expect(heads[0]!.get('x-workspace-id')).toBe('ws-1');
    expect(feed.state()).toBe('live');
    off();
    expect(feed.state()).toBe('idle');
  });

  it('renews the sign-in once on 401, and stops when the stream is not offered', async () => {
    const renew = vi.fn(async () => undefined);
    const answers = [new Response(null, { status: 401 }), new Response('{"data":[]}', { status: 200, headers: { 'content-type': 'application/json' } })];
    const fetch = vi.fn(async () => answers.shift()!) as unknown as typeof globalThis.fetch;
    const feed = createLiveFeed(opts(fetch, { onTokenExpired: renew }));
    const states: LiveState[] = [];
    feed.onState((s) => states.push(s));
    feed.subscribe(['alert'], () => undefined);
    await vi.waitFor(() => expect(feed.state()).toBe('unavailable'));
    expect(renew).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('reconnects with backoff after a failure', async () => {
    const waits: number[] = [];
    let n = 0;
    const fetch = vi.fn(async () => { n++; if (n < 3) throw new TypeError('network'); return sse([ev(1)], true); }) as unknown as typeof globalThis.fetch;
    const feed = createLiveFeed(opts(fetch, { sleep: async (ms: number) => { waits.push(ms); }, random: () => 1 }));
    const got: number[] = [];
    feed.subscribe(['alert'], (c) => got.push(c.seq));
    await vi.waitFor(() => expect(got).toEqual([1]));
    expect(waits).toEqual([1000, 2000]);
  });
});
