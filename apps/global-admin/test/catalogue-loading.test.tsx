import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { catalogueReady, SHIPPED_LANGUAGES } from '../src/i18n/catalogues.js';
import { renderApp, roleRoutes } from './support/fake.js';

const SRC = join(__dirname, '..', 'src');
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
}

const browser = (languages: string[]) => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
afterEach(() => { vi.restoreAllMocks(); });

// The tests of this file run in order: Arabic is first loaded by the first, French by the second.
describe('catalogues loaded on demand (M22 performance budgets)', () => {
  it('Arabic: a spinner, never keys, then the console in Arabic, right to left', async () => {
    expect(catalogueReady('ar')).toBe(false);
    browser(['ar']);
    renderApp({ routes: {}, user: null });
    expect(document.body.textContent).not.toMatch(/\bga\.[a-z]/);
    expect(screen.queryByRole('heading', { level: 1, name: /Staff sign-in/ })).toBeNull();
    expect(await screen.findByRole('heading', { level: 1, name: /تسجيل دخول الموظفين/ })).toBeTruthy();
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('rtl'));
    expect(document.documentElement.getAttribute('lang')).toBe('ar');
  });

  it('French chosen in the console: English stays on screen until the catalogue is here, then French', async () => {
    expect(catalogueReady('fr')).toBe(false);
    const user = userEvent.setup();
    renderApp({ routes: { ...roleRoutes('platform_super_admin'), 'GET /global/monitoring/deployments': [] }, path: '/no-such-page' });
    await screen.findByRole('heading', { level: 1, name: 'Page not found' });
    await user.click(screen.getByRole('button', { name: /Account menu/ }));
    await user.selectOptions(screen.getByLabelText('Language'), 'fr');
    // Until the catalogue is here the page is still in English (no keys, no half-translated screen).
    if (!catalogueReady('fr')) expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\bga\.[a-z]/);
    expect(await screen.findByRole('heading', { level: 1, name: 'Page introuvable' })).toBeTruthy();
    expect(document.documentElement.getAttribute('lang')).toBe('fr');
    expect(document.documentElement.getAttribute('dir')).toBe('ltr');
    expect(catalogueReady('fr')).toBe(true);
  });

  it('the shipped languages are a static list, not the loaded ones', () => {
    expect(SHIPPED_LANGUAGES).toEqual(['en', 'fr', 'ar']);
  });

  it('no production module imports the French or Arabic catalogue statically', () => {
    const offenders = files(SRC).filter((f) => /^\s*import\s[^;]*['"][^'"]*\/(fr|ar)\.json['"]/m.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
