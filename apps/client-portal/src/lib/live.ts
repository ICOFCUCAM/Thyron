/**
 * The live feed (M21): one server-sent event stream per signed-in tab
 * (GET /intelligence/stream), read with fetch so that the bearer token and
 * the workspace travel as headers, never in the address. Each event names a
 * kind, a change and an id only; screens that listen read again through the
 * ordinary endpoints. The feed reconnects with exponential backoff and
 * jitter, resumes after the last event it received, and stops for good when
 * the member may follow nothing (403) or the server offers no stream.
 */
export type LiveKind = 'alert' | 'observation' | 'incident' | 'case';
export interface LiveChange { seq: number; kind: LiveKind; change: string; id: string }
/** `connecting` before the first answer; `live` while the stream is open; `reconnecting` while waiting to try again; `unavailable` when there is nothing to follow. */
export type LiveState = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'unavailable';

export interface LiveFeedOptions {
  baseUrl: string;
  /** The bearer credential of the signed-in member; only the runtime supplies it. */
  authorization: () => string | null | Promise<string | null>;
  getWorkspaceId: () => string | null;
  onTokenExpired?: () => Promise<void>;
  fetch: typeof fetch;
  /** Waits before a reconnection (tests). */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
}

export interface LiveFeed {
  /** Calls `fn` for each change of these kinds; the stream opens with the first listener and closes with the last. */
  subscribe(kinds: readonly LiveKind[], fn: (c: LiveChange) => void): () => void;
  state(): LiveState;
  onState(fn: (s: LiveState) => void): () => void;
  /** Closes the stream and opens it again (the workspace changed). */
  restart(): void;
}

export const LIVE_MAX_BACKOFF_MS = 30_000;
const LIVE_BASE_BACKOFF_MS = 1_000;

/** The wait before reconnection attempt `n` (1, 2, …): doubling from a second to at most 30, with jitter so that tabs do not reconnect together. */
export function liveBackoff(attempt: number, random: () => number = Math.random): number {
  const exp = Math.min(LIVE_MAX_BACKOFF_MS, LIVE_BASE_BACKOFF_MS * 2 ** Math.max(0, attempt - 1));
  return Math.round(exp / 2 + random() * (exp / 2));
}

/** Reads server-sent events from a byte stream (text/event-stream): `id:` and `data:` lines, comments ignored, events ended by a blank line. */
export async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (e: LiveChange) => void, signal: AbortSignal): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let end: RegExpExecArray | null;
      while ((end = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, end.index);
        buffer = buffer.slice(end.index + end[0].length);
        let data = '';
        for (const line of block.split(/\r?\n/)) if (line.startsWith('data:')) data += line.slice(5).trimStart();
        if (!data) continue;
        try {
          const e = JSON.parse(data) as Partial<LiveChange>;
          if (typeof e.seq === 'number' && typeof e.kind === 'string' && typeof e.change === 'string' && typeof e.id === 'string') onEvent(e as LiveChange);
        } catch { /* not an event of ours */ }
      }
    }
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

const defaultSleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const t = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

export function createLiveFeed(o: LiveFeedOptions): LiveFeed {
  const base = o.baseUrl.replace(/\/+$/, '');
  const sleep = o.sleep ?? defaultSleep;
  const random = o.random ?? Math.random;
  const listeners = new Set<{ kinds: ReadonlySet<string>; fn: (c: LiveChange) => void }>();
  const stateListeners = new Set<(s: LiveState) => void>();
  let state: LiveState = 'idle';
  let ctl: AbortController | null = null;
  let cursor: number | null = null;
  let workspace: string | null = null;

  const setState = (s: LiveState) => { if (s !== state) { state = s; for (const l of [...stateListeners]) l(s); } };
  const dispatch = (c: LiveChange) => { for (const l of [...listeners]) if (l.kinds.has(c.kind)) l.fn(c); };

  async function run(signal: AbortSignal) {
    let attempt = 0;
    let renewed = false;
    while (!signal.aborted) {
      setState(attempt === 0 ? 'connecting' : 'reconnecting');
      try {
        const headers = new Headers({ Accept: 'text/event-stream' });
        const token = await o.authorization();
        if (token) headers.set('Authorization', `Bearer ${token}`);
        const ws = o.getWorkspaceId();
        if (ws) headers.set('X-Workspace-Id', ws);
        if (ws !== workspace) { workspace = ws; cursor = null; }
        const res = await o.fetch(`${base}/intelligence/stream${cursor !== null ? `?after=${cursor}` : ''}`,
          { method: 'GET', headers, signal, credentials: 'omit', cache: 'no-store' });
        if (res.status === 401 && o.onTokenExpired && !renewed) { renewed = true; await o.onTokenExpired(); continue; }
        if (res.status === 403 || res.status === 404 || (res.ok && !(res.headers.get('content-type') ?? '').startsWith('text/event-stream'))) {
          setState('unavailable');
          return;
        }
        if (!res.ok || !res.body) throw new Error(`stream refused: ${res.status}`);
        renewed = false;
        attempt = 0;
        setState('live');
        await readEvents(res.body, (c) => { cursor = c.seq; dispatch(c); }, signal);
        // The server ends a stream after a while: reconnect from the last event.
      } catch {
        if (signal.aborted) return;
      }
      attempt++;
      setState('reconnecting');
      await sleep(liveBackoff(attempt, random), signal);
    }
  }

  function open() {
    if (ctl) return;
    ctl = new AbortController();
    void run(ctl.signal);
  }
  function close() {
    ctl?.abort();
    ctl = null;
    setState('idle');
  }

  return {
    subscribe(kinds, fn) {
      const entry = { kinds: new Set<string>(kinds), fn };
      listeners.add(entry);
      if (state === 'unavailable') return () => { listeners.delete(entry); };
      open();
      return () => { listeners.delete(entry); if (listeners.size === 0) close(); };
    },
    state: () => state,
    onState(fn) { stateListeners.add(fn); return () => { stateListeners.delete(fn); }; },
    restart() { if (!ctl) return; close(); if (listeners.size > 0) open(); },
  };
}
