import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { renderApp, roleRoutes } from './support/fake.js';
import { GH_TENANT } from './support/fixtures.js';

// M22 (E): customer health, renewal and expansion insights, pilots measured from product data, business reviews and invoicing by country.
async function serious(root: Element) {
  const r = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

const INSIGHT = { tenant_id: GH_TENANT.id, legal_name: GH_TENANT.legal_name, edition: 'national', nearest_term_end: '2027-02-01', days_to_end: 40, standing: 'in_term', open_renewal_alerts: 1,
  users_used: 9, users_limit: 10, accounts_used: 1, accounts_limit: 5, limits_at_alert: 1, limits_reached: 0, modules: 3, health_score: 72, health_band: 'healthy', expansion_signal: true, renewal_due: true };
const HEALTH = { tenant_id: GH_TENANT.id, score: 72, band: 'healthy', weights_used: 100, method: 'weighted mean', explanation: 'Weighted mean of four components.',
  components: [
    { code: 'adoption', score: 80, weight: 35, rule: 'active_share_60', inputs: {}, explanation: '4 of 5 people acted in the last 30 days.' },
    { code: 'usage', score: 60, weight: 25, rule: 'core_activities_20_each', inputs: {}, explanation: '3 of 5 core activities.' },
    { code: 'issues', score: 100, weight: 25, rule: 'deductions', inputs: {}, explanation: 'No failed jobs, overdue invoices or dead letters.' },
    { code: 'renewal', score: 40, weight: 15, rule: 'days_to_term_end', inputs: {}, explanation: '40 days to the nearest term end.' },
  ] };
const PILOT = { id: 'p1000000-0000-4000-8000-000000000001', tenant_id: GH_TENANT.id, contract_id: 'c1', use_cases: ['Monitoring'], data_access_limits: 'x', modules: [], period_start: '2026-10-01',
  period_end: '2026-12-31', evaluator: null, independent_evaluation: false, procurement_route: 'x', no_commitment_statement: 'x', status: 'running', evaluation_summary: null, result: null, decision: null,
  criteria: [{ id: 'k1', criterion: 'Alerts triaged', measure: 'count', target: 'three', metric: 'alerts_triaged', target_value: 3, owner_party: 'customer', owner_name: 'Ops lead', due_on: '2026-12-31',
    measured_value: null, measured_from: null, measured_result: null, met: null, measured_at: null }] };
const totals = { alerts_triaged: 3, publications: 2, incidents_handled: 1, active_people: 2, alert_triage_hours_median: 1, approval_hours_median: null, incident_resolution_hours_median: null };
const REVIEW = { tenant_id: GH_TENANT.id, from: '2026-10-01', to: '2027-01-01', months: [{ month: '2026-11', from: '2026-11-01', to: '2026-12-01', ...totals }], totals,
  previous_period: { from: '2026-07-01', to: '2026-10-01', totals }, benchmarks: null };

const tenantRoutes = (extra: Record<string, unknown> = {}) => ({
  ...roleRoutes('commercial_admin'), 'GET /global/tenants': [GH_TENANT], 'GET /global/contracts': [], 'GET /global/licences': [], 'GET /global/entitlements': [],
  'GET /global/modules': [], 'GET /global/pilots': [PILOT], 'GET /global/pilots/:id': PILOT, 'GET /global/tenants/:id/usage': { tenant_id: GH_TENANT.id, limits: [], api_requests_per_minute: null },
  'GET /global/tenants/:id/health': HEALTH, 'GET /global/tenants/:id/business-review': REVIEW, ...extra,
});

describe('customer success for commercial administrators', () => {
  it('lists renewal and expansion insights with the design system\'s charts and their tables', async () => {
    const { container } = renderApp({ path: '/success', routes: { ...roleRoutes('commercial_admin'), 'GET /global/renewal-insights': [INSIGHT] } });
    expect(await screen.findByRole('heading', { level: 1, name: 'Customer success' })).toBeTruthy();
    const table = await screen.findByRole('table', { name: 'Customers' });
    expect(await within(table).findByRole('link', { name: GH_TENANT.legal_name })).toBeTruthy();
    expect(within(table).getByText('Renewal due')).toBeTruthy();
    expect(within(table).getByText('Expansion')).toBeTruthy();
    expect(within(table).getByText('9 / 10')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(await serious(container)).toEqual([]);
  });

  it('explains each health component, measures the pilot from product data and shows the review without benchmarks', async () => {
    const user = userEvent.setup();
    const { calls, container } = renderApp({ path: `/tenants/${GH_TENANT.id}/success`, routes: tenantRoutes({ 'POST /global/pilots/:id/measure': { status: 201, body: { ...PILOT, criteria_measured: 1 } } }) });
    const components = await screen.findByRole('table', { name: 'Components of the score' });
    expect(within(components).getByText('4 of 5 people acted in the last 30 days.')).toBeTruthy();
    expect(within(components).getByText('Renewal proximity')).toBeTruthy();
    expect(screen.getByText(/Seen by THYRON commercial administrators only/)).toBeTruthy();
    const criteria = await screen.findByRole('table', { name: 'Criteria' });
    expect(within(criteria).getByText('The customer · Ops lead')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Measure from product data' }));
    expect(await screen.findByText('1 criteria measured from product data.')).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST' && c.path === `/global/pilots/${PILOT.id}/measure`)).toBe(true);
    expect(await screen.findByText(/None: the customer is compared only with its own earlier period/)).toBeTruthy();
    // The report needs a document language chosen: none is assumed.
    expect(screen.getByRole('button', { name: 'Pilot review report (PDF)' })).toHaveProperty('disabled', true);
    await new Promise((r) => setTimeout(r, 50));
    expect(await serious(container)).toEqual([]);
  });

  it('adds a criterion with a metric, a numeric target, an owner and a due date', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp({ path: `/tenants/${GH_TENANT.id}/success`, routes: tenantRoutes({ 'POST /global/pilots/:id/criteria': { status: 201, body: PILOT.criteria[0] } }) });
    await user.click(await screen.findByRole('button', { name: 'Add a criterion' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Criterion/), 'Incidents handled');
    await user.type(within(dialog).getByLabelText(/^How it is measured/), 'Count of incidents closed');
    await user.type(within(dialog).getByLabelText(/^Target, in words/), 'Two incidents');
    await user.selectOptions(within(dialog).getByLabelText(/^Success metric/), 'incidents_handled');
    await user.type(within(dialog).getByLabelText(/^Numeric target/), '2');
    await user.selectOptions(within(dialog).getByLabelText(/^Owner/), 'thyron');
    await user.type(within(dialog).getByLabelText(/^Owner’s name/), 'Success lead');
    await user.click(within(dialog).getByRole('button', { name: 'Add a criterion' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/criteria'))?.body).toEqual({
      criterion: 'Incidents handled', measure: 'Count of incidents closed', target: 'Two incidents', metric: 'incidents_handled', target_value: 2, owner_party: 'thyron', owner_name: 'Success lead' }));
  });
});

describe('invoicing by country', () => {
  const DRAFT = { id: 'f1000000-0000-4000-8000-000000000001', country_code: 'UG', national_environment_id: null, version: 1, status: 'draft', legal_entity: { name: 'Example entity' },
    tax_identifiers: [], tax_rules: [], invoice_language: 'en', invoice_wording: {}, contract_language: null, contract_wording: {}, currencies: ['UGX'], number_prefix: 'UG', number_padding: 6,
    next_number: 1, confirmation_note: 'To be confirmed by counsel and an accountant', counsel_confirmed_by: null, accountant_confirmed_by: null, created_at: '2026-12-24T00:00:00Z' };

  it('shows a draft as to be confirmed, and approves it naming counsel and an accountant, by keyboard', async () => {
    const user = userEvent.setup();
    const { calls, container } = renderApp({ path: '/invoicing', routes: { ...roleRoutes('commercial_admin'), 'GET /global/invoice-country-configs': [DRAFT],
      'POST /global/invoice-country-configs/:id/approval': { status: 201, body: { ...DRAFT, status: 'approved' } } } });
    const table = await screen.findByRole('table', { name: 'Configurations' });
    expect(await within(table).findByText('To be confirmed by counsel and an accountant')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(await serious(container)).toEqual([]);
    within(table).getByRole('button', { name: 'Approve' }).focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Counsel who confirmed it/), 'Counsel A');
    await user.type(within(dialog).getByLabelText(/^Accountant who confirmed it/), 'Accountant B');
    within(dialog).getByRole('button', { name: 'Approve' }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ counsel_confirmed_by: 'Counsel A', accountant_confirmed_by: 'Accountant B' }));
  });

  it('records a draft with nothing filled in for the person', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp({ path: '/invoicing', routes: { ...roleRoutes('commercial_admin'), 'GET /global/invoice-country-configs': [], 'POST /global/invoice-country-configs': { status: 201, body: DRAFT } } });
    await user.click(await screen.findByRole('button', { name: 'Record a configuration' }));
    const dialog = await screen.findByRole('dialog');
    for (const label of [/^Country/, /^Legal entity/, /^Language of the invoices/, /^Currencies/, /^Number prefix/]) expect((within(dialog).getByLabelText(label) as HTMLInputElement).value).toBe('');
    await user.type(within(dialog).getByLabelText(/^Country/), 'zz');
    await user.type(within(dialog).getByLabelText(/^Legal entity/), 'Example entity');
    await user.type(within(dialog).getByLabelText(/^Language of the invoices/), 'en');
    await user.type(within(dialog).getByLabelText(/^Currencies/), 'usd, eur');
    await user.type(within(dialog).getByLabelText(/^Number prefix/), 'INV');
    await user.click(within(dialog).getByRole('button', { name: 'Record the draft' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ country_code: 'ZZ', legal_entity: { name: 'Example entity' }, invoice_language: 'en', currencies: ['USD', 'EUR'], number_prefix: 'INV', tax_rules: [] }));
  });

  it('reads right to left in Arabic', async () => {
    const user = userEvent.setup();
    const { container } = renderApp({ path: '/success', routes: { ...roleRoutes('commercial_admin'), 'GET /global/renewal-insights': [INSIGHT] } });
    await screen.findByRole('heading', { level: 1, name: 'Customer success' });
    await user.click(screen.getByRole('button', { name: /Account menu/ }));
    await user.selectOptions(screen.getByLabelText('Language'), 'ar');
    expect(await screen.findByRole('heading', { level: 1, name: 'نجاح العملاء' })).toBeTruthy();
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');
    await new Promise((r) => setTimeout(r, 50));
    expect(await serious(container)).toEqual([]);
  });

  it('is not offered to other staff', async () => {
    renderApp({ path: '/', routes: roleRoutes('platform_operator') });
    const nav = await screen.findByRole('navigation', { name: 'Staff console' });
    expect(within(nav).queryByRole('link', { name: 'Customer success' })).toBeNull();
    expect(within(nav).queryByRole('link', { name: 'Invoicing by country' })).toBeNull();
  });
});
