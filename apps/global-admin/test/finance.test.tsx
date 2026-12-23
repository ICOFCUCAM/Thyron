import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp, roleRoutes } from './support/fake.js';
import { GH_TENANT } from './support/fixtures.js';

// M18 (E2): the price catalogue, the finance dashboard and a customer's
// contract money, for commercial administrators.
const V1 = { id: 'v1', version_no: 1, status: 'published', effective_from: '2026-12-21', effective_to: null, basis_note: 'Proposed opening commercial prices',
  created_at: '2026-12-21T00:00:00Z', items: 2, in_force: true };
const V2 = { ...V1, id: 'v2', version_no: 2, status: 'draft', effective_from: '2027-02-01', in_force: false };
const ITEMS = [
  { id: 'i1', version_id: 'v2', section: 'licence', code: 'enterprise_mid', name: 'Enterprise Mid', pricing_basis: 'annual', pricing_method: 'band', sort_order: 1, notes: null,
    bands: [{ currency: 'GHS', min_minor: 100000000, max_minor: 300000000, open_ended: false }] },
  { id: 'i2', version_id: 'v2', section: 'module', code: 'integration', name: 'API and integration', pricing_basis: 'annual', pricing_method: 'custom', sort_order: 1, notes: null, bands: [] },
];
const FIG = (by: Record<string, number>) => ({ by_currency: by, reporting: { amount_minor: null, unconverted: by } });
const METRICS = {
  as_of: '2027-01-15', reporting_currency: null, note: 'x', arr: FIG({ GHS: 120000000 }), acv: FIG({ GHS: 120000000 }), tcv: FIG({ GHS: 360000000 }), backlog: FIG({ GHS: 300000000 }),
  recognised: FIG({}), invoiced: FIG({}), collected: FIG({}), recurring_contracted: FIG({}), non_recurring_contracted: FIG({}), perpetual_licence_revenue: FIG({}),
  renewal: { due: 0, renewed: 0, rate: null }, maintenance_attachment: { perpetual_licences: 0, with_maintenance: 0, rate: null }, concentration: null, expansion: null,
  implementation_margin: null, managed_services_margin: null, receivables: { outstanding: FIG({}), overdue: FIG({}), ageing: { d0_30: FIG({}), d31_60: FIG({}), d61_90: FIG({}), d90_plus: FIG({}) } },
  tcv_reconciliation: [], customer_acquisition_cost: null,
};
const SETTINGS = { reporting_currency: null, invoice_prefix: 'INV', credit_note_prefix: 'CN', updated_at: '2026-12-21T00:00:00Z',
  pricing_guidance: [{ code: 'perpetual_multiple', low: 3, high: 5, note: 'x' }, { code: 'maintenance_pct', low: 18, high: 22, note: 'x' }],
  revenue_streams: [{ category: 'maintenance', stream: 'Maintenance', classification: 'recurring', recurring: true, recognition: 'ratable', invoice_type: 'maintenance',
    review_note: 'Proposed rule. Needs accountant review.', updated_at: '2026-12-21T00:00:00Z' }] };
const SCENARIO = { code: 'base', name: 'Base case', currency: 'GHS', label: 'Illustrative', sort_order: 2, updated_at: '2026-12-21T00:00:00Z', total_revenue_minor: 900,
  years: [{ scenario_code: 'base', year: 1, recurring_licensing_minor: 400, implementation_minor: 300, managed_operations_minor: 200, unallocated_revenue_minor: 0, gross_margin_pct: 50,
    operating_expenses_minor: 500, revenue_minor: 900, gross_profit_minor: 450, ebitda_minor: -50, cumulative_revenue_minor: 900 }] };

describe('the price catalogue', () => {
  it('lists versions and opens one with its bands; a draft\'s band is set per currency', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp({ path: '/price-catalogue/v2', routes: { ...roleRoutes('commercial_admin'), 'GET /global/price-catalogue/:id': { ...V2, items: ITEMS },
      'PUT /global/price-catalogue-items/:id/bands/:cur': ({ body }: { body: Record<string, unknown> }) => ({ currency: 'EUR', ...body }) } });
    expect(await screen.findByRole('heading', { level: 1, name: 'Version 2' })).toBeTruthy();
    expect(screen.getByText(/never shown to customers or the public/)).toBeTruthy();
    const licences = screen.getByRole('table', { name: /Editions and licence categories/ });
    expect(licences.querySelector('[data-band="GHS"]')).not.toBeNull();
    expect(within(screen.getByRole('table', { name: /Modules/ })).getByText('Custom pricing')).toBeTruthy();
    await user.click(within(licences).getByRole('button', { name: 'Set a band' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Currency/), 'EUR');
    await user.type(within(dialog).getByLabelText(/^From/), '900000');
    await user.type(within(dialog).getByLabelText(/^To/), '2700000');
    await user.click(within(dialog).getByRole('button', { name: 'Save the band' }));
    await expect.poll(() => calls.find((c) => c.method === 'PUT')?.path).toBe('/global/price-catalogue-items/i1/bands/EUR');
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ min_minor: 90000000, max_minor: 270000000, open_ended: false });
  });

  it('publishes a draft with a reason', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp({ path: '/price-catalogue/v2', routes: { ...roleRoutes('commercial_admin'), 'GET /global/price-catalogue/:id': { ...V2, items: ITEMS },
      'POST /global/price-catalogue/:id/publish': { ...V2, status: 'published', items: ITEMS } } });
    await user.click(await screen.findByRole('button', { name: 'Publish' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Reason/), 'Approved by commercial management');
    await user.click(within(dialog).getByRole('button', { name: 'Publish the version' }));
    await expect.poll(() => calls.find((c) => c.method === 'POST')?.body).toEqual({ reason: 'Approved by commercial management' });
  });

  it('lists the versions with the one in force', async () => {
    renderApp({ path: '/price-catalogue', routes: { ...roleRoutes('commercial_admin'), 'GET /global/price-catalogue': [V2, V1] } });
    const table = await screen.findByRole('table', { name: 'Price catalogue versions' });
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByText('In force')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Draft a new version' })).toBeTruthy();
  });
});

describe('the finance dashboard', () => {
  it('reports each currency on its own until a reporting currency is chosen, and labels the scenarios illustrative', async () => {
    renderApp({ path: '/finance', routes: { ...roleRoutes('commercial_admin'), 'GET /global/finance/settings': SETTINGS, 'GET /global/finance/metrics': METRICS,
      'GET /global/finance/exchange-rates': [], 'GET /global/finance/scenarios': [SCENARIO] } });
    expect(await screen.findByText(/Not chosen: each currency is reported on its own/)).toBeTruthy();
    expect(screen.getByText('Choose a reporting currency to see the exposure.')).toBeTruthy();
    expect(screen.getByText(/Contracted value is not revenue earned or cash collected/)).toBeTruthy();
    expect(screen.getByText(/Illustrative planning assumptions, not forecasts/)).toBeTruthy();
    expect(screen.getByText('Proposed rule. Needs accountant review.')).toBeTruthy();
    expect(screen.getByText(/Perpetual licence 3–5 × the annual subscription/)).toBeTruthy();
    expect(screen.getByRole('table', { name: /Base case/ })).toBeTruthy();
  });

  it('chooses the reporting currency as the deployment decides; there is none by default', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp({ path: '/finance', routes: { ...roleRoutes('commercial_admin'), 'GET /global/finance/settings': SETTINGS, 'GET /global/finance/metrics': METRICS,
      'GET /global/finance/exchange-rates': [], 'GET /global/finance/scenarios': [], 'PUT /global/finance/settings': SETTINGS } });
    await user.click(await screen.findByRole('button', { name: 'Choose the reporting currency' }));
    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByLabelText(/^Reporting currency/) as HTMLInputElement).value).toBe('');
    await user.type(within(dialog).getByLabelText(/^Reporting currency/), 'ghs');
    await user.type(within(dialog).getByLabelText(/^Reason/), 'Group reporting currency');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await expect.poll(() => calls.find((c) => c.method === 'PUT')?.body).toEqual({ reporting_currency: 'GHS', reason: 'Group reporting currency' });
  });
});

describe('a customer\'s contract money', () => {
  const CONTRACT = { id: 'k1', tenant_id: GH_TENANT.id, reference: 'GH-ENT-001', contract_type: 'enterprise', status: 'draft', currency: 'GHS' };
  const FINANCIALS = { contract_id: 'k1', tenant_id: GH_TENANT.id, reference: 'GH-ENT-001', status: 'draft', contract_type: 'enterprise', currency: 'GHS', stated_tcv_minor: null,
    contracted_minor: 0, recognised_minor: 0, invoiced_minor: 0, collected_minor: 0, outstanding_minor: 0, backlog_minor: 0, lines_outside_guidance: 0, revenue_schedule: [], invoices: [] };
  const routes = (extra: Record<string, unknown> = {}) => ({
    ...roleRoutes('commercial_admin'), 'GET /global/tenants': [GH_TENANT], 'GET /global/contracts': [CONTRACT], 'GET /global/licences': [], 'GET /global/entitlements': [],
    'GET /global/modules': [], 'GET /global/pilots': [], 'GET /global/tenants/:id/usage': { tenant_id: GH_TENANT.id, limits: [], api_requests_per_minute: null },
    'GET /global/contracts/:id/value-lines': [], 'GET /global/contracts/:id/financials': FINANCIALS, ...extra,
  });

  it('shows the four figures apart', async () => {
    renderApp({ path: `/tenants/${GH_TENANT.id}`, routes: routes() });
    expect(await screen.findByText(/Four separate figures/)).toBeTruthy();
    for (const label of ['Contracted', 'Recognised', 'Invoiced', 'Collected']) expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  });

  it('shows the guidance warnings and the refusal when a fee outside them has no justification', async () => {
    const user = userEvent.setup();
    renderApp({ path: `/tenants/${GH_TENANT.id}`, routes: routes({
      'POST /global/contracts/:id/value-lines/check': { guidance_warnings: ['perpetual_multiple_outside_guidance'], justification_required: true, currency_matches: true,
        contract_currency: 'GHS', amendment_required: false },
      'POST /global/contracts/:id/value-lines': { status: 422, problem: { code: 'commercial.justification_required', detail: 'outside the pricing guidance: record a justification' } },
    }) });
    await user.click(await screen.findByRole('button', { name: 'Add a value line' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText(/^Category/), 'perpetual_licence');
    await user.type(within(dialog).getByLabelText(/^Description/), 'Perpetual platform licence');
    await user.type(within(dialog).getByLabelText(/^Amount \(GHS\)/), '2000000');
    await user.type(within(dialog).getByLabelText(/^Equivalent annual subscription/), '300000');
    await user.click(within(dialog).getByRole('button', { name: 'Add the line' }));
    expect(await within(dialog).findByText('commercial.justification_required')).toBeTruthy();
    expect(within(dialog).getByText(/outside 3–5 times the annual subscription/)).toBeTruthy();
  });
});
