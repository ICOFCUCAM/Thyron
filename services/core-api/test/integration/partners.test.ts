import request from 'supertest';
import { PartnerExpiryRunner } from '../../src/global/partner-expiry.runner';
import { METRICS } from '../../src/metrics/registry';
import { startHarness, T_A, type Harness } from './harness';

// Milestone M15: the certified-partner programme and in-country support (migration 0030).
let h: Harness;
const COUNTRY = 'c0000000-0000-0000-0000-000000000001';
const ENV = 'e0000000-0000-0000-0000-000000000001';
const OTHER_COUNTRY = 'c0000000-0000-0000-0000-000000003101';
const OTHER_ENV = 'e0000000-0000-0000-0000-000000003101';

beforeAll(async () => {
  h = await startHarness({ staff: true, worker: true, partnerExpiry: true });
  await h.admin.query(`
    INSERT INTO global.countries (id, iso_code, name, status) VALUES ('${OTHER_COUNTRY}', 'QP', 'Qpland', 'supported');
    INSERT INTO national.environments (id, country_id, name, default_language, default_currency, status)
      VALUES ('${OTHER_ENV}', '${OTHER_COUNTRY}', 'Qpland national', 'en', 'EUR', 'pending');
    INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status, environment_id) VALUES
      ('99999999-0000-0000-0000-000000003101', 'staff|super-b', 'Super B', 'human', 'platform_super_admin', 'active', NULL),
      ('99999999-0000-0000-0000-000000003102', 'staff|commercial-m15', 'Commercial', 'human', 'commercial_admin', 'active', NULL),
      ('99999999-0000-0000-0000-000000003103', 'staff|national-zz', 'National ZZ', 'human', 'national_admin', 'active', '${ENV}'),
      ('99999999-0000-0000-0000-000000003104', 'staff|national-qp', 'National QP', 'human', 'national_admin', 'active', '${OTHER_ENV}');`);
});
afterAll(async () => { await h?.close(); });

const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const superA = () => h.staffToken('staff|admin');
const superB = () => h.staffToken('staff|super-b');
const operator = () => h.staffToken('staff|operator');
const commercial = () => h.staffToken('staff|commercial-m15');
const nationalZz = () => h.staffToken('staff|national-zz');
const nationalQp = () => h.staffToken('staff|national-qp');
const events = async (type: string) => (await h.admin.query('SELECT tenant_id, actor_type, payload FROM events.outbox WHERE event_type = $1 ORDER BY occurred_at, id', [type])).rows;
const audit = async (action: string) => (await h.admin.query('SELECT tenant_id, actor_type, actor_id, details FROM compliance.audit_events WHERE action = $1 ORDER BY id', [action])).rows;
const day = (offset: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };

describe('the partner registry', () => {
  let partner: string;
  let engineer: string;
  let orgSupport: string;
  let engSupport: string;
  let arrangement: string;

  it('only super administrators register partners; customers are refused and operators read only', async () => {
    const body = { code: 'acme-integration', legal_name: 'Acme Integration Ltd', headquarters_country_id: COUNTRY, contact_reference: 'support@acme.example' };
    await http().post('/api/v1/global/partners').set(as(await h.token('idp|owner-a'))).send(body).expect(401);
    expect((await http().post('/api/v1/global/partners').set(as(await operator())).send(body).expect(403)).body.code).toBe('auth.role_required');
    expect((await http().post('/api/v1/global/partners').set(as(await commercial())).send(body).expect(403)).body.code).toBe('auth.role_required');
    expect((await http().post('/api/v1/global/partners').set(as(await superA())).send({ ...body, status: 'active' }).expect(400)).body.code).toBe('request.invalid');
    const res = await http().post('/api/v1/global/partners').set(as(await superA())).send(body).expect(201);
    partner = res.body.data.id;
    expect(res.headers.location).toBe(`/api/v1/global/partners/${partner}`);
    expect(res.body.data).toMatchObject({ code: 'acme-integration', status: 'onboarding', commercial_terms_status: 'none', countries: [] });
    expect((await http().post('/api/v1/global/partners').set(as(await superA())).send(body).expect(409)).body.code).toBe('request.conflict');
    expect((await events('partner.registered'))[0]).toMatchObject({ tenant_id: null, payload: { partner_id: partner, code: 'acme-integration' } });
    expect((await audit('global.partner.registered'))[0]).toMatchObject({ tenant_id: null, actor_type: 'user', actor_id: '99999999-0000-0000-0000-000000000001' });
    const list = await http().get('/api/v1/global/partners').set(as(await operator())).expect(200);
    expect(list.body.data.map((p: { id: string }) => p.id)).toContain(partner);
  });

  it('a partner is activated only once its agreement is signed and it serves a country', async () => {
    expect((await http().patch(`/api/v1/global/partners/${partner}`).set(as(await superA())).send({ status: 'active', reason: 'Onboarding complete' }).expect(409)).body.code)
      .toBe('partner.agreement_required');
    // The commercial administrator records the agreement: a reference, never prices.
    await http().put(`/api/v1/global/partners/${partner}/agreement`).set(as(await superA()))
      .send({ agreement_reference: 'PA-2026-001', commercial_terms_status: 'signed', reason: 'Partner agreement signed' }).expect(403);
    expect((await http().put(`/api/v1/global/partners/${partner}/agreement`).set(as(await commercial()))
      .send({ agreement_reference: 'PA-2026-001', commercial_terms_status: 'signed', reason: 'Partner agreement signed', price: 10 }).expect(400)).body.code).toBe('request.invalid');
    const signed = await http().put(`/api/v1/global/partners/${partner}/agreement`).set(as(await commercial()))
      .send({ agreement_reference: 'PA-2026-001', commercial_terms_status: 'signed', reason: 'Partner agreement signed' }).expect(200);
    expect(signed.body.data).toMatchObject({ agreement_reference: 'PA-2026-001', commercial_terms_status: 'signed' });
    expect((await http().patch(`/api/v1/global/partners/${partner}`).set(as(await superA())).send({ status: 'active', reason: 'Onboarding complete' }).expect(409)).body.code)
      .toBe('partner.no_country');
    const country = await http().put(`/api/v1/global/partners/${partner}/countries/${COUNTRY}`).set(as(await superA())).send({ status: 'active' }).expect(200);
    expect(country.body.data).toMatchObject({ partner_id: partner, country_id: COUNTRY, status: 'active' });
    const active = await http().patch(`/api/v1/global/partners/${partner}`).set(as(await superA())).send({ status: 'active', reason: 'Onboarding complete' }).expect(200);
    expect(active.body.data).toMatchObject({ status: 'active', countries: [{ country_id: COUNTRY, status: 'active' }] });
    expect((await events('partner.status_changed'))[0].payload).toMatchObject({ partner_id: partner, from: 'onboarding', to: 'active' });
    // A change without a reason is refused by the API before the database sees it.
    await http().patch(`/api/v1/global/partners/${partner}`).set(as(await superA())).send({ legal_name: 'Acme' }).expect(400);
  });

  it('engineers are enrolled by name and the partner\'s staff reference', async () => {
    const res = await http().post(`/api/v1/global/partners/${partner}/engineers`).set(as(await superA()))
      .send({ display_name: 'A. Engineer', partner_staff_reference: 'ACME-0001' }).expect(201);
    engineer = res.body.data.id;
    expect(res.body.data).toMatchObject({ partner_id: partner, status: 'active' });
    const list = await http().get(`/api/v1/global/partners/${partner}/engineers`).set(as(await operator())).expect(200);
    expect(list.body.data).toHaveLength(1);
  });

  it('certifications follow the two-person rule', async () => {
    const terms = { scope: 'support', level: 'professional', support_tiers: ['standard', 'extended_hours'], valid_from: day(-10), expires_on: day(20),
      evidence_reference: 'cert://acme/support/2026', issuer: 'THYRON Partner Assurance', reason: 'Support assessment passed' };
    expect((await http().post('/api/v1/global/partner-certifications').set(as(await operator())).send({ partner_id: partner, ...terms }).expect(403)).body.code)
      .toBe('auth.role_required');
    expect((await http().post('/api/v1/global/partner-certifications').set(as(await superA()))
      .send({ partner_id: partner, ...terms, expires_on: day(2000) }).expect(409)).body.code).toBe('rule.violated');
    const org = await http().post('/api/v1/global/partner-certifications').set(as(await superA())).send({ partner_id: partner, ...terms }).expect(201);
    orgSupport = org.body.data.id;
    expect(org.body.data).toMatchObject({ status: 'pending', engineer_id: null, scope: 'support', level: 'professional' });
    expect((await http().post(`/api/v1/global/partner-certifications/${orgSupport}/issue`).set(as(await superA())).send({ reason: 'Issue it' }).expect(409)).body.code)
      .toBe('partner.second_person_required');
    const issued = await http().post(`/api/v1/global/partner-certifications/${orgSupport}/issue`).set(as(await superB())).send({ reason: 'Assessment reviewed' }).expect(200);
    expect(issued.body.data).toMatchObject({ status: 'active', issued_by: '99999999-0000-0000-0000-000000003101' });
    expect((await events('partner.certification.issued'))[0].payload).toMatchObject({ certification_id: orgSupport, from: 'pending', to: 'active' });
    const eng = await http().post('/api/v1/global/partner-certifications').set(as(await superA()))
      .send({ partner_id: partner, engineer_id: engineer, ...terms, evidence_reference: 'cert://acme/eng-0001/support' }).expect(201);
    engSupport = eng.body.data.id;
    await http().post(`/api/v1/global/partner-certifications/${engSupport}/issue`).set(as(await superB())).send({ reason: 'Engineer assessed' }).expect(200);
    // Issuing again is refused: it is no longer pending.
    expect((await http().post(`/api/v1/global/partner-certifications/${engSupport}/issue`).set(as(await superB())).send({ reason: 'Again please' }).expect(409)).body.code)
      .toBe('partner.invalid_transition');
  });

  it('assigns only a certified partner, for a tier its certification covers', async () => {
    const body = { partner_id: partner, environment_id: ENV, tenant_id: T_A, scopes: ['support'], support_tier: 'platform_24x7', starts_on: day(0),
      agreement_reference: 'SA-2026-014', reason: 'In-country support for the ministry' };
    await http().post('/api/v1/global/support-arrangements').set(as(await superA())).send(body).expect(403);
    expect((await http().post('/api/v1/global/support-arrangements').set(as(await commercial())).send(body).expect(409)).body.code).toBe('partner.not_certified');
    expect((await http().post('/api/v1/global/support-arrangements').set(as(await commercial())).send({ ...body, environment_id: OTHER_ENV, tenant_id: undefined,
      support_tier: 'standard' }).expect(409)).body.code).toBe('partner.country_not_served');
    const res = await http().post('/api/v1/global/support-arrangements').set(as(await commercial())).send({ ...body, support_tier: 'extended_hours' }).expect(201);
    arrangement = res.body.data.id;
    expect(res.body.data).toMatchObject({ status: 'planned', tenant_id: T_A, scopes: ['support'], support_tier: 'extended_hours', cover_gaps: [] });
    const live = await http().patch(`/api/v1/global/support-arrangements/${arrangement}`).set(as(await commercial())).send({ status: 'active', reason: 'Support starts' }).expect(200);
    expect(live.body.data.status).toBe('active');
    expect((await events('partner.support.arranged'))[0]).toMatchObject({ tenant_id: null, payload: { arrangement_id: arrangement, tenant_id: T_A } });
    expect((await events('partner.support.status_changed'))[0].payload).toMatchObject({ from: 'planned', to: 'active' });
  });

  it('national administrators see only partners serving their country and arrangements in their environment', async () => {
    const zz = await http().get('/api/v1/global/support-arrangements').set(as(await nationalZz())).expect(200);
    expect(zz.body.data.map((a: { id: string }) => a.id)).toEqual([arrangement]);
    await http().get(`/api/v1/global/partners/${partner}`).set(as(await nationalZz())).expect(200);
    await http().get(`/api/v1/global/partners/${partner}`).set(as(await nationalQp())).expect(404);
    expect((await http().get('/api/v1/global/support-arrangements').set(as(await nationalQp())).expect(200)).body.data).toEqual([]);
    await http().patch(`/api/v1/global/support-arrangements/${arrangement}`).set(as(await nationalZz())).send({ status: 'suspended', reason: 'Not mine to do' }).expect(403);
  });

  it('a suspended certification refuses new assignments and flags the live arrangement; another person reinstates it', async () => {
    await http().post(`/api/v1/global/partner-certifications/${orgSupport}/suspend`).set(as(await superA())).send({ reason: 'Audit finding open' }).expect(200);
    const flagged = await http().get(`/api/v1/global/support-arrangements/${arrangement}`).set(as(await commercial())).expect(200);
    expect(flagged.body.data.cover_gaps).toEqual(['support']);
    const lapsed = await http().get('/api/v1/global/support-arrangements?coverage=lapsed').set(as(await operator())).expect(200);
    expect(lapsed.body.data.map((a: { id: string }) => a.id)).toEqual([arrangement]);
    expect((await http().post('/api/v1/global/support-arrangements').set(as(await commercial())).send({ partner_id: partner, environment_id: ENV, scopes: ['support'],
      support_tier: 'standard', starts_on: day(0), reason: 'Second environment cover' }).expect(409)).body.code).toBe('partner.not_certified');
    expect((await http().post(`/api/v1/global/partner-certifications/${orgSupport}/reinstate`).set(as(await superA())).send({ reason: 'Finding closed' }).expect(409)).body.code)
      .toBe('partner.second_person_required');
    await http().post(`/api/v1/global/partner-certifications/${orgSupport}/reinstate`).set(as(await superB())).send({ reason: 'Finding closed' }).expect(200);
    expect((await http().get(`/api/v1/global/support-arrangements/${arrangement}`).set(as(await commercial())).expect(200)).body.data.cover_gaps).toEqual([]);
  });

  it('the expiry query lists certifications expiring soon, with the live arrangements they support', async () => {
    await http().get('/api/v1/global/partner-certification-expiry').set(as(await operator())).expect(400);
    const res = await http().get('/api/v1/global/partner-certification-expiry?within_days=30').set(as(await operator())).expect(200);
    expect(res.body.data.within_days).toBe(30);
    expect(res.body.data.items.map((c: { id: string }) => c.id).sort()).toEqual([orgSupport, engSupport].sort());
    expect(res.body.data.items[0]).toMatchObject({ past_expiry: false, live_arrangements: 1 });
    expect((await http().get('/api/v1/global/partner-certification-expiry?within_days=5').set(as(await operator())).expect(200)).body.data.items).toEqual([]);
  });

  it('the control plane announces certifications expiring within the notice period, once, and expires those past their date', async () => {
    const runner = h.app.get(PartnerExpiryRunner);
    expect(runner.enabled).toBe(true);
    // Another region holding the check: this one waits its turn and changes nothing.
    await h.admin.query('BEGIN');
    await h.admin.query(`SELECT pg_advisory_xact_lock(hashtextextended('thyron.partner_expiry_check', 0))`);
    expect(await runner.runOnce()).toEqual({ status: 'busy', run_id: null, results: [] });
    await h.admin.query('ROLLBACK');
    const first = await runner.runOnce();
    expect(first.status).toBe('ran');
    expect(first.results.map((r) => [r.certification_id, r.outcome]).sort()).toEqual([[engSupport, 'expiring'], [orgSupport, 'expiring']].sort());
    // Within the spacing (90% of the interval), whichever region asks, nothing runs again.
    expect(await runner.runOnce()).toEqual({ status: 'recent', run_id: first.run_id, results: [] });
    expect((await events('partner.certification.expiring')).length).toBe(2);
    expect((await audit('global.partner.expiry_checked'))[0]).toMatchObject({ tenant_id: null, actor_type: 'service', details: { region: null, run_id: first.run_id } });
    expect((await h.admin.query('SELECT region, expiring FROM global.partner_expiry_runs')).rows).toEqual([{ region: null, expiring: 2 }]);
    // The partner alerts' series (THY-MON-26, THY-MON-27): counts only.
    const metrics = h.app.get(METRICS).render();
    expect(metrics).toMatch(/^thyron_partner_certifications_expiring 2$/m);
    expect(metrics).toMatch(/^thyron_partner_arrangements_cover_gaps 0$/m);
    expect(metrics).toMatch(/^thyron_partner_expiry_checks_total\{status="recent"\} 1$/m);
    expect(metrics).not.toContain(orgSupport);
    // Move the engineer's certification past its date (as the database owner would see time pass).
    await h.admin.query(`ALTER TABLE global.partner_certifications DISABLE TRIGGER USER;
      UPDATE global.partner_certifications SET valid_from = current_date - 400, expires_on = current_date - 1 WHERE id = '${engSupport}';
      ALTER TABLE global.partner_certifications ENABLE TRIGGER USER;`);
    // A super administrator may run the check now; an operator may not.
    await http().post('/api/v1/global/partner-certification-expiry/run').set(as(await operator())).send({ notice_days: 30 }).expect(403);
    const run = await http().post('/api/v1/global/partner-certification-expiry/run').set(as(await superA())).send({ notice_days: 30 }).expect(200);
    expect(run.body.data.results).toEqual([expect.objectContaining({ certification_id: engSupport, outcome: 'expired', live_arrangements: 1 })]);
    expect((await events('partner.certification.expired'))[0].payload).toMatchObject({ certification_id: engSupport });
    expect((await http().get(`/api/v1/global/partner-certifications/${engSupport}`).set(as(await operator())).expect(200)).body.data.status).toBe('expired');
    // The arrangement is flagged, not ended: the engineer no longer holds a valid certification.
    const a = (await http().get(`/api/v1/global/support-arrangements/${arrangement}`).set(as(await commercial())).expect(200)).body.data;
    expect(a).toMatchObject({ status: 'active', cover_gaps: ['support'] });
  });

  it('an expired certification is renewed by a new record that supersedes it when issued', async () => {
    expect((await http().post(`/api/v1/global/partner-certifications/${engSupport}/suspend`).set(as(await superA())).send({ reason: 'Too late now' }).expect(409)).body.code)
      .toBe('partner.invalid_transition');
    const renewal = await http().post(`/api/v1/global/partner-certifications/${engSupport}/renew`).set(as(await superA()))
      .send({ level: 'expert', support_tiers: ['standard', 'extended_hours'], valid_from: day(0), expires_on: day(365), evidence_reference: 'cert://acme/eng-0001/support/2027',
        issuer: 'THYRON Partner Assurance', reason: 'Re-assessed' }).expect(201);
    const id = renewal.body.data.id;
    expect(renewal.body.data).toMatchObject({ renews_id: engSupport, engineer_id: engineer, scope: 'support', status: 'pending' });
    await http().post(`/api/v1/global/partner-certifications/${id}/issue`).set(as(await superB())).send({ reason: 'Re-assessment reviewed' }).expect(200);
    expect((await http().get(`/api/v1/global/partner-certifications/${engSupport}`).set(as(await operator())).expect(200)).body.data.status).toBe('superseded');
    expect((await http().get(`/api/v1/global/support-arrangements/${arrangement}`).set(as(await commercial())).expect(200)).body.data.cover_gaps).toEqual([]);
  });

  it('a revoked certification is final; the partner log records every change with its reason', async () => {
    await http().post(`/api/v1/global/partner-certifications/${orgSupport}/revoke`).set(as(await superA())).send({ reason: 'Serious breach of programme rules' }).expect(200);
    expect((await http().post(`/api/v1/global/partner-certifications/${orgSupport}/reinstate`).set(as(await superB())).send({ reason: 'Undo it' }).expect(409)).body.code)
      .toBe('partner.invalid_transition');
    const log = (await http().get(`/api/v1/global/partners/${partner}/changes?limit=200`).set(as(await operator())).expect(200)).body.data as
      { object_type: string; change_type: string; to_status: string; reason: string }[];
    expect(log.some((x) => x.object_type === 'partner_certification' && x.to_status === 'revoked' && x.reason === 'Serious breach of programme rules')).toBe(true);
    expect(log.some((x) => x.object_type === 'support_arrangement' && x.to_status === 'active')).toBe(true);
    // The partner cannot be terminated while it supports a live arrangement.
    expect((await http().patch(`/api/v1/global/partners/${partner}`).set(as(await superA())).send({ status: 'terminated', reason: 'Programme exit' }).expect(409)).body.code)
      .toBe('partner.arrangements_live');
    await http().patch(`/api/v1/global/support-arrangements/${arrangement}`).set(as(await commercial())).send({ status: 'ended', reason: 'Support handed back' }).expect(200);
    await http().patch(`/api/v1/global/partners/${partner}`).set(as(await superA())).send({ status: 'terminated', reason: 'Programme exit' }).expect(200);
  });
});
