import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { axeViolations, baseRoutes, fakeAuth, renderApp } from './support/harness.js';

// M20 application shell in the client portal: side navigation in groups, the user menu
// (language, theme, density, sign-out), the command palette and shortcuts, the first-run checklist.
describe('the application shell of the client portal', () => {
  it('groups the navigation, and the palette offers only the pages and actions the roles allow', async () => {
    renderApp('/', baseRoutes(['content_creator']));
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('list', { name: 'Communications' })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: 'Dashboard' }).getAttribute('aria-current')).toBe('page');
    await userEvent.keyboard('{Control>}k{/Control}');
    const palette = screen.getByRole('dialog', { name: 'Command palette' });
    const options = within(palette).getAllByRole('option').map((o) => o.querySelector('.thy-palette__label')!.textContent);
    expect(options).toEqual(expect.arrayContaining(['Dashboard', 'Editorial Studio', 'Settings', 'Create a draft']));
    // A content creator has no publishing, incident or intelligence role: never offered.
    for (const hidden of ['Publishing', 'Incidents', 'Intelligence', 'Alerts', 'Compliance']) expect(options).not.toContain(hidden);
    await userEvent.type(within(palette).getByRole('combobox'), 'editorial');
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Editorial Studio' })).toBeTruthy();
    expect(window.location.pathname).toBe('/content');
  });

  it('g then a letter navigates inside the application without a reload', async () => {
    renderApp('/', baseRoutes(['content_creator']));
    await screen.findByRole('navigation', { name: 'Main' });
    await userEvent.keyboard('gs');
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(window.location.pathname).toBe('/settings');
  });

  it('the user menu changes the language (moved out of the header) and signs out', async () => {
    const auth = fakeAuth();
    renderApp('/', baseRoutes(['content_creator']), auth);
    await screen.findByRole('navigation', { name: 'Main' });
    const button = screen.getByRole('button', { name: /Ama Mensah/ });
    await userEvent.click(button);
    const menu = screen.getByRole('group', { name: 'Your account' });
    expect(within(menu).getByText('Content creator')).toBeTruthy();
    expect(within(menu).getByText('Communications')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    await userEvent.selectOptions(within(menu).getByLabelText('Language'), 'fr');
    await waitFor(() => expect(document.documentElement.getAttribute('lang')).toBe('fr'));
    // The menu stays open in the new language.
    await userEvent.click(within(screen.getByRole('group', { name: 'Votre compte' })).getByRole('button', { name: 'Se déconnecter' }));
    expect(await screen.findByRole('button', { name: 'Se connecter' })).toBeTruthy();
  });

  it('the first-run checklist lists what the role can do and can be dismissed for the person', async () => {
    const { unmount } = renderApp('/', baseRoutes(['content_creator']));
    const list = await screen.findByRole('region', { name: 'Get started' });
    expect(within(list).getByRole('link', { name: 'Write a first draft' }).getAttribute('href')).toBe('/content/new');
    expect(within(list).queryByRole('link', { name: 'Schedule a publication' })).toBeNull();
    await userEvent.click(within(list).getByRole('button', { name: 'Hide the getting-started list' }));
    expect(screen.queryByRole('region', { name: 'Get started' })).toBeNull();
    unmount();
    renderApp('/', baseRoutes(['content_creator']));
    await screen.findByRole('navigation', { name: 'Main' });
    expect(screen.queryByRole('region', { name: 'Get started' })).toBeNull();
  });
});
