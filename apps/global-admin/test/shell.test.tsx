import { screen, within } from '@testing-library/react';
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
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['Overview', 'Countries', 'Registries', 'Customers', 'Partners', 'Approvers', 'Operations', 'Platform controls']);
  });

  it('commercial administrators see customers, finance, the price catalogue and registrations, not countries', async () => {
    renderApp({ routes: { ...roleRoutes('commercial_admin'), ...overviewData } });
    const nav = await screen.findByRole('navigation', { name: 'Staff console' });
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['Overview', 'Customers', 'Finance', 'Price catalogue', 'Deployment registrations', 'Renewals', 'Approvers', 'Partners']);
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
