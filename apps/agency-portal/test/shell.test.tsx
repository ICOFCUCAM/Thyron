import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, creatorWorld, ownerWorld, renderApp } from './support/harness.js';
import * as W from './support/world.js';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(W.NOW)); });

async function ready() {
  await waitFor(() => expect(document.querySelector('[data-synthetic="dashboard-ready"]')).not.toBeNull(), { timeout: 5000 });
}

// M20 application shell in the agency portal: the workspace switcher at the top of the side
// navigation, groups, the command palette by role, the user menu and the first-run checklist.
describe('the application shell of the agency portal', () => {
  it('puts the workspace switcher at the top of the side navigation; choosing one scopes the requests', async () => {
    const user = userEvent.setup();
    const r = renderApp('/', ownerWorld());
    await ready();
    const nav = screen.getByRole('navigation', { name: 'Portal' });
    expect(within(nav).getByRole('list', { name: 'Organisation' })).toBeTruthy();
    expect(within(nav).getByRole('list', { name: 'Communications' })).toBeTruthy();
    const switcher = screen.getByRole('combobox', { name: 'Workspace' });
    expect(switcher.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((switcher as HTMLSelectElement).value).toBe('');
    await user.selectOptions(switcher, W.WS_AGENCY);
    await waitFor(() => expect(r.api.calls.some((c) => c.path === '/notifications/summary' && c.workspace === W.WS_AGENCY)).toBe(true));
    expect(await axeViolations()).toEqual([]);
  });

  it('the palette lists only what a content creator may open', async () => {
    const user = userEvent.setup();
    renderApp('/', creatorWorld());
    await ready();
    await user.keyboard('{Control>}k{/Control}');
    const labels = within(screen.getByRole('dialog', { name: 'Command palette' })).getAllByRole('option').map((o) => o.querySelector('.thy-palette__label')!.textContent);
    expect(labels).toContain('Dashboard');
    for (const hidden of ['People', 'Account Manager', 'Licence and usage']) expect(labels).not.toContain(hidden);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the user menu shows the person and their role, and signs out', async () => {
    const user = userEvent.setup();
    const r = renderApp('/', ownerWorld());
    await ready();
    await user.click(screen.getByRole('button', { name: /Akosua Mensah/ }));
    const menu = screen.getByRole('group', { name: 'Your account' });
    expect(within(menu).getByText('Tenant owner')).toBeTruthy();
    await user.click(within(menu).getByRole('button', { name: 'Sign out' }));
    expect(r.auth.signOutCalls).toBe(1);
  });

  it('the first-run checklist offers the owner’s first steps, each to its page', async () => {
    renderApp('/', ownerWorld());
    await ready();
    const list = screen.getByRole('region', { name: 'Get started' });
    expect(within(list).getByRole('link', { name: 'Invite your team' }).getAttribute('href')).toBe('/people');
    expect(within(list).getByRole('link', { name: 'Check your licence and usage' })).toBeTruthy();
  });

  it('g then a letter goes to a page the role allows', async () => {
    const user = userEvent.setup();
    renderApp('/', ownerWorld());
    await ready();
    await user.keyboard('gp');
    await waitFor(() => expect(window.location.pathname).toBe('/people'));
  });
});
