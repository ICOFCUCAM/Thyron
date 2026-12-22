import { useCallback, useEffect, useRef, useState } from 'react';

export interface Query<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  /** Fetches again; the previous data stays visible meanwhile. */
  reload: () => void;
}

/**
 * Runs `fetcher` when `deps` change and keeps the latest result. A stale
 * answer (deps changed meanwhile) is dropped. `enabled: false` fetches nothing.
 */
export function useQuery<T>(fetcher: (signal: AbortSignal) => Promise<T>, deps: readonly unknown[], enabled = true): Query<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(enabled);
  const [nonce, setNonce] = useState(0);
  const ref = useRef(fetcher);
  ref.current = fetcher;

  useEffect(() => {
    if (!enabled) { setLoading(false); return; }
    const ctl = new AbortController();
    setLoading(true);
    setError(null);
    ref.current(ctl.signal).then(
      (d) => { if (!ctl.signal.aborted) { setData(d); setLoading(false); } },
      (e: unknown) => { if (!ctl.signal.aborted) { setError(e); setLoading(false); } },
    );
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce, enabled]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data, error, loading, reload };
}

/**
 * Asks again every `intervalMs` while `active(data)` holds (an AI task or a
 * report still running), and stops when it no longer does, on an error, or
 * when the component goes away.
 */
export function usePoll<T>(fetcher: (signal: AbortSignal) => Promise<T>, active: (d: T) => boolean, intervalMs: number, deps: readonly unknown[], enabled = true): Query<T> & { polling: boolean } {
  const q = useQuery(fetcher, deps, enabled);
  const { data, error, loading, reload } = q;
  const polling = enabled && !error && data !== undefined && active(data);
  useEffect(() => {
    if (!polling || loading) return;
    const t = setTimeout(reload, intervalMs);
    return () => clearTimeout(t);
  }, [polling, loading, data, reload, intervalMs]);
  return { ...q, polling };
}

/** Reads every page of a collection into one list (small collections: workspaces, task types, packs). */
export async function collect<I>(pages: AsyncIterable<I>, max = 1000): Promise<I[]> {
  const out: I[] = [];
  for await (const i of pages) { out.push(i); if (out.length >= max) break; }
  return out;
}
