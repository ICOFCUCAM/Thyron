import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import axe from 'axe-core';
import { renderApp, roleRoutes } from './support/fake.js';
import { DEPLOYMENT, GH_COUNTRY, GH_ENV, GH_TENANT, HEALTH, MONITORING } from './support/fixtures.js';

// Milestone M20: the overview on the chart layer, from mocked API answers.
const KE_COUNTRY = { id: 'c0000000-0000-4000-8000-0000000000a2', iso_code: 'KE', name: 'Kenya', status: 'planned' };
const LINKED_ENV = { ...GH_ENV, deployment_id: DEPLOYMENT.id, status: 'active' };
const SECOND = { ...HEALTH, deployment_id: 'f2000000-0000-4000-8000-000000000002', code: 'dedicated-02', health: 'degraded' };
const base = {
  'GET /global/countries': [GH_COUNTRY, KE_COUNTRY], 'GET /global/tenants': [GH_TENANT, { ...GH_TENANT, id: 'a1000000-0000-4000-8000-000000000001', legal_name: 'Second Ministry', status: 'active' }],
  'GET /global/licences': [], 'GET /global/deployment-registrations': [], 'GET /global/deployments': [DEPLOYMENT],
};

async function axeViolations(root: Element) {
  // jsdom has no layout: colour contrast is checked in the browser.
  const r = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

async function ready(container: HTMLElement) {
  await screen.findByRole('heading', { level: 1, name: 'Overview' });
  await expect.poll(() => container.querySelector('[data-synthetic="dashboard-ready"]'), { timeout: 5000 }).not.toBeNull();
}

describe('overview charts (platform)', () => {
  it('a map of countries and deployments, deployment health and customers by status, each with its table', async () => {
    const { container } = renderApp({ routes: { ...roleRoutes('platform_super_admin', { environments: [LINKED_ENV] }), ...base,
      'GET /global/monitoring/deployments': { ...MONITORING, summary: { ...MONITORING.summary, degraded: 1 }, deployments: [HEALTH, SECOND] } } });
    await ready(container);
    // The map's table: each country with its environments, its status and the deployments placed there.
    const map = await screen.findByRole('table', { name: 'Deployments and countries' });
    const ghana = within(map).getByRole('rowheader', { name: 'Ghana' }).closest('tr')!;
    expect(ghana.textContent).toMatch(/af-shared-1/);
    expect(within(map).getByRole('rowheader', { name: 'Kenya' })).toBeTruthy();
    // A deployment with no national environment is not invented a place: it is named as not on the map.
    expect(screen.getByText(/Not on the map \(no national environment yet\): dedicated-02/)).toBeTruthy();
    // Deployment health: both states in words with their share.
    const health = screen.getByRole('table', { name: 'Deployment health' });
    expect(within(health).getByRole('rowheader', { name: 'Healthy' })).toBeTruthy();
    expect(within(health).getByRole('rowheader', { name: 'Degraded' })).toBeTruthy();
    // Customers by status, with the link to the list.
    const customers = screen.getByRole('region', { name: 'Customers' });
    expect(within(customers).getByRole('link', { name: 'Open customers' }).getAttribute('href')).toBe('/tenants');
    // The deployments table is kept below.
    expect(screen.getByRole('table', { name: /Deployments and their heartbeat/ })).toBeTruthy();
    expect(document.body.querySelectorAll('[style]')).toHaveLength(0);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('Enter on a country with one national environment opens it', async () => {
    const { container } = renderApp({ routes: { ...roleRoutes('platform_super_admin', { environments: [LINKED_ENV] }), ...base, 'GET /global/monitoring/deployments': MONITORING,
      'GET /national/environments/:id': LINKED_ENV, 'GET /national/environments/:id/package': {}, 'GET /national/environments/:id/jurisdictions': [] } });
    await ready(container);
    const svg = await screen.findByRole('img', { name: /Deployments and countries/ });
    svg.focus();
    await userEvent.keyboard('{Home}');
    expect(svg.closest('.thy-chart')!.querySelector('.thy-chart__readout')!.textContent).toMatch(/Ghana/);
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Ghana national' })).toBeTruthy();
  });
});

describe('overview charts (commercial)', () => {
  const FIG = (minor: number | null) => ({ by_currency: minor === null ? {} : { GHS: minor }, reporting: { amount_minor: null, unconverted: {} } });
  const metrics = (arr: number) => ({ as_of: '2027-01-15', reporting_currency: null, arr: FIG(arr), backlog: FIG(5000), recognised: FIG(0), collected: FIG(null) });
  const ALERT = (id: string, subject: string, due: string, status = 'open') => ({ id, tenant_id: GH_TENANT.id, licence_id: 'l1', contract_id: 'k1', subject, due_at: due, status });
  const asOf: (string | null)[] = [];
  const routes = {
    ...roleRoutes('commercial_admin'), ...base,
    'GET /global/finance/metrics': ({ query }: { query: URLSearchParams }) => { asOf.push(query.get('as_of')); return query.get('as_of') ? metrics(100000) : metrics(120000); },
    'GET /global/renewal-alerts': [ALERT('r1', 'licence_term', '2000-01-01'), ALERT('r2', 'maintenance_period', '2999-01-01'), ALERT('r3', 'licence_term', '2000-01-01', 'closed')],
    'GET /global/tenants/:id/usage': { tenant_id: GH_TENANT.id, limits: [
      { metric: 'institutional_users', period: 'current', contracted_limit: 50, alert_threshold_pct: 80, hard_limit: true, used: 45, limit_reached: false, alert: true },
      { metric: 'api_requests', period: 'month', contracted_limit: 1000, alert_threshold_pct: 80, hard_limit: false, used: 10, limit_reached: false, alert: false },
    ], api_requests_per_minute: null },
  };

  it('revenue figures in their only currency with the change, renewals by month and the busiest limit per customer', async () => {
    const { container } = renderApp({ routes });
    await ready(container);
    const kpis = screen.getByRole('list', { name: 'Revenue and renewals' });
    const arr = within(kpis).getByRole('listitem', { name: 'Annual recurring revenue' });
    expect(arr.textContent).toMatch(/1,200/);
    expect(arr.textContent).toMatch(/Up .* since 90 days ago/);
    // The comparison reads the same endpoint as of a past date: no new data source.
    expect(asOf.some((a) => a === null)).toBe(true);
    expect(asOf.some((a) => /^\d{4}-\d{2}-\d{2}$/.test(a ?? ''))).toBe(true);
    // Closed alerts are not counted; one past due.
    expect(within(kpis).getByRole('listitem', { name: 'Renewals due in 90 days' }).textContent).toMatch(/1 past due/);
    const renewals = screen.getByRole('table', { name: 'Renewals by month due' });
    const overdue = within(renewals).getByRole('rowheader', { name: 'Past due' }).closest('tr')!;
    expect(within(overdue).getAllByRole('cell').map((c) => c.textContent)).toEqual(['1', '0', '1']);
    // Capacity: per customer, the limit closest to being reached.
    const meters = screen.getAllByRole('meter');
    expect(meters[0]!.getAttribute('aria-valuetext')).toMatch(/45 of 50/);
    expect(meters).toHaveLength(2);
    expect(screen.getAllByText(/Institutional users/).length).toBeGreaterThan(0);
    expect(await axeViolations(container)).toEqual([]);
  });
});
