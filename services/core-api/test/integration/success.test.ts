import request from 'supertest';
import { METRICS, type MetricsRegistry } from '../../src/metrics/registry';
import { startHarness, T_A, W_A1, type Harness } from './harness';

// Milestone M22, workstream E (migrations 0069-0071): the onboarding wizard's progress, a pilot measured from product data and its
// review report, the health score explained to commercial staff only, the business review, the training sandbox (example data, never
// publishing, never metered), the academy with certificates verified by their code, invoices refused without an approved country
// configuration, and the customer's billing view.
let h: Harness;
const http = () => request(h.app.getHttpServer());
const as = (t: string, ws?: string | null) => ({ Authorization: `Bearer ${t}`, ...(ws ? { 'X-Workspace-Id': ws } : {}) });
const owner = () => h.token('idp|owner-a');
const creator = () => h.token('idp|author');
const ca = () => h.staffToken('staff|success-recorder');
const ca2 = () => h.staffToken('staff|success-approver');
const ORG_A = 'a0000000-0000-0000-0000-0000000000a1';
const PILOT = 'a0000000-0000-0000-0000-00000022e0d1';
const audit = async (action: string) => (await h.admin.query('SELECT details FROM compliance.audit_events WHERE action = $1', [action])).rows;

async function switches(on: Record<string, boolean>) {
  await h.admin.query(`SELECT set_config('app.change_reason', 'M22 integration test', false)`);
  await h.admin.query(`UPDATE national.environments SET configuration = configuration || jsonb_build_object('feature_switches', $1::jsonb)
    WHERE id = 'e0000000-0000-0000-0000-000000000001'`, [JSON.stringify(on)]);
}

beforeAll(async () => {
  h = await startHarness({ staff: true, env: { API_USAGE_FLUSH_MS: '1000', API_RATE_LIMIT_CACHE_SECONDS: '0' } });
  await h.admin.query(`
    INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
      ('99999999-0000-0000-0000-0000000022e1', 'staff|success-recorder', 'Success recorder', 'human', 'commercial_admin', 'active'),
      ('99999999-0000-0000-0000-0000000022e2', 'staff|success-approver', 'Success approver', 'human', 'commercial_admin', 'active');
    INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, approval_authority, currency)
      VALUES ('a0000000-0000-0000-0000-00000022e0c1', '${T_A}', 'A-PILOT-M22', 'pilot', 'commercial_management', 'USD');
    INSERT INTO commercial.pilots (id, tenant_id, contract_id, use_cases, data_access_limits, modules, period_start, period_end, procurement_route, no_commitment_statement)
      VALUES ('${PILOT}', '${T_A}', 'a0000000-0000-0000-0000-00000022e0c1', '{Media monitoring}', 'Public sources only', '{media_monitoring}', current_date - 10,
              current_date + 80, 'Open tender after evaluation', 'This pilot implies no commitment');
    SELECT set_config('app.tenant_id', '${T_A}', false), set_config('app.workspace_id', 'a0000000-0000-0000-0000-00000000a002', false);
    INSERT INTO intelligence.alerts (tenant_id, workspace_id, module_code, severity, title, generated_by, created_at, triaged_at, status)
    SELECT '${T_A}', 'a0000000-0000-0000-0000-00000000a002', 'media_monitoring', 'low', 'M22 alert ' || g, 'rule', now() - interval '2 days', now() - interval '1 day', 'acknowledged'
      FROM generate_series(1, 3) g;
    SELECT set_config('app.tenant_id', '', false), set_config('app.workspace_id', '', false);`);
});
afterAll(async () => { await h?.close(); });

describe('the onboarding wizard', () => {
  it('shows five steps from the records, resumes at the first open one the caller may do, and lets the owner skip one', async () => {
    const r = (await http().get('/api/v1/onboarding').set(as(await owner())).expect(200)).body.data;
    expect(r.steps.map((s: { code: string }) => s.code)).toEqual(['organisation', 'people', 'accounts', 'sources', 'alert_rule']);
    expect(r.steps.find((s: { code: string }) => s.code === 'organisation')).toMatchObject({ done: true, allowed: true });
    expect(r.steps.find((s: { code: string }) => s.code === 'alert_rule')).toMatchObject({ allowed: true, href: '/search' });   // the roles createSavedSearch allows
    const skipped = (await http().put('/api/v1/onboarding/skips/sources').set(as(await owner())).expect(200)).body.data;
    expect(skipped.steps.find((s: { code: string }) => s.code === 'sources')).toMatchObject({ skipped: true });
    expect((await http().put('/api/v1/onboarding/skips/sources').set(as(await creator(), W_A1)).expect(403)).body.code).toBe('auth.role_required');
    const viewer = (await http().get('/api/v1/onboarding').set(as(await creator(), W_A1)).expect(200)).body.data;
    expect(viewer.can_skip).toBe(false);
    expect(viewer.steps.filter((s: { allowed: boolean }) => s.allowed).map((s: { code: string }) => s.code)).toEqual(['alert_rule']);
    await http().delete('/api/v1/onboarding/skips/sources').set(as(await owner())).expect(200);
    expect(await audit('organisation.onboarding.step_skipped')).toEqual([{ details: { step: 'sources' } }]);
  });
});

describe('a guided pilot', () => {
  it('criteria with a metric, owner and due date are measured from product data, seen by the customer and reported', async () => {
    const c = (await http().post(`/api/v1/global/pilots/${PILOT}/criteria`).set(as(await ca())).send({ criterion: 'Alerts are triaged', measure: 'Alerts triaged in the pilot',
      target: 'At least 2', metric: 'alerts_triaged', target_value: 2, owner_party: 'customer', owner_name: 'Head of communications', due_on: new Date().toISOString().slice(0, 10) })
      .expect(201)).body.data;
    expect(c).toMatchObject({ metric: 'alerts_triaged', target_value: 2, owner_party: 'customer', measured_from: null });
    expect((await http().post(`/api/v1/global/pilots/${PILOT}/criteria`).set(as(await ca())).send({ criterion: 'x', measure: 'yy', target: 'z', metric: 'alerts_triaged' })
      .expect(400)).body.code).toBe('request.invalid');
    const m = (await http().post(`/api/v1/global/pilots/${PILOT}/measure`).set(as(await ca())).expect(201)).body.data;
    expect(m.criteria_measured).toBe(1);
    expect(m.criteria[0]).toMatchObject({ met: true, measured_value: 3, measured_from: 'product_data' });
    // Typing a product-data result by hand is refused.
    expect((await http().patch(`/api/v1/global/pilot-criteria/${c.id}`).set(as(await ca())).send({ measured_result: 'typed', met: false })).status).toBe(409);

    const mine = (await http().get('/api/v1/commercial/pilots').set(as(await owner())).expect(200)).body.data;
    expect(mine).toHaveLength(1);
    expect(mine[0].summary).toEqual({ total: 1, measured: 1, met: 1 });
    expect(mine[0]).not.toHaveProperty('procurement_route');
    expect(mine[0]).not.toHaveProperty('decision_reason');
    await http().get('/api/v1/commercial/pilots').set(as(await creator(), W_A1)).expect(403);
    const pdf = await http().get(`/api/v1/commercial/pilots/${PILOT}/report`).set(as(await owner())).buffer(true).parse((res, cb) => {
      const b: Buffer[] = []; res.on('data', (d: Buffer) => b.push(d)); res.on('end', () => cb(null, Buffer.concat(b)));
    }).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 8).toString()).toBe('%PDF-1.7');
    expect((pdf.body as Buffer).toString('latin1')).toContain('from product data');
    await http().get(`/api/v1/global/pilots/${PILOT}/report`).set(as(await ca())).expect(200);
  });
});

describe('the health score and insights (commercial staff only)', () => {
  it('explains each component, refuses other staff and every customer, and is audited', async () => {
    const r = (await http().get(`/api/v1/global/tenants/${T_A}/health`).set(as(await ca())).expect(200)).body.data;
    expect(r.components.map((c: { code: string }) => c.code)).toEqual(['adoption', 'usage', 'issues', 'renewal']);
    for (const c of r.components) expect(c.explanation.length).toBeGreaterThan(30);
    expect(r.explanation).toContain('healthy at 70');
    await http().get(`/api/v1/global/tenants/${T_A}/health`).set(as(await h.staffToken('staff|operator'))).expect(403);
    expect((await http().get(`/api/v1/global/tenants/${T_A}/health`).set(as(await owner()))).status).toBeGreaterThanOrEqual(401);
    const ins = (await http().get('/api/v1/global/renewal-insights').set(as(await ca())).expect(200)).body.data;
    expect(ins.find((x: { tenant_id: string }) => x.tenant_id === T_A)).toMatchObject({ renewal_due: false, health_band: r.band });
    expect(await audit('commercial.customer_health.read')).toHaveLength(1);
  });
});

describe('the business review', () => {
  it('comes from the customer\'s own records, with no benchmark, as JSON and PDF', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 89 * 86_400_000).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const r = (await http().get(`/api/v1/commercial/business-review?from=${from}&to=${tomorrow}`).set(as(await owner())).expect(200)).body.data;
    expect(r.benchmarks).toBeNull();
    expect(Number(r.totals.alerts_triaged)).toBe(3);
    expect(r.previous_period.totals).toBeDefined();
    await http().get('/api/v1/commercial/business-review').set(as(await owner())).expect(400);
    await http().get(`/api/v1/commercial/business-review/pdf?from=${from}&to=${tomorrow}`).set(as(await owner())).expect(200).expect('content-type', 'application/pdf');
    const staff = (await http().get(`/api/v1/global/tenants/${T_A}/business-review?from=${from}&to=${tomorrow}`).set(as(await ca())).expect(200)).body.data;
    expect(staff.totals).toEqual(r.totals);
    expect(today).toBeTruthy();
  });
});

describe('the training sandbox', () => {
  it('is off until the country switches it on', async () => {
    expect((await http().post('/api/v1/sandbox').set(as(await owner())).send({ organisation_id: ORG_A, language: 'fr', time_zone: 'Europe/Paris' }).expect(409)).body.code)
      .toBe('sandbox.not_enabled');
  });

  let ws: string;
  it('opens with labelled example data in the trainer\'s language and time zone; no language is assumed', async () => {
    await switches({ training_sandbox: true, training_academy: true });
    await http().post('/api/v1/sandbox').set(as(await owner())).send({ organisation_id: ORG_A, time_zone: 'Europe/Paris' }).expect(400);
    expect((await http().post('/api/v1/sandbox').set(as(await owner())).send({ organisation_id: ORG_A, language: 'fr', time_zone: 'Nowhere/Atlantis' }).expect(422)).body.code)
      .toBe('sandbox.time_zone_required');
    expect((await http().post('/api/v1/sandbox').set(as(await owner())).send({ organisation_id: ORG_A, language: 'de', time_zone: 'Europe/Berlin' }).expect(422)).body.code)
      .toBe('sandbox.language_unsupported');
    const s = (await http().post('/api/v1/sandbox').set(as(await owner())).send({ organisation_id: ORG_A, language: 'fr', time_zone: 'Europe/Paris', seed: 5 }).expect(201)).body.data;
    expect(s.sandbox).toMatchObject({ language: 'fr', time_zone: 'Europe/Paris', generation: 1, example_data: true });
    expect(s.sandbox.dataset_summary).toMatchObject({ sources: 4, alerts: 5, content: 3 });
    ws = s.sandbox.workspace_id;
    const titles = (await h.admin.query(`SELECT a.title FROM intelligence.alerts a WHERE a.workspace_id = $1`, [ws])).rows.map((r) => r.title as string);
    expect(titles.length).toBe(5);
    for (const t of titles) expect(t.startsWith('Données d\'exemple :')).toBe(true);
  });

  it('never publishes: a publication is simulated, no job, no usage, and its requests are not metered', async () => {
    const asset = (await h.admin.query(`SELECT record_id FROM organisation.sandbox_records WHERE table_name = 'content.assets' AND workspace_id = $1 LIMIT 1`, [ws])).rows[0].record_id;
    const usage = async () => Number((await h.admin.query(`SELECT COALESCE(sum(quantity), 0) AS n FROM commercial.usage_records WHERE tenant_id = $1 AND metric = 'api_requests'`, [T_A])).rows[0].n);
    const flushed = () => new Promise((r) => setTimeout(r, 1600));   // the meter writes every second
    await flushed();
    const before = await usage();
    const sim = (await http().post('/api/v1/sandbox/simulations').set(as(await owner(), ws)).send({ asset_id: asset }).expect(201)).body.data;
    expect(sim).toMatchObject({ simulated: true, published: false });
    expect(sim.simulated_post).toMatch(/^sim-[0-9a-f]{16}$/);
    for (let i = 0; i < 3; i++) await http().get('/api/v1/sandbox').set(as(await owner(), ws)).expect(200);
    await flushed();
    expect(await usage()).toBe(before);
    expect(Number((await h.admin.query('SELECT count(*) AS n FROM publishing.jobs WHERE workspace_id = $1', [ws])).rows[0].n)).toBe(0);
    // The same requests in a real workspace are metered.
    await http().get('/api/v1/sandbox').set(as(await owner(), W_A1)).expect(200);
    await flushed();
    expect(await usage()).toBeGreaterThan(before);
  });

  it('is left out of the measurements and resets to a fresh workspace, keeping the old one archived', async () => {
    await h.admin.query(`SELECT set_config('app.tenant_id', $1, false), set_config('app.workspace_id', $2, false)`, [T_A, ws]);
    await h.admin.query(`UPDATE intelligence.alerts SET triaged_at = now(), status = 'acknowledged' WHERE workspace_id = $1`, [ws]);
    await h.admin.query(`SELECT set_config('app.tenant_id', '', false), set_config('app.workspace_id', '', false)`);
    const from = new Date(Date.now() - 89 * 86_400_000).toISOString().slice(0, 10), to = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    expect(Number((await http().get(`/api/v1/commercial/business-review?from=${from}&to=${to}`).set(as(await owner())).expect(200)).body.data.totals.alerts_triaged)).toBe(3);
    await http().post('/api/v1/sandbox/reset').set(as(await owner())).send({ reason: 'x' }).expect(400);
    const r = (await http().post('/api/v1/sandbox/reset').set(as(await owner())).send({ reason: 'New training group', language: 'ar', time_zone: 'Asia/Dubai' }).expect(200)).body.data;
    expect(r.sandbox).toMatchObject({ generation: 2, language: 'ar', time_zone: 'Asia/Dubai' });
    expect(r.sandbox.workspace_id).not.toBe(ws);
    expect((await h.admin.query('SELECT status FROM organisation.workspaces WHERE id = $1', [ws])).rows[0].status).toBe('archived');
    expect(await audit('organisation.sandbox.reset')).toHaveLength(1);
  });
});

describe('the academy', () => {
  let code: string;
  it('a learner completes the course, passes the quiz and gets a certificate', async () => {
    const list = (await http().get('/api/v1/academy/courses').set(as(await creator(), W_A1)).expect(200)).body.data;
    expect(list.enabled).toBe(true);
    const en = list.courses.find((c: { language: string }) => c.language === 'en');
    expect(en.languages_in_review).toEqual(['ar', 'fr']);
    const course = (await http().get(`/api/v1/academy/courses/${en.version_id}`).set(as(await creator(), W_A1)).expect(200)).body.data;
    expect(JSON.stringify(course.quiz)).not.toContain('answer');
    const fail = (await http().post(`/api/v1/academy/courses/${en.version_id}/quiz`).set(as(await creator(), W_A1)).send({ answers: { q1: 1 } })).status;
    expect(fail).toBe(409);   // start the course first
    await http().put(`/api/v1/academy/courses/${en.version_id}/progress`).set(as(await creator(), W_A1))
      .send({ completed_lessons: course.lessons.map((l: { id: string }) => l.id) }).expect(200);
    const r = (await http().post(`/api/v1/academy/courses/${en.version_id}/quiz`).set(as(await creator(), W_A1))
      .send({ answers: { q1: 1, q2: 0, q3: 1, q4: 1, q5: 0 } }).expect(200)).body.data;
    expect(r).toMatchObject({ passed: true, score_pct: 100 });
    code = r.verification_code;
    const certs = (await http().get('/api/v1/academy/certificates').set(as(await creator(), W_A1)).expect(200)).body.data;
    expect(certs[0]).toMatchObject({ verification_code: code, holder_name: 'Author A' });
    await http().get(`/api/v1/academy/certificates/${certs[0].id}/pdf`).set(as(await creator(), W_A1)).expect(200).expect('content-type', 'application/pdf');
    // Someone else cannot download it.
    await http().get(`/api/v1/academy/certificates/${certs[0].id}/pdf`).set(as(await owner())).expect(404);
  });

  it('anyone with the code verifies the certificate; an unknown code verifies nothing', async () => {
    const v = (await http().get(`/api/v1/academy/certificate-verification/${code}`).expect(200)).body.data;
    expect(v).toMatchObject({ valid: true, holder_name: 'Author A', course_title: 'Getting started with THYRON', track: 'customer' });
    await http().get('/api/v1/academy/certificate-verification/THY-AAAA-BBBB-CCCC').expect(404);
    await http().get('/api/v1/academy/certificate-verification/not-a-code').expect(404);
  });

  it('the partner track is off unless the deployment switches it on', async () => {
    await http().get('/api/v1/partner-portal/academy').expect(404);
  });
});

describe('invoices per country and the billing view', () => {
  const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  it('a country configuration is recorded as a draft and approved by another person naming counsel and an accountant', async () => {
    const d = (await http().post('/api/v1/global/invoice-country-configs').set(as(await ca())).send({ country_code: 'QQ', legal_entity: { name: 'THYRON Q (test)' },
      tax_rules: [{ code: 'vat', label: 'VAT', rate_pct: 10, applies_to: ['licence'] }], invoice_language: 'en', currencies: ['USD'], number_prefix: 'QQ-INV' }).expect(201)).body.data;
    expect(d).toMatchObject({ status: 'draft', version: 1 });
    await http().post(`/api/v1/global/invoice-country-configs/${d.id}/approval`).set(as(await ca()))
      .send({ counsel_confirmed_by: 'Counsel', accountant_confirmed_by: 'Accountant' }).expect(422);
    const a = (await http().post(`/api/v1/global/invoice-country-configs/${d.id}/approval`).set(as(await ca2()))
      .send({ counsel_confirmed_by: 'Counsel', accountant_confirmed_by: 'Accountant' }).expect(201)).body.data;
    expect(a).toMatchObject({ status: 'approved', counsel_confirmed_by: 'Counsel' });
    const all = (await http().get('/api/v1/global/invoice-country-configs').set(as(await ca())).expect(200)).body.data;
    expect(all.find((x: { country_code: string }) => x.country_code === 'UG')).toMatchObject({ status: 'draft' });
  });

  it('an invoice is refused where the country has no approved configuration, and the failure is counted', async () => {
    // A country with no invoicing configuration (inserted without its activation rules, as the database tests do).
    await h.admin.query(`
      SET session_replication_role = replica;
      INSERT INTO global.countries (id, iso_code, name, status) VALUES ('c0000000-0000-0000-0000-0000000022e1', 'YY', 'Elsewhere', 'supported');
      INSERT INTO national.environments (id, country_id, name, default_language, status) VALUES
        ('e0000000-0000-0000-0000-0000000022e1', 'c0000000-0000-0000-0000-0000000022e1', 'Elsewhere national', 'en', 'active');
      INSERT INTO organisation.tenants (id, national_environment_id, tenant_type, edition, legal_name, status) VALUES
        ('d2200000-0000-0000-0000-000000000000', 'e0000000-0000-0000-0000-0000000022e1', 'enterprise', 'enterprise', 'Company Y', 'active');
      INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, approval_authority, currency, edition)
        VALUES ('d2200000-0000-0000-0000-0000000000c1', 'd2200000-0000-0000-0000-000000000000', 'Y-M22', 'enterprise', 'commercial_management', 'USD', 'enterprise');
      SET session_replication_role = origin;`);
    const r = await http().post('/api/v1/global/invoices').set(as(await ca())).send({ contract_id: 'd2200000-0000-0000-0000-0000000000c1', invoice_type: 'licence',
      amount_minor: 1000, currency: 'USD', due_at: due });
    expect(r.body.code).toBe('billing.country_config_required');
    const metrics = (h.app.get(METRICS) as MetricsRegistry).render();
    expect(metrics).toMatch(/thyron_invoice_generation_failures_total\{reason="country_config_missing"\} 1/);
  });

  it('the customer\'s owner and contract managers see their invoices, payments and statement, and nobody else does', async () => {
    const inv = (await http().post('/api/v1/global/invoices').set(as(await ca())).send({ contract_id: 'a0000000-0000-0000-0000-0000000c0001', invoice_type: 'licence',
      amount_minor: 250000, currency: 'USD', due_at: due }).expect(201)).body.data;
    expect(inv.invoice_number).toMatch(/^INV-\d{6}$/);
    await http().post(`/api/v1/global/invoices/${inv.id}/payments`).set(as(await ca())).send({ amount_minor: 100000, currency: 'USD', reference: 'Transfer M22' }).expect(201);
    const list = (await http().get('/api/v1/billing/invoices').set(as(await owner())).expect(200)).body.data;
    expect(list.find((x: { id: string }) => x.id === inv.id)).toMatchObject({ balance_minor: 150000, country_code: 'ZZ' });
    await http().get('/api/v1/billing/invoices').set(as(await creator(), W_A1)).expect(403);
    const pays = (await http().get('/api/v1/billing/payments').set(as(await owner())).expect(200)).body.data;
    expect(pays.payments[0]).toMatchObject({ invoice_id: inv.id, amount_minor: 100000 });
    expect(JSON.stringify(pays)).not.toContain('recorded_by');
    const from = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), to = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const st = (await http().get(`/api/v1/billing/statement?from=${from}&to=${to}`).set(as(await owner())).expect(200)).body.data;
    expect(st.totals_by_currency.USD).toMatchObject({ balance_minor: 150000 });
    const pdf = await http().get(`/api/v1/billing/invoices/${inv.id}/pdf`).set(as(await owner())).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    await http().get(`/api/v1/billing/statement/pdf?from=${from}&to=${to}`).set(as(await owner())).expect(200);
    await http().get(`/api/v1/global/invoices/${inv.id}/pdf`).set(as(await ca())).expect(200);
    const b = await h.token('idp|b-user');
    expect((await http().get(`/api/v1/billing/invoices/${inv.id}/pdf`).set(as(b))).status).toBe(403);
  });
});

describe('the environment\'s locale (launch rehearsal CFG-07, client portal gap G-1)', () => {
  it('every member reads its environment\'s languages, time zones and currency, and nothing else of it', async () => {
    await h.admin.query(`SELECT set_config('app.change_reason', 'G-1 integration test', false)`);
    await h.admin.query(`UPDATE national.environments SET additional_languages = '{fr}', time_zones = '{Pacific/Chatham,Pacific/Auckland}'
      WHERE id = 'e0000000-0000-0000-0000-000000000001'`);
    const want = { default_language: 'en', additional_languages: ['fr'], time_zones: ['Pacific/Chatham', 'Pacific/Auckland'], currency: 'USD' };
    expect((await http().get('/api/v1/organisation/locale').set(as(await owner())).expect(200)).body.data).toEqual(want);
    // A member with a role in one workspace only reads the same.
    expect((await http().get('/api/v1/organisation/locale').set(as(await creator(), W_A1)).expect(200)).body.data).toEqual(want);
    await http().get('/api/v1/organisation/locale').expect(401);
  });
});
