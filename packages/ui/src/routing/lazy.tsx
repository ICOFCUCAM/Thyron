import { lazy, Suspense, useEffect, useRef, type ComponentType, type JSX } from 'react';
import { reportRouteTiming } from '@thyron/web-core';
import { Spinner } from '../components/Spinner.js';

/** A screen whose code is loaded on first use (route-level code splitting, M22) and can be fetched ahead (`preload`). */
export type LazyScreen<P extends object> = ComponentType<P> & { preload: () => Promise<unknown> };

function RouteLoading({ startedAt }: { startedAt: { current: number | null } }) {
  // The time from here to the screen's first render is the chunk's load time, reported with the page-speed beacon.
  if (startedAt.current === null) startedAt.current = performance.now();
  return <div className="thy-route-loading"><Spinner /></div>;
}

function Loaded({ startedAt, children }: { startedAt: { current: number | null }; children: JSX.Element }) {
  useEffect(() => {
    if (startedAt.current !== null) {
      reportRouteTiming(performance.now() - startedAt.current);
      startedAt.current = null;
    }
  }, [startedAt]);
  return children;
}

/**
 * Route-level code splitting: `lazyScreen(() => import('./screens/Cases.js'), 'CasesScreen')`
 * gives a component that loads its module on first render (a polite
 * "Loading" status meanwhile) and a `preload()` that fetches it ahead, for
 * prefetching on hover and focus (useRoutePrefetch). The module is fetched
 * once; a failed fetch is tried again next time.
 */
export function lazyScreen<M extends Record<string, unknown>, K extends keyof M & string>(load: () => Promise<M>, name: K)
  : LazyScreen<M[K] extends ComponentType<infer P> ? (P extends object ? P : object) : object> {
  type P = M[K] extends ComponentType<infer Q> ? (Q extends object ? Q : object) : object;
  let pending: Promise<M> | null = null;
  const preload = () => {
    pending ??= load().catch((e: unknown) => { pending = null; throw e; });
    return pending;
  };
  const Inner = lazy(async () => ({ default: (await preload())[name] as unknown as ComponentType<P> }));
  function Screen(props: P) {
    const startedAt = useRef<number | null>(null);
    return (
      <Suspense fallback={<RouteLoading startedAt={startedAt} />}>
        <Loaded startedAt={startedAt}><Inner {...(props as P & JSX.IntrinsicAttributes)} /></Loaded>
      </Suspense>
    );
  }
  Screen.displayName = `Lazy(${name})`;
  return Object.assign(Screen, { preload });
}

/** A route pattern (`/cases/:caseId`, `*` at the end for any rest) and what to fetch ahead for it. */
export type PrefetchTable = ReadonlyArray<readonly [pattern: string, preload: () => Promise<unknown>]>;

/** Whether `path` matches `pattern` segment by segment (`:name` matches one segment, a final `*` the rest). */
export function routeMatches(pattern: string, path: string): boolean {
  const p = pattern.split('/').filter(Boolean);
  const s = path.split('/').filter(Boolean);
  for (let i = 0; i < p.length; i++) {
    if (p[i] === '*') return true;
    if (i >= s.length) return false;
    if (!p[i]!.startsWith(':') && p[i] !== s[i]) return false;
  }
  return p.length === s.length;
}

/** The preload of the first pattern matching an address of this application, or null (another origin, a download, a new tab). */
export function prefetchFor(table: PrefetchTable, href: string, origin: string): (() => Promise<unknown>) | null {
  let url: URL;
  try { url = new URL(href, origin); } catch { return null; }
  if (url.origin !== origin) return null;
  return table.find(([pattern]) => routeMatches(pattern, url.pathname))?.[1] ?? null;
}

/**
 * Prefetching of likely next routes (M22): when a pointer rests on a link of
 * this application, or a link receives keyboard focus, the code of the
 * screen it opens is fetched, so following it renders at once. Only the
 * screen's code is fetched, never its data, and nothing happens for links
 * to other sites or when the browser asks to save data.
 */
export function useRoutePrefetch(table: PrefetchTable, root: Document | null = typeof document === 'undefined' ? null : document) {
  const tableRef = useRef(table);
  tableRef.current = table;
  useEffect(() => {
    if (!root) return;
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
    if (saveData) return;
    const done = new Set<() => Promise<unknown>>();
    const onIntent = (e: Event) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
      const preload = prefetchFor(tableRef.current, a.getAttribute('href')!, root.location?.origin ?? window.location.origin);
      if (!preload || done.has(preload)) return;
      done.add(preload);
      preload().catch(() => done.delete(preload));
    };
    root.addEventListener('pointerover', onIntent, { passive: true });
    root.addEventListener('focusin', onIntent);
    root.addEventListener('touchstart', onIntent, { passive: true });
    return () => {
      root.removeEventListener('pointerover', onIntent);
      root.removeEventListener('focusin', onIntent);
      root.removeEventListener('touchstart', onIntent);
    };
  }, [root]);
}
