import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp, roleRoutes } from './support/fake.js';
import { DEPLOYMENT, GH_COUNTRY, GH_ENV, GH_TENANT, MONITORING } from './support/fixtures.js';

const overviewData = {
  'GET /global/countries': [GH_COUNTRY], 'GET /global/tenants': [GH_TENANT], 'GET /global/licences': [], 'GET /global/deployment-registrations': [],
  'GET /global/deployments': [DEPLOYMENT],
};

describe('shell', () => {
  it('asks a signed-out person to sign in, as staff', async () => {
    renderApp({ routes: {}, user: null });
    expect(await screen.findByRole('heading', { level: 1, name: /Staff sign-in/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
  });

  it('refuses a session without a second factor and offers to step up', async () => {
    renderApp({ routes: roleRoutes('platform_super_admin'), user: { subject: 'staff|super-no-mfa', name: 'No MFA', mfa: false } });
    expect(await screen.findByRole('heading', { level: 1, name: /second factor is required/ })).toBeTruthy();
    expect(screen.getByText('auth.mfa_required')).toBeTruthy();
  });

  it('shows the staff banner, the role and the role navigation (super administrator)', async () => {
    renderApp({ routes: { ...roleRoutes('platform_super_admin', { environments: [GH_ENV] }), ...overviewData, 'GET /global/monitoring/deployments': MONITORING } });
    expect(await screen.findByRole('note', { name: 'Staff console notice' })).toBeTruthy();
    expect(screen.getByText('Super administrator')).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Staff console' });
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['Overview', 'Countries', 'Registries', 'Customers', 'Partners', 'Approvers', 'Single sign-on', 'Operations', 'Platform controls', 'AI controls', 'Control evidence', 'Vulnerability reports', 'Reliability', 'Support tickets', 'Status page']);
  });

  it('commercial administrators see customers, finance, the price catalogue and registrations, not countries', async () => {
    renderApp({ routes: { ...roleRoutes('commercial_admin'), ...overviewData } });
    const nav = await screen.findByRole('navigation', { name: 'Staff console' });
    // In the side navigation's groups: platform, customers and partners, commercial.
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['Overview', 'Customers', 'Approvers', 'Partners', 'Finance', 'Price catalogue', 'Deployment registrations', 'Renewals', 'Customer success', 'Invoicing by country']);
    expect(within(nav).getByRole('list', { name: 'Commercial' })).toBeTruthy();
  });

  it('tells a signed-in person who is not staff', async () => {
    const refuse = { status: 403, problem: { code: 'staff.not_provisioned' } };
    renderApp({ routes: { 'GET /global/contracts': refuse, 'GET /national/environments': refuse } });
    expect(await screen.findByRole('heading', { level: 1, name: /Not a staff account/ })).toBeTruthy();
  });

  it('shows a page that does not exist with its problem code', async () => {
    renderApp({ routes: { ...roleRoutes('national_admin', { environments: [GH_ENV] }), ...overviewData }, path: '/nowhere' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
    expect(screen.getByText('request.not_found')).toBeTruthy();
  });
});

describe('overview', () => {
  it('shows deployments with heartbeat, environments by status and customers, then marks itself ready', async () => {
    const { container } = renderApp({ routes: { ...roleRoutes('platform_super_admin', { environments: [GH_ENV] }), ...overviewData, 'GET /global/monitoring/deployments': MONITORING } });
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    await expect.poll(() => container.querySelector('[data-synthetic="dashboard-ready"]')).not.toBeNull();
    const table = screen.getByRole('table', { name: /Deployments and their heartbeat/ });
    expect(within(table).getByText('af-shared-1')).toBeTruthy();
    expect(within(table).getByText('Healthy')).toBeTruthy();
    expect(screen.getAllByText('Pending validation').length).toBeGreaterThan(0);
    expect(screen.getByText(/no view of them yet/)).toBeTruthy();
  });

  it('shows a load failure with the problem code and request id', async () => {
    renderApp({ routes: { ...roleRoutes('platform_super_admin', { environments: [GH_ENV] }), ...overviewData,
      'GET /global/tenants': { status: 500, problem: { code: 'server.error', title: 'Server error', detail: 'Database unavailable' } } } });
    expect(await screen.findByText('server.error')).toBeTruthy();
    expect(screen.getAllByText('req-test-1').length).toBeGreaterThan(0);
  });
});

// M20 application shell in the staff console.
describe('application shell (M20)', () => {
  it('the deployments table reads codes in plain language, with the code in monospace and on hover', async () => {
    const { container } = renderApp({ routes: { ...roleRoutes('platform_super_admin', { environments: [GH_ENV] }), ...overviewData, 'GET /global/monitoring/deployments': MONITORING } });
    await expect.poll(() => container.querySelector('[data-synthetic="dashboard-ready"]')).not.toBeNull();
    const table = screen.getByRole('table', { name: /Deployments and their heartbeat/ });
    const code = within(table).getAllByText('af-shared-1')[0]!;
    expect(code.tagName).toBe('CODE');
    expect(code.closest('.thy-code-label')!.getAttribute('title')).toBe('af-shared-1');
    expect(within(table).getAllByText('Africa shared 1').length).toBeGreaterThan(0);
  });

  it('the palette and the checklist offer only what the staff role may open', async () => {
    const user = userEvent.setup();
    renderApp({ routes: { ...roleRoutes('national_admin', { environments: [GH_ENV] }), ...overviewData } });
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    const list = screen.getByRole('region', { name: 'Get started' });
    expect(within(list).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/countries', '/partners']);
    await user.keyboard('{Control>}k{/Control}');
    const labels = within(screen.getByRole('dialog', { name: 'Command palette' })).getAllByRole('option').map((o) => o.querySelector('.thy-palette__label')!.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Overview', 'Countries', 'Partners']));
    for (const hidden of ['Customers', 'Finance', 'Registries', 'Platform controls']) expect(labels).not.toContain(hidden);
  });

  it('the user menu shows the staff role and offers the language', async () => {
    const user = userEvent.setup();
    renderApp({ routes: { ...roleRoutes('commercial_admin'), ...overviewData } });
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    await user.click(screen.getByRole('button', { name: /Account menu/ }));
    const menu = screen.getByRole('group', { name: 'Your account' });
    expect(within(menu).getByText('Commercial administrator')).toBeTruthy();
    expect(within(menu).getByLabelText('Language')).toBeTruthy();
  });
});
