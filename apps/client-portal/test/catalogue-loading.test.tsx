import { resolveLocale } from '@thyron/web-core';
import { act, renderHook, screen, waitFor } from '@testing-library/react';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { savePreferences } from '../src/lib/preferences.js';
import { catalogueReady, loadCatalogue, loadedCatalogues, SHIPPED_LANGUAGES, useShownLocale } from '../src/messages/index.js';
import { baseRoutes, renderApp } from './support/harness.js';

const SRC = join(__dirname, '..', 'src');
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
}

const env = { defaultLanguage: 'en', additionalLanguages: ['fr', 'ar'], timeZones: ['Africa/Accra'], currency: null };
const localeOf = (language: string) => resolveLocale({ environment: env, languagePacks: [], userLanguage: language });

// The tests of this file run in order: French is first loaded by the first, Arabic by the second.
describe('catalogues loaded on demand (M22 performance budgets)', () => {
  it('a change of language keeps the language on screen until the next catalogue has loaded, and keeps the catalogue', async () => {
    expect(catalogueReady('fr')).toBe(false);
    const { result, rerender } = renderHook(({ l }) => useShownLocale(l), { initialProps: { l: localeOf('en') } });
    expect(result.current?.locale.language).toBe('en');
    rerender({ l: localeOf('fr') });
    expect(result.current?.locale.language).toBe('en');
    await waitFor(() => expect(result.current?.locale.language).toBe('fr'));
    expect(result.current?.catalogues.fr?.['app.settings.title']).toBe('Paramètres');
    const cached = loadedCatalogues();
    await act(async () => { await loadCatalogue('fr'); await loadCatalogue('fr-CA'); });
    expect(loadedCatalogues()).toBe(cached);
  });

  it('Arabic: the loading state, never keys, then the screen in Arabic, right to left', async () => {
    expect(catalogueReady('ar')).toBe(false);
    savePreferences('idp|ama', { language: 'ar', timeZone: 'Africa/Accra' });
    renderApp('/settings', baseRoutes(['content_creator']));
    // Before the catalogue is here: no message key and no English screen.
    expect(document.body.textContent).not.toMatch(/\bapp\.[a-z]/);
    expect(screen.queryByRole('heading', { level: 1, name: 'Settings' })).toBeNull();
    expect(await screen.findByRole('heading', { level: 1, name: 'الإعدادات' })).toBeTruthy();
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('rtl'));
    expect(document.documentElement.getAttribute('lang')).toBe('ar');
    expect(catalogueReady('ar')).toBe(true);
  });

  it('French: the screen in French, left to right', async () => {
    savePreferences('idp|ama', { language: 'fr', timeZone: 'Africa/Accra' });
    renderApp('/settings', baseRoutes(['content_creator']));
    expect(await screen.findByRole('heading', { level: 1, name: 'Paramètres' })).toBeTruthy();
    await waitFor(() => expect(document.documentElement.getAttribute('lang')).toBe('fr'));
    expect(document.documentElement.getAttribute('dir')).toBe('ltr');
  });

  it('the two halves of a catalogue make the whole file, key for key', async () => {
    for (const language of ['fr', 'ar']) {
      await loadCatalogue(language);
      const file = JSON.parse(readFileSync(join(SRC, 'messages', `${language}.json`), 'utf8')) as Record<string, string>;
      expect(loadedCatalogues()[language]).toEqual(file);
    }
  });

  it('the shipped languages are a static list, not the loaded ones', () => {
    expect(SHIPPED_LANGUAGES).toEqual(['en', 'fr', 'ar']);
  });

  it('no production module imports the French or Arabic catalogue statically', () => {
    const offenders = files(SRC).filter((f) => /^\s*import\s[^;]*['"][^'"]*\/(fr|ar)\.json(\?[^'"]*)?['"]/m.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
