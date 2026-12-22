import request from 'supertest';
import { startHarness, type Harness } from './harness';

// Milestone M9 part 3: incidents (I-017) and the compliance operations
// through the API: the audit log, compliance cases, data subject requests,
// legal holds and retention policies (specifications 19 §7, 22 §4–§5; ADR-0034).
let h: Harness;
const TENANT = 'a0000000-0000-0000-0000-000000000000';
const W_A2 = 'a0000000-0000-0000-0000-00000000a002';
const COORD = '11111111-0000-0000-0000-0000000030a1';
const COORD2 = '11111111-0000-0000-0000-0000000030a2';
const ANALYST = '11111111-0000-0000-0000-0000000030a3';
const OFFICER = '11111111-0000-0000-0000-0000000030a4';
const AUDITOR = '11111111-0000-0000-0000-0000000030a5';
const http = () => request(h.app.getHttpServer());
const ws = (t: string) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': W_A2 });
const tenant = (t: string) => ({ Authorization: `Bearer ${t}` });
const coord = () => h.token('idp|coord-30');
const coord2 = () => h.token('idp|coord2-30');
const analyst = () => h.token('idp|analyst-30');
const officer = () => h.token('idp|officer-30');
const auditor = () => h.token('idp|auditor-30');
const events = async (type: string) => (await h.admin.query('SELECT aggregate_id, payload FROM events.outbox WHERE event_type = $1 ORDER BY id', [type])).rows;
const audits = async (action: string) => (await h.admin.query('SELECT object_id, actor_id, details FROM compliance.audit_events WHERE action = $1 ORDER BY seq', [action])).rows;

beforeAll(async () => {
  h = await startHarness();
  await h.admin.query(`
    INSERT INTO identity.users (id, external_identity_id, email) VALUES
      ('${COORD}', 'idp|coord-30', 'coord30@a.test'), ('${COORD2}', 'idp|coord2-30', 'coord230@a.test'), ('${ANALYST}', 'idp|analyst-30', 'an30@a.test'),
      ('${OFFICER}', 'idp|officer-30', 'officer30@a.test'), ('${AUDITOR}', 'idp|auditor-30', 'auditor30@a.test');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
      ('${TENANT}', '${COORD}', '${W_A2}', 'incident_coordinator'), ('${TENANT}', '${COORD2}', '${W_A2}', 'incident_coordinator'),
      ('${TENANT}', '${ANALYST}', '${W_A2}', 'analyst'), ('${TENANT}', '${OFFICER}', NULL, 'compliance_officer'), ('${TENANT}', '${AUDITOR}', NULL, 'auditor');`);
});
afterAll(async () => { await h.close(); });

const days = (n: number) => new Date(Date.now() + n * 86_400_000);
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
function businessDaysAfter(n: number): string {
  const d = new Date();
  let k = 0;
  while (k < n) { d.setUTCDate(d.getUTCDate() + 1); if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) k++; }
  return isoDate(d);
}

describe('incidents (I-017)', () => {
  let id = '';
  it('declares a SEV1 with a commander and a 15-minute acknowledgement target; the declaration is the first action', async () => {
    const body = { workspace_id: W_A2, incident_number: 'INC-IT-1', title: 'Hijacked ministry account', severity: 'SEV1', category: 'account_compromise',
      commander_id: COORD2 };
    expect((await http().post('/api/v1/intelligence/incidents').set(ws(await analyst())).send(body)).status).toBe(403);
    const bad = await http().post('/api/v1/intelligence/incidents').set(ws(await coord())).send({ ...body, commander_id: ANALYST });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('intelligence.commander_invalid');
    const ok = await http().post('/api/v1/intelligence/incidents').set(ws(await coord())).send(body).expect(201);
    id = ok.body.data.id;
    expect(ok.body.data).toMatchObject({ status: 'declared', declared_by: COORD, commander_id: COORD2, review_due: null, acknowledge_overdue: false });
    expect(new Date(ok.body.data.acknowledge_by).getTime() - new Date(ok.body.data.declared_at).getTime()).toBe(15 * 60_000);
    expect(await events('incident.declared')).toEqual([expect.objectContaining({ aggregate_id: id,
      payload: expect.objectContaining({ severity: 'SEV1', commander_id: COORD2 }) })]);
    const log = await http().get(`/api/v1/intelligence/incidents/${id}/actions`).set(ws(await analyst())).expect(200);
    expect(log.body.data).toEqual([expect.objectContaining({ action_type: 'declared', actor_id: COORD })]);
  });

  it('lets the commander and coordinators respond, logs every change with its reason, and keeps the log append-only', async () => {
    expect((await http().patch(`/api/v1/intelligence/incidents/${id}`).set(ws(await coord2())).send({ status: 'responding' })).status).toBe(400);
    await http().patch(`/api/v1/intelligence/incidents/${id}`).set(ws(await coord2())).send({ status: 'responding', reason: 'Response team assembled' }).expect(200);
    const act = await http().post(`/api/v1/intelligence/incidents/${id}/actions`).set(ws(await coord2()))
      .send({ action_type: 'containment', description: 'Password reset, sessions revoked' }).expect(201);
    expect(act.body.data).toMatchObject({ action_type: 'containment', actor_id: COORD2 });
    expect((await http().post(`/api/v1/intelligence/incidents/${id}/actions`).set(ws(await coord2()))
      .send({ action_type: 'closed', description: 'Closing it myself' })).status).toBe(400);
    expect((await http().post(`/api/v1/intelligence/incidents/${id}/actions`).set(ws(await analyst()))
      .send({ action_type: 'note', description: 'An analyst note' })).status).toBe(403);
    const sev = await http().patch(`/api/v1/intelligence/incidents/${id}`).set(ws(await coord())).send({ severity: 'SEV2', reason: 'No posts were made' }).expect(200);
    expect(sev.body.data.severity).toBe('SEV2');
    expect(await events('incident.severity.changed')).toEqual([expect.objectContaining({ payload: { incident_id: id, previous_severity: 'SEV1', severity: 'SEV2' } })]);
  });

  it('refuses closure of a SEV2 without a review date, or with one too late, and closes it with one (I-017)', async () => {
    await http().patch(`/api/v1/intelligence/incidents/${id}`).set(ws(await coord2())).send({ status: 'resolved', reason: 'Account recovered' }).expect(200);
    const none = await http().patch(`/api/v1/intelligence/incidents/${id}`).set(ws(await coord2())).send({ status: 'closed', reason: 'Response complete' });
    expect(none.status).toBe(422);
    expect(none.body.code).toBe('intelligence.review_required');
    const late = await http().patch(`/api/v1/intelligence/incidents/${id}`).set(ws(await coord2()))
      .send({ status: 'closed', review_due: isoDate(days(40)), reason: 'Response complete' });
    expect(late.status).toBe(422);
    expect(late.body.code).toBe('intelligence.review_invalid');
    const due = businessDaysAfter(10);
    const closed = await http().patch(`/api/v1/intelligence/incidents/${id}`).set(ws(await coord2()))
      .send({ status: 'closed', review_due: due, reason: 'Recovered; review booked' }).expect(200);
    expect(closed.body.data).toMatchObject({ status: 'closed', closed_by: COORD2, review_due: due });
    expect(await events('incident.closed')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ incident_id: id, review_due: due }) })]);
    const log = (await http().get(`/api/v1/intelligence/incidents/${id}/actions`).set(ws(await coord())).expect(200)).body.data;
    expect(log.map((a: { action_type: string }) => a.action_type)).toEqual(['declared', 'status_changed', 'containment', 'severity_changed', 'resolved', 'closed']);
    expect(log[4].description).toContain('Account recovered');
    const again = await http().patch(`/api/v1/intelligence/incidents/${id}`).set(ws(await coord())).send({ status: 'responding', reason: 'Reopen it' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('intelligence.incident_closed');
    expect((await h.admin.query(`SELECT count(*)::int AS n FROM intelligence.incident_actions WHERE incident_id = $1`, [id])).rows[0].n).toBe(6);
  });
});

describe('the audit log', () => {
  it('is read and verified only by its readers, and the reading is itself audited', async () => {
    expect((await http().get('/api/v1/compliance/audit-events').set(ws(await coord()))).status).toBe(403);
    const r = await http().get('/api/v1/compliance/audit-events?action=intelligence.incident.*&limit=2').set(tenant(await auditor())).expect(200);
    expect(r.body.data).toHaveLength(2);
    expect(r.body.data[0]).toMatchObject({ chain_id: TENANT, action: 'intelligence.incident.declared', object_type: 'incident' });
    expect(r.body.data[1].seq).toBeGreaterThan(r.body.data[0].seq);
    const next = await http().get(`/api/v1/compliance/audit-events?action=intelligence.incident.*&limit=2&cursor=${r.body.meta.next_cursor}`)
      .set(tenant(await auditor())).expect(200);
    expect(next.body.data[0].seq).toBeGreaterThan(r.body.data[1].seq);
    expect((await http().get('/api/v1/compliance/audit-events?action=DROP TABLE').set(tenant(await auditor()))).status).toBe(400);
    expect(await audits('compliance.audit.queried')).toEqual([expect.objectContaining({ actor_id: AUDITOR }), expect.objectContaining({ actor_id: AUDITOR })]);
    const v = await http().post('/api/v1/compliance/audit-chain/verification').set(tenant(await officer())).expect(200);
    expect(v.body.data).toMatchObject({ intact: true, first_broken_seq: null });
    expect(v.body.data.events).toBeGreaterThan(5);
  });

  it('reports a tampered chain and announces it to operations', async () => {
    await h.admin.query(`ALTER TABLE compliance.audit_events DISABLE TRIGGER audit_events_append_only;
      UPDATE compliance.audit_events SET reason = 'edited' WHERE chain_id = '${TENANT}' AND seq = 2;
      ALTER TABLE compliance.audit_events ENABLE TRIGGER audit_events_append_only;`);
    const v = await http().post('/api/v1/compliance/audit-chain/verification').set(tenant(await auditor())).expect(200);
    expect(v.body.data).toMatchObject({ intact: false, first_broken_seq: 2 });
    expect(await events('compliance.audit_chain.broken')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ first_broken_seq: 2 }) })]);
  });
});

describe('compliance cases and data subject requests (NFR-PR-03)', () => {
  it('opens a case owned by a compliance officer and closes it only with an outcome', async () => {
    const body = { case_type: 'misuse_report', subject_ref: 'REP-IT-1', description: 'Report that a post misused a photograph' };
    expect((await http().post('/api/v1/compliance/cases').set(tenant(await auditor())).send(body)).status).toBe(403);
    const bad = await http().post('/api/v1/compliance/cases').set(tenant(await officer())).send({ ...body, owner_id: AUDITOR });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('compliance.owner_invalid');
    const k = await http().post('/api/v1/compliance/cases').set(tenant(await officer())).send(body).expect(201);
    expect(k.body.data).toMatchObject({ status: 'open', owner_id: OFFICER, opened_by: OFFICER });
    expect((await http().patch(`/api/v1/compliance/cases/${k.body.data.id}`).set(tenant(await officer())).send({ status: 'closed' })).status).toBe(400);
    await http().patch(`/api/v1/compliance/cases/${k.body.data.id}`).set(tenant(await officer()))
      .send({ status: 'closed', outcome: 'Photograph removed with the owner\'s agreement' }).expect(200);
    expect(await events('compliance.case.closed')).toEqual([expect.objectContaining({ aggregate_id: k.body.data.id })]);
    expect((await http().get('/api/v1/compliance/cases?status=closed').set(tenant(await auditor())).expect(200)).body.data).toHaveLength(1);
  });

  it('runs a data subject request: due in 30 days, worked on only once identity is verified, extended to at most 90 days, completed with a response', async () => {
    expect((await http().post('/api/v1/compliance/data-subject-requests').set(tenant(await officer()))
      .send({ request_type: 'access', subject_ref: 'SUBJ-IT-1', due_at: days(45).toISOString() })).body.code).toBe('compliance.dsr_invalid');
    const d = await http().post('/api/v1/compliance/data-subject-requests').set(tenant(await officer()))
      .send({ request_type: 'access', subject_ref: 'SUBJ-IT-1' }).expect(201);
    const req = d.body.data;
    expect(req).toMatchObject({ status: 'received', identity_verified: false, overdue: false });
    expect(new Date(req.due_at).getTime() - new Date(req.received_at).getTime()).toBe(30 * 86_400_000);
    expect(await events('compliance.dsr.received')).toEqual([expect.objectContaining({ aggregate_id: req.id })]);
    const url = `/api/v1/compliance/data-subject-requests/${req.id}`;
    await http().patch(url).set(tenant(await officer())).send({ status: 'verifying' }).expect(200);
    const early = await http().patch(url).set(tenant(await officer())).send({ status: 'in_progress' });
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('compliance.identity_unverified');
    const v = await http().patch(url).set(tenant(await officer())).send({ identity_verified: true }).expect(200);
    expect(v.body.data).toMatchObject({ identity_verified: true, verified_by: OFFICER });
    await http().patch(url).set(tenant(await officer())).send({ status: 'in_progress' }).expect(200);
    const far = await http().patch(url).set(tenant(await officer()))
      .send({ status: 'extended', due_at: days(120).toISOString(), extension_reason: 'Records held in three systems' });
    expect(far.status).toBe(422);
    expect(far.body.code).toBe('compliance.extension_invalid');
    await http().patch(url).set(tenant(await officer())).send({ status: 'extended', due_at: days(60).toISOString(), extension_reason: 'Records held in three systems' }).expect(200);
    const caseUrl = `/api/v1/compliance/cases/${req.compliance_case_id}`;
    const open = await http().patch(caseUrl).set(tenant(await officer())).send({ status: 'closed', outcome: 'Answered' });
    expect(open.status).toBe(409);
    expect(open.body.code).toBe('compliance.dsr_open');
    expect((await http().patch(url).set(tenant(await officer())).send({ status: 'completed' })).body.code).toBe('compliance.response_required');
    const done = await http().patch(url).set(tenant(await officer())).send({ status: 'completed', response_ref: 'records://dsr/it-1' }).expect(200);
    expect(done.body.data).toMatchObject({ status: 'completed', completed_by: OFFICER, overdue: false });
    await http().patch(caseUrl).set(tenant(await officer())).send({ status: 'closed', outcome: 'Access given in full' }).expect(200);
    expect((await http().get('/api/v1/compliance/data-subject-requests?overdue=true').set(tenant(await auditor())).expect(200)).body.data).toEqual([]);
  });
});

describe('legal holds and retention policies', () => {
  it('places a hold whose scope names what exists, and releases it once, with a reason', async () => {
    expect((await http().post('/api/v1/compliance/legal-holds').set(tenant(await officer())).send({ scope: { everything: true }, reason: 'Litigation' })).status).toBe(400);
    const ghost = await http().post('/api/v1/compliance/legal-holds').set(tenant(await officer()))
      .send({ scope: { case_id: 'a0000000-0000-0000-0000-00000000dead' }, reason: 'Litigation pending' });
    expect(ghost.status).toBe(422);
    expect(ghost.body.code).toBe('compliance.hold_scope_invalid');
    expect((await http().post('/api/v1/compliance/legal-holds').set(tenant(await auditor()))
      .send({ scope: { workspace_id: W_A2 }, reason: 'Litigation pending' })).status).toBe(403);
    const hold = await http().post('/api/v1/compliance/legal-holds').set(tenant(await officer()))
      .send({ scope: { workspace_id: W_A2 }, reason: 'Litigation pending' }).expect(201);
    expect(hold.body.data).toMatchObject({ placed_by: OFFICER, released_at: null, scope: { workspace_id: W_A2 } });
    expect((await http().get('/api/v1/compliance/legal-holds?active=true').set(tenant(await auditor())).expect(200)).body.data).toHaveLength(1);
    const url = `/api/v1/compliance/legal-holds/${hold.body.data.id}/release`;
    const rel = await http().post(url).set(tenant(await officer())).send({ reason: 'Proceedings concluded' }).expect(200);
    expect(rel.body.data).toMatchObject({ released_by: OFFICER, release_reason: 'Proceedings concluded' });
    const twice = await http().post(url).set(tenant(await officer())).send({ reason: 'Proceedings concluded' });
    expect(twice.status).toBe(409);
    expect(twice.body.code).toBe('compliance.hold_released');
    expect((await events('compliance.legal_hold.placed')).length + (await events('compliance.legal_hold.released')).length).toBe(2);
  });

  it('approves retention policies from today on, never retroactively, never changed', async () => {
    const body = { data_class: 'observations', retention_days: 60, action: 'anonymise', legal_basis: 'Records schedule 4' };
    const past = await http().post('/api/v1/compliance/retention-policies').set(tenant(await officer())).send({ ...body, effective_from: isoDate(days(-2)) });
    expect(past.status).toBe(422);
    expect(past.body.code).toBe('compliance.retention_invalid');
    const today = await http().post('/api/v1/compliance/retention-policies').set(tenant(await officer())).send({ ...body, effective_from: isoDate(new Date()) }).expect(201);
    expect(today.body.data).toMatchObject({ approved_by: OFFICER, in_force: true });
    const later = await http().post('/api/v1/compliance/retention-policies').set(tenant(await officer()))
      .send({ ...body, retention_days: 30, effective_from: isoDate(days(10)) }).expect(201);
    expect(later.body.data.in_force).toBe(false);
    const list = (await http().get('/api/v1/compliance/retention-policies?data_class=observations').set(tenant(await auditor())).expect(200)).body.data;
    expect(list.filter((p: { in_force: boolean }) => p.in_force)).toEqual([expect.objectContaining({ id: today.body.data.id })]);
  });
});
