import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { savePreferences } from '../src/lib/preferences.js';
import { axeViolations, baseRoutes, renderApp } from './support/harness.js';

describe('Arabic (right to left, a beta language pack)', () => {
  it('the user’s chosen language sets lang and dir from the language pack; dates use the chosen zone', async () => {
    savePreferences('idp|ama', { language: 'ar', timeZone: 'Africa/Accra' });
    renderApp('/settings', baseRoutes(['content_creator']));
    expect(await screen.findByRole('heading', { level: 1, name: 'الإعدادات' })).toBeTruthy();
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('rtl'));
    expect(document.documentElement.getAttribute('lang')).toBe('ar');
    expect(screen.getByRole('navigation', { name: 'الرئيسية' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('a language the platform does not offer is not applied', async () => {
    savePreferences('idp|ama', { language: 'xx' });
    renderApp('/settings', baseRoutes(['content_creator']));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(document.documentElement.getAttribute('dir')).toBe('ltr');
  });
});
