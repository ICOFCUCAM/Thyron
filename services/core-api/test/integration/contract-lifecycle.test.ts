import request from 'supertest';
import { CommercialLifecycleRunner } from '../../src/global/commercial-lifecycle.runner';
import { METRICS, type MetricsRegistry } from '../../src/metrics/registry';
import { addApprover, COUNSEL_ID, makeSignable, sha } from './contract-signing';
import { startHarness, T_A, W_A1, type Harness } from './harness';

// Milestone M18: the contract lifecycle through the API (specification 11
// §4.2, §9.1, §9.4, §10.3, §16, §17; migration 0035): documents before
// signature, named approvals under the §16 matrix with the two-person rule,
// amendments applied on their effective date, milestones accepted only by
// the customer's acceptor or by staff on evidence, SLA commitments linked to
// the SLOs, IP schedules, subcontracts, maintenance and release entitlement,
// and the scheduled renewal check.
let h: Harness;
const RECORDER = '99999999-0000-0000-0000-0000000000b1';

beforeAll(async () => {
  h = await startHarness({ staff: true, commercialLifecycle: true });
  await h.admin.query(`INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
    ('${RECORDER}', 'staff|commercial', 'Commercial', 'human', 'commercial_admin', 'active');`);
  await addApprover(h);
});
afterAll(async () => { await h?.close(); });

const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const commercial = () => h.staffToken('staff|commercial');
const counsel = () => h.staffToken('staff|counsel');
const admin = () => h.staffToken('staff|admin');
const owner = () => h.token('idp|owner-a');
const today = new Date().toISOString().slice(0, 10);
const plusDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const events = async (type: string) => (await h.admin.query('SELECT payload FROM events.outbox WHERE event_type = $1', [type])).rows;
const why = { reason: 'Recorded for the test' };

let contract: string;
let licence: string;
const milestones: string[] = [];
let amendment2: string;

describe('the approval matrix and approvers (§16)', () => {
  it('is data, readable by commercial administrators and super administrators', async () => {
    const m = (await http().get('/api/v1/global/approval-matrix').set(as(await commercial())).expect(200)).body.data;
    expect(m.authorities.map((a: { code: string }) => a.code)).toContain('contract_and_security');
    expect(new Set(m.document_requirements.map((d: { document_type: string }) => d.document_type)).size).toBe(14);
    expect(m.rules.find((r: { subject: string; condition: { edition?: string } }) => r.subject === 'contract' && r.condition.edition === 'national').authority)
      .toBe('board_or_delegated');
    await http().get('/api/v1/global/approval-matrix').set(as(await admin())).expect(200);
    await http().get('/api/v1/global/approval-matrix').set(as(await owner())).expect(401);
  });

  it('only a super administrator names approvers, and never a non-commercial administrator', async () => {
    const body = { operator_id: RECORDER, capacity: 'legal', title: 'Counsel', reason: 'Named approver' };
    expect((await http().post('/api/v1/global/approver-capacities').set(as(await commercial())).send(body).expect(403)).body.code).toBe('auth.role_required');
    const notCommercial = await http().post('/api/v1/global/approver-capacities').set(as(await admin()))
      .send({ ...body, operator_id: '99999999-0000-0000-0000-000000000002' });
    expect(notCommercial.status).toBeGreaterThanOrEqual(400);
    const list = (await http().get('/api/v1/global/approver-capacities?status=active').set(as(await commercial())).expect(200)).body.data;
    expect(list.filter((g: { operator_id: string }) => g.operator_id === COUNSEL_ID)).toHaveLength(5);
    expect(list[0].operator_name).toBe('Counsel');
  });
});

describe('a contract is signed only with its documents and named approvals (§9.1, §16)', () => {
  it('takes its edition and authority from the customer and the matrix', async () => {
    const r = await http().post('/api/v1/global/contracts').set(as(await commercial()))
      .send({ tenant_id: T_A, reference: 'A-PILOT-LC-1', contract_type: 'pilot', currency: 'EUR', term_start: today }).expect(201);
    contract = r.body.data.id;
    expect(r.body.data).toMatchObject({ edition: 'national', approval_authority: 'board_or_delegated', created_by: RECORDER, renewal_notice_days: [90, 30] });
  });

  it('lists what is missing, and refuses to sign without it', async () => {
    const lc = (await http().get(`/api/v1/global/contracts/${contract}/lifecycle`).set(as(await commercial())).expect(200)).body.data;
    expect(lc.signable).toBe(false);
    expect(lc.missing_documents.signature).toEqual(expect.arrayContaining(['software_licence_agreement', 'statement_of_work', 'security_data_residency_schedule']));
    expect(lc.approval.unmet).toEqual([{ authority: 'board_or_delegated', capacity: 'board' }]);
    expect((await http().patch(`/api/v1/global/contracts/${contract}`).set(as(await commercial())).send({ status: 'signed', ...why }).expect(409)).body.code)
      .toBe('commercial.documents_missing');
  });

  it('refuses an approver without the capacity and the recorder themselves', async () => {
    const board = { capacity: 'board', decision: 'approved', decision_reference: 'Board resolution 7' };
    expect((await http().post(`/api/v1/global/contracts/${contract}/approvals`).set(as(await commercial())).send(board).expect(403)).body.code)
      .toBe('commercial.capacity_required');
    const grant = await http().post('/api/v1/global/approver-capacities').set(as(await admin()))
      .send({ operator_id: RECORDER, capacity: 'board', title: 'Board secretary', reason: 'Named approver' }).expect(201);
    expect((await http().post(`/api/v1/global/contracts/${contract}/approvals`).set(as(await commercial())).send(board).expect(409)).body.code)
      .toBe('commercial.two_person_rule');
    await http().post(`/api/v1/global/approver-capacities/${grant.body.data.id}/revoke`).set(as(await admin())).send({ reason: 'Not an approver' }).expect(200);
    // The board names its resolution.
    expect((await http().post(`/api/v1/global/contracts/${contract}/approvals`).set(as(await counsel())).send({ capacity: 'board', decision: 'approved' }).expect(422)).body.code)
      .toBe('commercial.decision_reference_required');
  });

  it('signs once the documents and approvals are recorded, and names the approvers itself', async () => {
    expect((await makeSignable(h, contract, await commercial())).signable).toBe(true);
    const r = await http().patch(`/api/v1/global/contracts/${contract}`).set(as(await commercial())).send({ status: 'signed', ...why }).expect(200);
    expect(r.body.data.approved_by).toMatch(/^board: Counsel \(Head of board\)/);
    // Approvals are recorded against the terms: the list shows the digest.
    const approvals = (await http().get(`/api/v1/global/contracts/${contract}/approvals`).set(as(await commercial())).expect(200)).body.data;
    expect(approvals.at(-1)).toMatchObject({ approver_id: COUNSEL_ID, approver_name: 'Counsel', capacity: 'board', terms_digest: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });
});

describe('milestones (§9.4)', () => {
  it('add up to at most 100%', async () => {
    const m = (n: number, pct: number) => ({ sequence: n, name: `Phase ${n}`, payment_percentage: pct, acceptance_criteria: 'Accepted by the steering group', ...why });
    milestones.push((await http().post(`/api/v1/global/contracts/${contract}/milestones`).set(as(await commercial())).send(m(1, 60)).expect(201)).body.data.id);
    expect((await http().post(`/api/v1/global/contracts/${contract}/milestones`).set(as(await commercial())).send(m(2, 50)).expect(409)).body.code)
      .toBe('commercial.milestones_over_100');
    milestones.push((await http().post(`/api/v1/global/contracts/${contract}/milestones`).set(as(await commercial())).send(m(2, 40)).expect(201)).body.data.id);
  });

  it('the customer lists them and accepts as its own tenant owner, never by a name sent', async () => {
    const list = (await http().get(`/api/v1/commercial/milestones?contract_id=${contract}`).set(as(await owner())).expect(200)).body.data;
    expect(list.map((x: { sequence: number }) => x.sequence).sort()).toEqual([1, 2]);   // paged by id
    await http().post(`/api/v1/commercial/milestones/${milestones[0]}/acceptance`).set(as(await owner())).send({ accepted_by: 'Someone else' }).expect(400);
    await http().post(`/api/v1/commercial/milestones/${milestones[0]}/acceptance`).set(as(await h.token('idp|auditor-a'))).send({}).expect(403);
    const r = await http().post(`/api/v1/commercial/milestones/${milestones[0]}/acceptance`).set(as(await owner()))
      .send({ evidence_ref: 'Steering minute 4' }).expect(200);
    expect(r.body.data).toMatchObject({ acceptance_route: 'customer', accepted_by: expect.stringMatching(/^Owner A \(/) });
    expect((await events('milestone.accepted')).at(-1).payload).toMatchObject({ milestone_id: milestones[0], contract_id: contract });
    expect((await http().post(`/api/v1/commercial/milestones/${milestones[0]}/acceptance`).set(as(await owner())).send({}).expect(409)).body.code)
      .toBe('commercial.milestone_accepted');
    await http().post('/api/v1/commercial/milestones/00000000-0000-0000-0000-000000000009/acceptance').set(as(await owner())).send({}).expect(404);
  });

  it('staff record an acceptance only from its evidence; an accepted milestone never changes', async () => {
    await http().post(`/api/v1/global/milestones/${milestones[1]}/acceptance`).set(as(await commercial())).send({ evidence_ref: 'Certificate 2', ...why }).expect(400);
    const r = await http().post(`/api/v1/global/milestones/${milestones[1]}/acceptance`).set(as(await commercial()))
      .send({ evidence_ref: 'Certificate 2', evidence_sha256: sha('certificate 2'), ...why }).expect(200);
    expect(r.body.data).toMatchObject({ acceptance_route: 'staff_with_evidence', accepted_by_operator: RECORDER });
    expect((await http().patch(`/api/v1/global/milestones/${milestones[1]}`).set(as(await commercial())).send({ name: 'Renamed', ...why })).status).toBe(409);
  });
});

describe('amendments (C-008), SLA commitments and IP schedules', () => {
  let amendment: string;
  it('after signature, terms and commitments change only under an amendment', async () => {
    const sla = { slo_code: 'api-availability', metric: 'API availability', target: '99.9%', target_value: 99.9, target_unit: 'percent', measurement_period: 'calendar month', ...why };
    expect((await http().post(`/api/v1/global/contracts/${contract}/sla-commitments`).set(as(await commercial())).send(sla)).status).toBe(409);
    const a = await http().post(`/api/v1/global/contracts/${contract}/amendments`).set(as(await commercial()))
      .send({ effective_at: today, summary: 'Extend the pilot by three months', changes: { contract: { term_end: plusDays(270) } }, ...why }).expect(201);
    amendment = a.body.data.id;
    expect(a.body.data).toMatchObject({ amendment_no: 1, status: 'draft' });
    await http().post(`/api/v1/global/contracts/${contract}/sla-commitments`).set(as(await commercial())).send({ ...sla, amendment_id: amendment }).expect(201);
    expect((await http().post(`/api/v1/global/contracts/${contract}/sla-commitments`).set(as(await commercial()))
      .send({ ...sla, slo_code: 'no-such-slo', amendment_id: amendment })).status).toBe(422);
  });

  it('an amendment is approved only with its approvals, and applies on its effective date', async () => {
    expect((await http().post(`/api/v1/global/amendments/${amendment}/approve`).set(as(await commercial())).send(why).expect(409)).body.code).toBe('commercial.approval_required');
    await http().post(`/api/v1/global/contracts/${contract}/approvals`).set(as(await counsel()))
      .send({ subject: 'amendment', subject_id: amendment, capacity: 'board', decision: 'approved', decision_reference: 'Board resolution 8' }).expect(201);
    expect((await http().post(`/api/v1/global/amendments/${amendment}/approve`).set(as(await commercial())).send(why).expect(200)).body.data.status).toBe('approved');
    const applied = (await http().post(`/api/v1/global/contracts/${contract}/amendments/apply`).set(as(await commercial())).send(why).expect(200)).body.data;
    expect(applied.applied).toEqual([expect.objectContaining({ amendment_id: amendment, amendment_no: 1 })]);
    expect(applied.contract.term_end).toBe(plusDays(270));
    const list = (await http().get(`/api/v1/global/contracts/${contract}/amendments`).set(as(await commercial())).expect(200)).body.data;
    expect(list[0]).toMatchObject({ status: 'applied', previous: { contract: { term_end: null } } });
    expect((await events('contract.amended')).at(-1).payload).toMatchObject({ contract_id: contract, amendment_no: 1 });
  });

  it('an IP schedule needs the approvals its ownership calls for (§10.3)', async () => {
    amendment2 = (await http().post(`/api/v1/global/contracts/${contract}/amendments`).set(as(await commercial()))
      .send({ effective_at: today, summary: 'Custom deliverables and maintenance', ...why }).expect(201)).body.data.id;
    const ip = await http().post(`/api/v1/global/contracts/${contract}/ip-schedules`).set(as(await commercial()))
      .send({ deliverable: 'Ministry dashboard', description: 'Dashboards configured for the ministry', ownership: 'thyron_retained', amendment_id: amendment2, ...why }).expect(201);
    expect((await http().post(`/api/v1/global/ip-schedules/${ip.body.data.id}/approve`).set(as(await commercial())).send(why).expect(409)).body.code).toBe('commercial.approval_required');
    await http().post(`/api/v1/global/contracts/${contract}/approvals`).set(as(await counsel()))
      .send({ subject: 'ip_schedule', subject_id: ip.body.data.id, capacity: 'commercial', decision: 'approved' }).expect(201);
    expect((await http().post(`/api/v1/global/ip-schedules/${ip.body.data.id}/approve`).set(as(await commercial())).send(why).expect(200)).body.data.status).toBe('approved');
  });
});

describe('subcontracting (§16)', () => {
  it('a subcontractor that hosts is major and needs contract and security approval', async () => {
    const s = await http().post(`/api/v1/global/contracts/${contract}/subcontracts`).set(as(await commercial()))
      .send({ subcontractor_name: 'Hosting Partner', services: ['hosting'], scope: 'Operates the hosting', customer_data_access: 'customer_data',
        security_obligations: 'ISO 27001 controls and the security schedule', ...why }).expect(201);
    expect(s.body.data).toMatchObject({ major: true, status: 'draft' });
    const id = s.body.data.id;
    expect((await http().post(`/api/v1/global/subcontracts/${id}/status`).set(as(await commercial())).send({ status: 'approved', ...why }).expect(409)).body.code)
      .toBe('commercial.approval_required');
    for (const capacity of ['commercial', 'legal', 'security', 'executive']) {
      await http().post(`/api/v1/global/contracts/${contract}/approvals`).set(as(await counsel())).send({ subject: 'subcontract', subject_id: id, capacity, decision: 'approved' }).expect(201);
    }
    await http().post(`/api/v1/global/subcontracts/${id}/status`).set(as(await commercial())).send({ status: 'approved', ...why }).expect(200);
    expect((await http().post(`/api/v1/global/subcontracts/${id}/status`).set(as(await commercial())).send({ status: 'active', ...why }).expect(200)).body.data.status).toBe('active');
  });
});

describe('maintenance and release entitlement (§4.2, C-003)', () => {
  it('a perpetual licence\'s maintenance needs its agreement, and never overlaps', async () => {
    licence = (await http().post('/api/v1/global/licences').set(as(await commercial()))
      .send({ contract_id: contract, licence_model: 'perpetual', edition: 'national', licensed_entity: 'Tenant A Ministry', term_start: today, licensed_version_scope: '1.x' })
      .expect(201)).body.data.id;
    const period = { period_start: plusDays(-300), period_end: plusDays(20), fee_percentage: 18, ...why };
    expect((await http().post(`/api/v1/global/licences/${licence}/maintenance-periods`).set(as(await commercial())).send(period)).status).toBe(409);
    await http().post(`/api/v1/global/contracts/${contract}/documents`).set(as(await commercial()))
      .send({ document_type: 'maintenance_support_agreement', storage_key: 'records/msa-maint.pdf', content_sha256: sha('maintenance'), amendment_id: amendment2, ...why }).expect(201);
    await http().post(`/api/v1/global/contracts/${contract}/approvals`).set(as(await counsel()))
      .send({ subject: 'amendment', subject_id: amendment2, capacity: 'board', decision: 'approved', decision_reference: 'Board resolution 9' }).expect(201);
    await http().post(`/api/v1/global/amendments/${amendment2}/approve`).set(as(await commercial())).send(why).expect(200);
    const p = await http().post(`/api/v1/global/licences/${licence}/maintenance-periods`).set(as(await commercial())).send(period).expect(201);
    expect(p.body.data).toMatchObject({ status: 'active', covers: expect.arrayContaining(['security_updates']) });
    expect((await events('maintenance.period.started')).at(-1).payload).toMatchObject({ licence_id: licence });
    expect((await http().post(`/api/v1/global/licences/${licence}/maintenance-periods`).set(as(await commercial()))
      .send({ ...period, period_start: plusDays(10), period_end: plusDays(400) })).status).toBe(409);
    const e = (await http().get(`/api/v1/global/licences/${licence}/release-entitlements`).set(as(await commercial())).expect(200)).body.data;
    expect(e).toMatchObject({ licence_model: 'perpetual', maintenance_standing: 'current', updates_entitled_until: plusDays(20) });
  });
});

describe('the scheduled lifecycle check (C-011)', () => {
  it('raises the renewal alert at the contracted window, once, and publishes the licence series', async () => {
    const runner = h.app.get(CommercialLifecycleRunner);
    expect(runner.enabled).toBe(true);
    const run = await runner.runOnce();
    expect(run.status).toBe('ran');
    const alerts = (await http().get(`/api/v1/global/renewal-alerts?status=open&tenant_id=${T_A}`).set(as(await commercial())).expect(200)).body.data;
    const mine = alerts.filter((a: { licence_id: string }) => a.licence_id === licence);
    expect(mine).toEqual([expect.objectContaining({ subject: 'maintenance_period', notice_days: 30, due_at: plusDays(20), last_check_at: expect.any(String) })]);
    expect((await runner.runOnce()).status).toBe('recent');
    const ack = await http().post(`/api/v1/global/renewal-alerts/${mine[0].id}/acknowledge`).set(as(await commercial())).send({ reason: 'Renewal call booked' }).expect(200);
    expect(ack.body.data.status).toBe('acknowledged');
    const text = h.app.get<MetricsRegistry>(METRICS).render();
    expect(text).toMatch(new RegExp(`thyron_licence_maintenance_end_timestamp_seconds\\{[^}]*licence_id="${licence}"[^}]*maintenance_standing="current"`));
    expect(text).toMatch(/thyron_licence_standing\{[^}]*licence_id="a0000000-0000-0000-0000-0000000e0001"[^}]*standing="in_term"/);
    expect(text).toMatch(/thyron_commercial_lifecycle_last_run_timestamp_seconds \d+/);
    expect(text).not.toMatch(/Tenant A Ministry/);
  });
});

describe('what the customer reads', () => {
  it('usage against its contracted limits, paged by limit', async () => {
    const r = await http().get('/api/v1/commercial/usage').set(as(await owner())).expect(200);
    expect(Array.isArray(r.body.data)).toBe(true);
    await http().get('/api/v1/commercial/usage').set(as(await h.token('idp|author'))).expect(403);
  });

  it('own-mention terms only where the add-on is enabled, in a workspace', async () => {
    await http().get('/api/v1/intelligence/own-mention-terms').set(as(await owner())).expect(400);
    expect((await http().get('/api/v1/intelligence/own-mention-terms').set(as(await owner())).set('X-Workspace-Id', W_A1).expect(403)).body.code)
      .toBe('commercial.module_not_enabled');
  });
});
