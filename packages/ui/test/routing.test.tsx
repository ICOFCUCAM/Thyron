import { act, fireEvent, render, screen } from '@testing-library/react';
import type { JSX } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { lazyScreen, prefetchFor, routeMatches, ThyronProvider, useRoutePrefetch, type PrefetchTable } from '../src/index.js';
import { localeFor } from './support/render.js';

// Route-level code splitting and prefetching of likely next screens (M22 workstream C).
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

describe('lazyScreen', () => {
  it('announces loading politely, then renders the screen with its props', async () => {
    const d = deferred<{ Cases: (p: { title: string }) => JSX.Element }>();
    const load = vi.fn(() => d.promise);
    const Cases = lazyScreen(load, 'Cases');
    render(<ThyronProvider locale={localeFor('fr')}><Cases title="Dossiers" /></ThyronProvider>);
    expect(screen.getByRole('status').textContent).toBe('Chargement');
    await act(async () => { d.resolve({ Cases: ({ title }) => <h1>{title}</h1> }); });
    expect(await screen.findByRole('heading', { name: 'Dossiers' })).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('fetches the module once for preload and render, and again after a failed fetch', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ Home: () => <p>home</p> });
    const Home = lazyScreen(load as () => Promise<{ Home: () => JSX.Element }>, 'Home');
    await expect(Home.preload()).rejects.toThrow('offline');
    await Home.preload();
    await Home.preload();
    render(<ThyronProvider locale={localeFor('en')}><Home /></ThyronProvider>);
    expect(await screen.findByText('home')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('prefetching', () => {
  const cases = vi.fn(async () => ({}));
  const detail = vi.fn(async () => ({}));
  const table: PrefetchTable = [['/intelligence/cases', cases], ['/intelligence/cases/:caseId', detail]];

  it('matches routes segment by segment', () => {
    expect(routeMatches('/cases/:id', '/cases/42')).toBe(true);
    expect(routeMatches('/cases/:id', '/cases')).toBe(false);
    expect(routeMatches('/cases', '/cases/42')).toBe(false);
    expect(routeMatches('/', '/')).toBe(true);
    expect(routeMatches('/docs/*', '/docs/a/b')).toBe(true);
    expect(prefetchFor(table, '/intelligence/cases/9?tab=x', 'https://app.example')).toBe(detail);
    expect(prefetchFor(table, 'https://elsewhere.example/intelligence/cases', 'https://app.example')).toBeNull();
    expect(prefetchFor(table, '/unknown', 'https://app.example')).toBeNull();
  });

  function Links() {
    useRoutePrefetch(table);
    return (
      <nav>
        <a href="/intelligence/cases">Cases</a>
        <a href="/intelligence/cases/1">One case</a>
        <a href="/intelligence/cases/2" target="_blank">New tab</a>
        <a href="https://elsewhere.example/intelligence/cases">Elsewhere</a>
      </nav>
    );
  }

  it('fetches a screen\'s code when its link is hovered or focused, once, and never for other sites or new tabs', () => {
    render(<Links />);
    fireEvent.pointerOver(screen.getByText('Elsewhere'));
    fireEvent.pointerOver(screen.getByText('New tab'));
    expect(cases).not.toHaveBeenCalled();
    expect(detail).not.toHaveBeenCalled();
    fireEvent.pointerOver(screen.getByText('Cases'));
    fireEvent.pointerOver(screen.getByText('Cases'));
    expect(cases).toHaveBeenCalledTimes(1);
    screen.getByText('One case').focus();
    expect(detail).toHaveBeenCalledTimes(1);
  });
});
