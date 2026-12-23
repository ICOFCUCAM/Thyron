import request from 'supertest';
import { startHarness, T_A, T_B, type Harness } from './harness';

// Milestone M18 (E2): money and capacity through the API (specification 11
// §5–§8, §11–§14; migration 0036). The price catalogue, value lines and the
// §4.2 guidance, invoices, payments and credit notes, recognition, the
// financial metrics and scenario model, pilots, licence limits at the point
// of use, the customer's licence and usage view, and the per-customer API
// rate. Tenant B has no licence terms: the deployment's rate (5 a minute
// here) applies to it.
let h: Harness;
const LICENCE_A = 'a0000000-0000-0000-0000-0000000e0001';

beforeAll(async () => {
  h = await startHarness({ staff: true, env: { API_RATE_LIMIT_PER_MINUTE: '5', API_USAGE_FLUSH_MS: '1000', API_RATE_LIMIT_CACHE_SECONDS: '0' } });
  await h.admin.query(`
    INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
      ('99999999-0000-0000-0000-000000000041', 'staff|commercial-e2', 'Commercial', 'human', 'commercial_admin', 'active');
    INSERT INTO commercial.licence_entitlements (licence_id, tenant_id, jurisdictions, environments, institutional_users, connected_accounts, api_requests_per_minute,
                                                 data_limits, deployment_model, support_entitlement, audit_rights)
    VALUES ('${LICENCE_A}', '${T_A}', '{ZZ}', 1, 100, 0, 10000, '{}', 'vendor_operated', 'Business hours', 'Annual audit');`);
});
afterAll(async () => { await h?.close(); });

const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const ca = () => h.staffToken('staff|commercial-e2');
const owner = () => h.token('idp|owner-a');
const audit = async (action: string) => (await h.admin.query('SELECT details FROM compliance.audit_events WHERE action = $1', [action])).rows;

describe('the price catalogue', () => {
  it('is for THYRON commercial administrators only, never customers or other staff', async () => {
    await http().get('/api/v1/global/price-catalogue').set(as(await owner())).expect(401);
    expect((await http().get('/api/v1/global/price-catalogue').set(as(await h.staffToken('staff|admin'))).expect(403)).body.code).toBe('auth.role_required');
    const list = (await http().get('/api/v1/global/price-catalogue').set(as(await ca())).expect(200)).body.data;
    expect(list[0]).toMatchObject({ version_no: 1, status: 'published', items: 43, in_force: true });
  });
  it('is revised as a draft copy and published from a date', async () => {
    const v1 = (await http().get('/api/v1/global/price-catalogue').set(as(await ca()))).body.data[0];
    const full = (await http().get(`/api/v1/global/price-catalogue/${v1.id}`).set(as(await ca())).expect(200)).body.data;
    const small = full.items.find((i: { code: string }) => i.code === 'institutional_small');
    expect(small.bands).toEqual([{ currency: 'USD', min_minor: 25000000, max_minor: 40000000, open_ended: false }]);
    expect((await http().put(`/api/v1/global/price-catalogue-items/${small.id}/bands/USD`).set(as(await ca())).send({ min_minor: 1, max_minor: 2 }).expect(409)).body.code)
      .toBe('commercial.catalogue_fixed');
    const start = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    const draft = (await http().post('/api/v1/global/price-catalogue').set(as(await ca())).send({ from_version_id: v1.id, effective_from: start, reason: 'Annual price review' })
      .expect(201)).body.data;
    expect(draft).toMatchObject({ version_no: 2, status: 'draft' });
    const item = draft.items.find((i: { code: string }) => i.code === 'institutional_small');
    const band = (await http().put(`/api/v1/global/price-catalogue-items/${item.id}/bands/EUR`).set(as(await ca())).send({ min_minor: 23000000, max_minor: 37000000 }).expect(200))
      .body.data;
    expect(band).toMatchObject({ currency: 'EUR', min_minor: 23000000 });
    const pub = (await http().post(`/api/v1/global/price-catalogue/${draft.id}/publish`).set(as(await ca())).send({ reason: 'Approved by commercial management' }).expect(200)).body.data;
    expect(pub.status).toBe('published');
    expect((await http().get(`/api/v1/global/price-catalogue/${v1.id}`).set(as(await ca()))).body.data.effective_to).toBe(start);
    expect(await audit('commercial.price_catalogue.published')).toHaveLength(1);
  });
});

describe('value lines, invoices and recognition', () => {
  let contract: string;
  let perpetual: string;
  let maintenance: string;
  it('warns outside the §4.2 guidance and keeps the line only with a justification', async () => {
    contract = (await http().post('/api/v1/global/contracts').set(as(await ca())).send({ tenant_id: T_A, reference: 'A-PERP-IT', contract_type: 'enterprise',
      approval_authority: 'commercial_and_legal', currency: 'EUR' }).expect(201)).body.data.id;
    const line = { category: 'perpetual_licence', description: 'Perpetual platform licence', currency: 'EUR', amount_minor: 200000000, equivalent_annual_subscription_minor: 30000000 };
    const check = (await http().post(`/api/v1/global/contracts/${contract}/value-lines/check`).set(as(await ca())).send(line).expect(200)).body.data;
    expect(check).toMatchObject({ guidance_warnings: ['perpetual_multiple_outside_guidance'], justification_required: true, contract_currency: 'EUR' });
    expect((await http().post(`/api/v1/global/contracts/${contract}/value-lines`).set(as(await ca())).send(line).expect(422)).body.code).toBe('commercial.justification_required');
    expect((await http().post(`/api/v1/global/contracts/${contract}/value-lines`).set(as(await ca())).send({ ...line, currency: 'USD' }).expect(422)).body.code)
      .toBe('commercial.currency_mismatch');
    const kept = (await http().post(`/api/v1/global/contracts/${contract}/value-lines`).set(as(await ca()))
      .send({ ...line, guidance_justification: 'Exclusive national rights for ten years' }).expect(201)).body.data;
    expect(kept).toMatchObject({ line_no: 1, recognition: 'on_acceptance', guidance_warnings: ['perpetual_multiple_outside_guidance'] });
    perpetual = kept.id;
    const today = new Date().toISOString().slice(0, 10);
    const end = new Date(Date.now() + 365 * 86_400_000);
    const m = (await http().post(`/api/v1/global/contracts/${contract}/value-lines`).set(as(await ca())).send({ category: 'maintenance', description: 'Maintenance, year 1',
      currency: 'EUR', amount_minor: 40000000, base_line_id: perpetual, service_start: today, service_end: end.toISOString().slice(0, 10) }).expect(201)).body.data;
    expect(m.guidance_warnings).toEqual([]);   // 20% of the perpetual fee
    maintenance = m.id;
  });
  it('invoices against a line, takes payments and credit notes, and keeps the four figures apart', async () => {
    const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    expect((await http().post('/api/v1/global/invoices').set(as(await ca())).send({ contract_id: contract, value_line_id: maintenance, amount_minor: 50000000, currency: 'EUR',
      due_at: due }).expect(422)).body.code).toBe('billing.exceeds_value_line');
    const inv = (await http().post('/api/v1/global/invoices').set(as(await ca())).send({ contract_id: contract, value_line_id: maintenance, amount_minor: 20000000, currency: 'EUR',
      due_at: due }).expect(201)).body.data;
    expect(inv).toMatchObject({ invoice_type: 'maintenance', standing: 'open', balance_minor: 20000000 });
    expect(inv.invoice_number).toMatch(/^INV-\d{6}$/);
    expect((await http().post(`/api/v1/global/invoices/${inv.id}/payments`).set(as(await ca())).send({ amount_minor: 30000000, currency: 'EUR' }).expect(422)).body.code)
      .toBe('billing.exceeds_balance');
    const paid = (await http().post(`/api/v1/global/invoices/${inv.id}/payments`).set(as(await ca())).send({ amount_minor: 15000000, currency: 'EUR', reference: 'Transfer 1' })
      .expect(201)).body.data;
    expect(paid.invoice).toMatchObject({ collected_minor: 15000000, balance_minor: 5000000 });
    const cn = (await http().post(`/api/v1/global/invoices/${inv.id}/credit-notes`).set(as(await ca())).send({ amount_minor: 5000000, currency: 'EUR', reason: 'Service credit' })
      .expect(201)).body.data;
    expect(cn.invoice).toMatchObject({ status: 'paid', standing: 'paid', balance_minor: 0 });
    expect(cn.credit_note.credit_note_number).toMatch(/^CN-\d{6}$/);
    expect((await http().post(`/api/v1/global/invoices/${inv.id}/void`).set(as(await ca())).send({ reason: 'Raised in error' }).expect(409)).body.code)
      .toBe('billing.invoice_paid_in_part');
    const f = (await http().get(`/api/v1/global/contracts/${contract}/financials`).set(as(await ca())).expect(200)).body.data;
    // A draft contract is contracted value in preparation, as the view keeps it.
    expect(f).toMatchObject({ contracted_minor: 240000000, recognised_minor: 0, invoiced_minor: 15000000, collected_minor: 15000000, outstanding_minor: 0 });
    expect(f.revenue_schedule.filter((e: { value_line_id: string }) => e.value_line_id === maintenance)).toHaveLength(12);
  });
  it('recognises revenue only when its condition holds', async () => {
    const f = (await http().get(`/api/v1/global/contracts/${contract}/financials`).set(as(await ca()))).body.data;
    const entry = f.revenue_schedule.find((e: { value_line_id: string }) => e.value_line_id === perpetual);
    expect((await http().post(`/api/v1/global/revenue-schedule/${entry.id}/recognise`).set(as(await ca())).send({}).expect(409)).body.code).toBe('billing.recognition_condition_unmet');
    await http().patch(`/api/v1/global/value-lines/${perpetual}`).set(as(await ca())).send({ delivered_on: new Date().toISOString().slice(0, 10), reason: 'Software delivered' }).expect(200);
    expect((await http().post(`/api/v1/global/revenue-schedule/${entry.id}/recognise`).set(as(await ca())).send({}).expect(200)).body.data.status).toBe('recognised');
    expect((await http().post('/api/v1/global/revenue-schedule/recognise-due').set(as(await ca())).send({}).expect(200)).body.data.entries).toBe(0);
  });
  it('records projects, managed services and their costs', async () => {
    const p = (await http().post(`/api/v1/global/contracts/${contract}/projects`).set(as(await ca())).send({ name: 'National deployment', scope: 'Design, build and go-live',
      deliverables: ['Design', 'Go-live'], change_control: 'Written change requests', currency: 'EUR' }).expect(201)).body.data;
    expect(p.status).toBe('planned');
    const s = (await http().post(`/api/v1/global/contracts/${contract}/managed-services`).set(as(await ca())).send({ service_line: 'platform_operations_24x7',
      coverage_hours: 'continuous', staffing_fte: 6, incident_volume_cap: 40, service_levels: 'P1 response within 30 minutes', currency: 'EUR',
      service_start: '2027-01-01', service_end: '2028-01-01' }).expect(201)).body.data;
    expect(s.staffing_fte).toBe(6);
    await http().post(`/api/v1/global/contracts/${contract}/costs`).set(as(await ca())).send({ project_id: p.id, category: 'staff', description: 'Design team', amount_minor: 1000000,
      currency: 'EUR', incurred_on: '2027-01-15' }).expect(201);
    expect((await http().get(`/api/v1/global/contracts/${contract}/costs`).set(as(await ca())).expect(200)).body.data).toHaveLength(1);
  });
});

describe('metrics, exposure and scenarios', () => {
  it('works the metrics out per currency, and refuses the exposure report until a reporting currency is chosen', async () => {
    const m = (await http().get('/api/v1/global/finance/metrics').set(as(await ca())).expect(200)).body.data;
    expect(m.reporting_currency).toBeNull();
    expect(m.arr.reporting.amount_minor).toBeNull();
    expect((await http().get('/api/v1/global/finance/currency-exposure').set(as(await ca())).expect(409)).body.code).toBe('finance.reporting_currency_not_set');
    await http().put('/api/v1/global/finance/settings').set(as(await ca())).send({ reporting_currency: 'USD', reason: 'Group reporting currency' }).expect(200);
    await http().post('/api/v1/global/finance/exchange-rates').set(as(await ca())).send({ base_currency: 'EUR', quote_currency: 'USD', rate: 1.1, effective_on: '2026-01-01',
      source: 'Central bank reference rate' }).expect(201);
    const x = (await http().get('/api/v1/global/finance/currency-exposure').set(as(await ca())).expect(200)).body.data;
    expect(x.reporting_currency).toBe('USD');
    expect((await http().get('/api/v1/global/finance/metrics?as_of=nope').set(as(await ca())).expect(400)).body.code).toBe('request.invalid');
  });
  it('keeps the §12 scenarios as editable inputs and works the outputs out', async () => {
    const sc = (await http().get('/api/v1/global/finance/scenarios').set(as(await ca())).expect(200)).body.data;
    const baseCase = sc.find((s: { code: string }) => s.code === 'base');
    expect(baseCase.total_revenue_minor).toBe(9_700_000_000);
    expect(baseCase.years[0].ebitda_minor).toBe(-200_000_000);
    const after = (await http().put('/api/v1/global/finance/scenarios/base/years/1').set(as(await ca())).send({ operating_expenses_minor: 300_000_000, reason: 'Leaner first year' })
      .expect(200)).body.data;
    expect(after.years[0].ebitda_minor).toBe(-100_000_000);
  });
});

describe('pilots (§14.4)', () => {
  it('records a pilot under a pilot contract and decides it against measured criteria', async () => {
    const k = (await http().post('/api/v1/global/contracts').set(as(await ca())).send({ tenant_id: T_A, reference: 'A-PILOT-IT', contract_type: 'pilot',
      approval_authority: 'commercial_management' }).expect(201)).body.data.id;
    const p = (await http().post('/api/v1/global/pilots').set(as(await ca())).send({ contract_id: k, use_cases: ['Media monitoring'], data_access_limits: 'Public sources only',
      period_start: '2027-01-01', period_end: '2027-04-01', procurement_route: 'Open tender after evaluation',
      no_commitment_statement: 'This pilot implies no commitment to a national contract' }).expect(201)).body.data;
    const c = (await http().post(`/api/v1/global/pilots/${p.id}/criteria`).set(as(await ca())).send({ criterion: 'Alert latency', measure: 'Median minutes', target: '15' })
      .expect(201)).body.data;
    const conclude = { status: 'concluded', result: 'met', evaluation_summary: 'Targets met', decision: 'end', decision_reason: 'No budget this year', reason: 'Evaluation complete' };
    expect((await http().patch(`/api/v1/global/pilots/${p.id}`).set(as(await ca())).send(conclude).expect(409)).body.code).toBe('commercial.pilot_criteria_unmeasured');
    await http().patch(`/api/v1/global/pilot-criteria/${c.id}`).set(as(await ca())).send({ measured_result: '11', met: true }).expect(200);
    const done = (await http().patch(`/api/v1/global/pilots/${p.id}`).set(as(await ca())).send(conclude).expect(200)).body.data;
    expect(done).toMatchObject({ status: 'concluded', decision: 'end', decided_by: '99999999-0000-0000-0000-000000000041' });
  });
});

describe('licence limits at the point of use, and the customer\'s view', () => {
  it('refuses an invitation past the licensed users, and warns near the limit', async () => {
    const used = Number((await h.admin.query(`SELECT commercial.usage_used($1, 'institutional_users', 'instant') AS u`, [T_A])).rows[0].u);
    await http().put(`/api/v1/global/licences/${LICENCE_A}/usage-limits/institutional_users`).set(as(await ca()))
      .send({ period: 'instant', contracted_limit: used + 1, alert_threshold_pct: 80, reason: 'Seats per the order form' }).expect(200);
    const ok = await http().post('/api/v1/memberships').set(as(await owner())).send({ email: 'seat@a.test', role_code: 'contract_manager' }).expect(201);
    expect(ok.headers['thyron-usage-warning']).toBe('institutional_users');
    const refused = await http().post('/api/v1/memberships').set(as(await owner())).send({ email: 'over@a.test', role_code: 'contract_manager' }).expect(409);
    expect(refused.body.code).toBe('commercial.licence_limit_reached');
  });
  it('shows the customer what is licensed and in use, with no prices', async () => {
    const r = (await http().get('/api/v1/commercial/capacity').set(as(await owner())).expect(200)).body.data;
    expect(r.licences[0]).toMatchObject({ id: LICENCE_A, standing: 'in_term' });
    expect(r.licences[0].terms.institutional_users).toBe(100);
    const users = r.usage.find((u: { metric: string }) => u.metric === 'institutional_users');
    expect(users).toMatchObject({ limit_reached: true, hard_limit: true });
    expect(r.api_rate).toEqual({ requests_per_minute: 10000, source: 'licence' });
    expect(JSON.stringify(r)).not.toMatch(/_minor|price|charge/);
    expect((await http().get(`/api/v1/global/tenants/${T_A}/usage`).set(as(await ca())).expect(200)).body.data.api_requests_per_minute).toBe(10000);
  });
  it('limits a customer\'s API calls to its rate, with Retry-After, and meters them', async () => {
    const b = await h.token('idp|b-user');
    let last = await http().get('/api/v1/global/countries').set(as(b));
    expect(last.headers['ratelimit-limit']).toBe('5');
    for (let i = 0; i < 6 && last.status !== 429; i += 1) last = await http().get('/api/v1/global/countries').set(as(b));
    expect(last.status).toBe(429);
    expect(last.body.code).toBe('request.rate_limited');
    expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
    // Staff are not limited by a customer's licence.
    for (let i = 0; i < 6; i += 1) await http().get('/api/v1/global/price-catalogue').set(as(await ca())).expect(200);
    await new Promise((r) => setTimeout(r, 1500));
    const metered = (await h.admin.query(`SELECT sum(quantity)::int AS n FROM commercial.usage_records WHERE tenant_id = $1 AND metric = 'api_requests'`, [T_B])).rows[0].n;
    expect(metered).toBeGreaterThanOrEqual(6);
  });
});
