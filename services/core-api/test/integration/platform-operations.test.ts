import request from 'supertest';
import { OperationsRunner } from '../../src/compliance/operations.runner';
import { OutboxRelay } from '../../src/events/relay';
import { MetricsRegistry, METRICS } from '../../src/metrics/registry';
import { MemoryEmailAdapter } from '../../src/notifications/notifications';
import { startHarness, T_A, T_B, W_A1, W_A2, type Harness } from './harness';

// Milestone M18, workstream G: the outbox relay and its dead letters, notifications, just-in-time staff access,
// the tenant-wide publishing kill switch, data subject requests and retention (migration 0038).
let h: Harness;
const email = new MemoryEmailAdapter();
const COORD = '11111111-0000-0000-0000-0000000018c1';
const OFFICER = '11111111-0000-0000-0000-0000000018c2';
const SUBJECT = '11111111-0000-0000-0000-0000000018c3';
const ADMIN2 = '99999999-0000-0000-0000-0000000018a2';

const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const owner = () => h.token('idp|owner-a');
const author = () => h.token('idp|author');
const reviewer = () => h.token('idp|reviewer');
const coordinator = () => h.token('idp|coord-m18');
const officer = () => h.token('idp|officer-m18');
const admin = () => h.staffToken('staff|admin');
const operator = () => h.staffToken('staff|operator');
const relay = () => h.app.get(OutboxRelay);
const ops = () => h.app.get(OperationsRunner);
const count = async (sql: string, ...v: unknown[]) => Number((await h.admin.query(`SELECT count(*) AS n FROM ${sql}`, v)).rows[0].n);
const emit = (type: string, aggregateType: string, aggregateId: string, payload: Record<string, unknown>, tenant: string | null = T_A, workspace: string | null = W_A1) =>
  h.admin.query(`INSERT INTO events.outbox (tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
                 VALUES ($1, $2, $3, $4, $5, 'system', 'test', $6) RETURNING id`, [tenant, workspace, type, aggregateType, aggregateId, JSON.stringify(payload)])
    .then((r) => r.rows[0].id as string);

beforeAll(async () => {
  h = await startHarness({ staff: true, worker: true, relay: true, emailAdapter: email,
    env: { PUBLISHING_RUN_ON_REQUEST: 'false', MONITORING_RUN_ON_REQUEST: 'false', DATA_EXPORT_RUN_ON_REQUEST: 'false', RELAY_BACKOFF_SECONDS: '1', RELAY_MAX_ATTEMPTS: '2' } });
  await h.admin.query(`
    INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
      ('${COORD}', 'idp|coord-m18', 'coord-m18@a.test', 'Coordinator M18'),
      ('${OFFICER}', 'idp|officer-m18', 'officer-m18@a.test', 'Officer M18'),
      ('${SUBJECT}', 'idp|subject-m18', 'subject-m18@a.test', 'Subject M18');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
      ('${T_A}', '${COORD}', '${W_A2}', 'incident_coordinator'),
      ('${T_A}', '${OFFICER}', NULL, 'compliance_officer'),
      ('${T_A}', '${SUBJECT}', '${W_A1}', 'content_creator');
    INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status)
      VALUES ('${ADMIN2}', 'staff|admin-m18', 'Second Admin', 'human', 'platform_super_admin', 'active');
    UPDATE events.outbox SET published_at = now() WHERE published_at IS NULL;`);
});
afterAll(async () => { await h?.close(); });

describe('the outbox relay (NFR-RL-05, ALR-04)', () => {
  it('delivers application events, marks them published and turns them into notifications', async () => {
    const r = await http().post('/api/v1/intelligence/incidents').set(as(await coordinator())).set('X-Workspace-Id', W_A2)
      .send({ workspace_id: W_A2, incident_number: 'INC-M18-1', title: 'Coordinated account takeover', severity: 'SEV1', category: 'account_compromise', commander_id: COORD })
      .expect(201);
    const incident = r.body.data.id;
    expect(await count(`events.outbox WHERE published_at IS NULL AND event_type = 'incident.declared'`)).toBe(1);
    const round = await relay().drain();
    expect(round.delivered).toBeGreaterThanOrEqual(1);
    expect(await count('events.outbox WHERE published_at IS NULL AND dead_lettered_at IS NULL')).toBe(0);
    // SEV1: the coordinator (also commander), the tenant owner; mandatory and critical.
    const mine = await http().get('/api/v1/notifications').set(as(await owner())).expect(200);
    expect(mine.body.data).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'incident.declared', severity: 'critical', subject_id: incident,
      params: expect.objectContaining({ severity: 'SEV1', incident_id: incident }) })]));
    const coord = await http().get('/api/v1/notifications?unread=true').set(as(await coordinator())).set('X-Workspace-Id', W_A2).expect(200);
    expect(coord.body.data.map((n: { kind: string }) => n.kind)).toContain('incident.declared');
    expect((await http().get('/api/v1/notifications/summary').set(as(await owner())).expect(200)).body.data).toMatchObject({ unread: 1, unread_critical: 1 });
    // Delivered at least once, handled once.
    await h.admin.query(`UPDATE events.outbox SET published_at = NULL WHERE event_type = 'incident.declared'`);
    await relay().drain();
    expect(await count(`notifications.notifications WHERE kind = 'incident.declared' AND subject_id = $1`, incident)).toBe(3);
  });

  it('a person reads, marks and chooses their notices; a mandatory kind stays on', async () => {
    const list = (await http().get('/api/v1/notifications').set(as(await owner())).expect(200)).body.data;
    const read = await http().post(`/api/v1/notifications/${list[0].id}/read`).set(as(await owner())).expect(200);
    expect(read.body.data.read_at).not.toBeNull();
    expect((await http().post(`/api/v1/notifications/${list[0].id}/read`).set(as(await author())).expect(404)).body.code).toBe('request.not_found');
    expect((await http().post('/api/v1/notifications/read-all').set(as(await owner())).expect(200)).body.data.marked).toBe(0);
    const prefs = (await http().get('/api/v1/notifications/preferences').set(as(await owner())).expect(200)).body.data;
    expect(prefs).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'incident.declared', mandatory: true, in_app: true, severity: 'critical' }),
      expect.objectContaining({ kind: 'review.requested', mandatory: false })]));
    expect((await http().put('/api/v1/notifications/preferences/incident.declared').set(as(await owner())).send({ in_app: false, email: false }).expect(409)).body.code)
      .toBe('notifications.mandatory');
    expect((await http().put('/api/v1/notifications/preferences/nothing.known').set(as(await owner())).send({ in_app: false, email: false }).expect(409)).body.code)
      .toBe('notifications.kind_unknown');
    await http().put('/api/v1/notifications/preferences/incident.declared').set(as(await owner())).send({ in_app: true, email: false }).expect(200);
  });

  it('review requests notify the deciders; failures that will not be retried notify the job\'s requester', async () => {
    await emit('content.review.requested', 'content_asset', '00000000-0000-0000-0000-0000000018e1',
      { review_request_id: '00000000-0000-0000-0000-0000000018e2', asset_id: '00000000-0000-0000-0000-0000000018e1', requested_by: '11111111-0000-0000-0000-000000000001' });
    await relay().drain();
    const n = (await http().get('/api/v1/notifications').set(as(await reviewer())).expect(200)).body.data;
    expect(n.map((x: { kind: string }) => x.kind)).toContain('review.requested');
    expect((await http().get('/api/v1/notifications').set(as(await author())).expect(200)).body.data).toEqual([]);
  });

  it('a poison event is retried with back-off, then set aside without blocking others; staff are told', async () => {
    const failing = { name: 'poison', accepts: (t: string) => t === 'test.poison.event', deliver: async () => { throw new Error('consumer rejects it'); } };
    const subs = (relay() as unknown as { subscribers: unknown[] }).subscribers;
    subs.push(failing);
    try {
      const id = await emit('test.poison.event', 'poison', '00000000-0000-0000-0000-0000000018f1', { n: 1 }, null, null);
      expect((await relay().runOnce()).retried).toBe(1);
      await h.admin.query('UPDATE events.outbox SET next_attempt_at = now() WHERE id = $1', [id]);
      expect((await relay().runOnce()).deadLettered).toBe(1);
      expect(await count(`events.dead_letters WHERE event_id = $1 AND status = 'open'`, id)).toBe(1);
      const metrics = h.app.get<MetricsRegistry>(METRICS).render();
      expect(metrics).toContain('thyron_dead_letter_messages_total{consumer="poison",stream="outbox"} 1');
      expect(metrics).toMatch(/thyron_dead_letters_open 1/);
      const staff = (await http().get('/api/v1/global/notifications?unread=true').set(as(await operator())).expect(200)).body.data;
      expect(staff.map((x: { kind: string }) => x.kind)).toContain('events.dead_lettered');
      const dl = (await http().get('/api/v1/global/dead-letters?status=open').set(as(await operator())).expect(200)).body.data[0];
      expect(dl).toMatchObject({ event_id: id, event_type: 'test.poison.event', attempts: 2, status: 'open' });
      // A platform event (no customer) is read and replayed without a grant.
      expect((await http().get(`/api/v1/global/dead-letters/${dl.id}/payload`).set(as(await operator())).expect(200)).body.data.payload).toEqual({ n: 1 });
      subs.pop();
      await http().post(`/api/v1/global/dead-letters/${dl.id}/replay`).set(as(await operator())).send({ reason: 'Consumer fixed' }).expect(200);
      await relay().drain();
      expect(await count('events.outbox WHERE id = $1 AND published_at IS NOT NULL', id)).toBe(1);
      expect((await http().post(`/api/v1/global/dead-letters/${dl.id}/discard`).set(as(await operator())).send({ reason: 'Again' }).expect(409)).body.code)
        .toBe('global.dead_letter_resolved');
    } finally {
      if (subs.includes(failing)) subs.pop();
    }
  });
});

describe('just-in-time staff access (NFR-SE-09, THR-054)', () => {
  let grant = '';
  it('a customer\'s data needs an approved, time-boxed grant decided by a second person', async () => {
    expect((await http().get(`/api/v1/global/tenants/${T_A}/support`).set(as(await operator())).expect(403)).body.code).toBe('global.access_grant_required');
    await http().post('/api/v1/global/access-grants').set(as(await operator()))
      .send({ tenant_id: T_A, scopes: ['support_read'], reason: 'short', duration_minutes: 30 }).expect(400);
    await http().post('/api/v1/global/access-grants').set(as(await operator()))
      .send({ tenant_id: T_A, scopes: ['support_read'], reason: 'Investigating a support ticket', duration_minutes: 300 }).expect(400);
    const r = await http().post('/api/v1/global/access-grants').set(as(await operator()))
      .send({ tenant_id: T_A, scopes: ['support_read', 'event_replay'], reason: 'Investigating support ticket 4711', duration_minutes: 30 }).expect(201);
    grant = r.body.data.id;
    expect(r.body.data).toMatchObject({ status: 'requested', tenant_id: T_A, scopes: ['event_replay', 'support_read'] });
    await http().post(`/api/v1/global/access-grants/${grant}/decision`).set(as(await operator())).send({ approve: true, reason: 'Self approval' }).expect(403);
    const admins = (await http().get('/api/v1/global/notifications').set(as(await admin())).expect(200)).body.data;
    expect(admins.map((x: { kind: string }) => x.kind)).toContain('staff_access.requested');
    const d = await http().post(`/api/v1/global/access-grants/${grant}/decision`).set(as(await admin())).send({ approve: true, reason: 'Ticket confirmed' }).expect(200);
    expect(d.body.data).toMatchObject({ status: 'approved' });
    expect(new Date(d.body.data.expires_at).getTime() - new Date(d.body.data.starts_at).getTime()).toBe(30 * 60_000);
    const s = await http().get(`/api/v1/global/tenants/${T_A}/support`).set(as(await operator())).expect(200);
    expect(s.body.data).toMatchObject({ tenant_id: T_A, tenant: expect.objectContaining({ status: 'active' }) });
    expect(JSON.stringify(s.body.data)).not.toMatch(/@a\.test/);
    expect((await http().get(`/api/v1/global/tenants/${T_B}/support`).set(as(await operator())).expect(403)).body.code).toBe('global.access_grant_required');
    expect((await http().get(`/api/v1/global/tenants/${T_A}/support`).set(as(await admin())).expect(403)).body.code).toBe('global.access_grant_required');
    expect(await count(`compliance.audit_events WHERE tenant_id IS NULL AND action = 'global.tenant.support_viewed'`)).toBe(1);
  });

  it('the customer sees every grant on its tenant and is told when one is approved', async () => {
    await relay().drain();
    const g = (await http().get('/api/v1/compliance/staff-access-grants').set(as(await owner())).expect(200)).body.data;
    expect(g).toEqual([expect.objectContaining({ id: grant, reason: 'Investigating support ticket 4711', status: 'approved' })]);
    await http().get('/api/v1/compliance/staff-access-grants').set(as(await author())).expect(403);
    const n = (await http().get('/api/v1/notifications').set(as(await officer())).expect(200)).body.data;
    expect(n.map((x: { kind: string }) => x.kind)).toContain('staff_access.granted');
  });

  it('a grant ends early when revoked', async () => {
    await http().post(`/api/v1/global/access-grants/${grant}/revocation`).set(as(await operator())).send({ reason: 'Ticket resolved' }).expect(200);
    await http().get(`/api/v1/global/tenants/${T_A}/support`).set(as(await operator())).expect(403);
    const list = (await http().get('/api/v1/global/access-grants?status=revoked').set(as(await admin())).expect(200)).body.data;
    expect(list.map((x: { id: string }) => x.id)).toContain(grant);
  });
});

describe('the tenant-wide publishing kill switch', () => {
  it('the tenant owner stops and resumes publishing; THYRON\'s suspension only THYRON lifts', async () => {
    await http().put('/api/v1/publishing/suspension').set(as(await author())).send({ suspended: true, reason: 'Account compromise' }).expect(403);
    await http().put('/api/v1/publishing/suspension').set(as(await owner())).send({ suspended: true, reason: 'Account compromise' }).expect(200);
    expect((await http().get('/api/v1/publishing/suspension').set(as(await author())).expect(200)).body.data).toMatchObject({ suspended: true, by_staff: false });
    await http().put('/api/v1/publishing/suspension').set(as(await owner())).send({ suspended: false, reason: 'Account secured' }).expect(200);
    await http().put(`/api/v1/global/tenants/${T_A}/publishing-suspension`).set(as(await operator())).send({ suspended: true, reason: 'Abuse report under review' }).expect(200);
    expect((await http().put('/api/v1/publishing/suspension').set(as(await owner())).send({ suspended: false, reason: 'We disagree' }).expect(403)).body.code)
      .toBe('publishing.suspended_by_staff');
    await http().put(`/api/v1/global/tenants/${T_A}/publishing-suspension`).set(as(await operator())).send({ suspended: false, reason: 'Review completed' }).expect(200);
    expect((await http().get('/api/v1/publishing/suspension').set(as(await owner())).expect(200)).body.data).toMatchObject({ suspended: false });
    await relay().drain();
    const n = (await http().get('/api/v1/notifications').set(as(await owner())).expect(200)).body.data;
    expect(n.map((x: { kind: string }) => x.kind)).toContain('publishing.suspended');
  });
});

describe('data subject requests (spec 22 §5)', () => {
  let dsr = '';
  it('locates, exports and erases the subject, recording each step', async () => {
    const r = await http().post('/api/v1/compliance/data-subject-requests').set(as(await officer())).send({ request_type: 'access', subject_ref: 'SUBJ-M18' }).expect(201);
    dsr = r.body.data.id;
    expect((await http().post(`/api/v1/compliance/data-subject-requests/${dsr}/subject-search`).set(as(await officer())).send({ email: 'subject-m18@a.test' }).expect(409)).body.code)
      .toBe('compliance.identity_unverified');
    await http().patch(`/api/v1/compliance/data-subject-requests/${dsr}`).set(as(await officer())).send({ status: 'verifying' }).expect(200);
    await http().patch(`/api/v1/compliance/data-subject-requests/${dsr}`).set(as(await officer())).send({ identity_verified: true, status: 'in_progress' }).expect(200);
    await http().post(`/api/v1/compliance/data-subject-requests/${dsr}/subject-search`).set(as(await owner())).send({ email: 'subject-m18@a.test' }).expect(403);
    const found = await http().post(`/api/v1/compliance/data-subject-requests/${dsr}/subject-search`).set(as(await officer())).send({ email: 'SUBJECT-M18@a.test' }).expect(200);
    expect(found.body.data.user_ids).toEqual([SUBJECT]);
    expect(found.body.data.results).toEqual(expect.arrayContaining([expect.objectContaining({ table_name: 'identity.memberships', records: 1, data_class: 'identity_accounts' })]));
    const ex = await http().post(`/api/v1/compliance/data-subject-requests/${dsr}/subject-export`).set(as(await officer())).send({ user_id: SUBJECT }).expect(200);
    const lines = ex.body.data.body.trim().split('\n').map((l: string) => JSON.parse(l));
    expect(lines).toEqual(expect.arrayContaining([{ table: 'identity.users', record: expect.objectContaining({ email: 'subject-m18@a.test' }) }]));
    expect(ex.body.data.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await http().post(`/api/v1/compliance/data-subject-requests/${dsr}/erasure`).set(as(await officer())).send({ user_id: SUBJECT, confirm: true }).expect(409)).body.code)
      .toBe('compliance.dsr_type');
    const audit = (await h.admin.query(`SELECT details::text AS d FROM compliance.audit_events WHERE action = 'compliance.dsr.subject_located'`)).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].d).not.toContain('subject-m18@a.test');
  });

  it('erases on an erasure request; accountability records keep the pseudonymous id', async () => {
    const r = await http().post('/api/v1/compliance/data-subject-requests').set(as(await officer())).send({ request_type: 'erasure', subject_ref: 'SUBJ-M18-E' }).expect(201);
    const id = r.body.data.id;
    await http().patch(`/api/v1/compliance/data-subject-requests/${id}`).set(as(await officer())).send({ status: 'verifying' }).expect(200);
    await http().patch(`/api/v1/compliance/data-subject-requests/${id}`).set(as(await officer())).send({ identity_verified: true, status: 'in_progress' }).expect(200);
    await http().post(`/api/v1/compliance/data-subject-requests/${id}/erasure`).set(as(await officer())).send({ user_id: SUBJECT }).expect(400);
    const e = await http().post(`/api/v1/compliance/data-subject-requests/${id}/erasure`).set(as(await officer())).send({ user_id: SUBJECT, confirm: true }).expect(200);
    expect(e.body.data).toMatchObject({ user_id: SUBJECT, identity_anonymised: true, memberships_revoked: 1 });
    expect((await h.admin.query('SELECT email, display_name FROM identity.users WHERE id = $1', [SUBJECT])).rows[0])
      .toEqual({ email: `erased-${SUBJECT}@erased.invalid`, display_name: null });
    const steps = (await http().get(`/api/v1/compliance/data-subject-requests/${id}/actions`).set(as(await officer())).expect(200)).body.data;
    expect(steps.map((s: { action: string }) => s.action)).toEqual(['erased']);
    expect((await http().get(`/api/v1/compliance/data-subject-requests/${dsr}/actions`).set(as(await officer())).expect(200)).body.data.map((s: { action: string }) => s.action))
      .toEqual(['located', 'exported']);
  });
});

describe('scheduled operations', () => {
  it('retention runs for every data class and is recorded for the customer', async () => {
    const out = await ops().runRetention();
    expect(out.length).toBeGreaterThanOrEqual(2);
    const runs = (await http().get('/api/v1/compliance/retention-runs?limit=50').set(as(await officer())).expect(200)).body.data;
    expect(new Set(runs.map((r: { data_class: string }) => r.data_class)).size).toBe(14);
    expect(runs.find((r: { data_class: string }) => r.data_class === 'observations')).toMatchObject({ action: 'delegated' });
    expect((await http().get('/api/v1/compliance/retention-reviews').set(as(await officer())).expect(200)).body.data).toEqual(expect.any(Array));
    expect(h.app.get<MetricsRegistry>(METRICS).render()).toMatch(/thyron_scheduled_job_last_success_timestamp_seconds\{job="retention"\} \d+/);
  });

  it('warns 30 and 7 days before an authorisation expires, and e-mails critical notices through the adapter', async () => {
    await h.admin.query(`INSERT INTO intelligence.legal_authorisations (id, tenant_id, workspace_id, reference, legal_basis, issuing_authority, purpose,
        permitted_modules, permits_individuals, subject_scope, valid_from, valid_until, status, recorded_by, verified_by, document_ref)
      VALUES ('a0000000-0000-0000-0000-0000001800f1', '${T_A}', '${W_A2}', 'WARRANT-M18', 'Statute 12 s.4', 'High Court', 'Threats to staff', '{crime_intel}', false,
        'Public posts', current_date - 1, current_date + 6, 'active', '11111111-0000-0000-0000-000000000003', '11111111-0000-0000-0000-000000000004', 'vault://docs/w-m18')`);
    const announced = await ops().checkExpiry();
    expect(announced).toEqual([expect.objectContaining({ authorisation_id: 'a0000000-0000-0000-0000-0000001800f1', threshold_days: 7, days_remaining: 6 })]);
    expect(await ops().checkExpiry()).toEqual([]);
    await relay().drain();
    const investigator = (await http().get('/api/v1/notifications').set(as(await h.token('idp|investigator'))).set('X-Workspace-Id', W_A2).expect(200)).body.data;
    expect(investigator).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'authorisation.expiring', params: expect.objectContaining({ days_remaining: 6 }) })]));
    const sent = await ops().sendEmails();
    expect(sent.sent).toBeGreaterThanOrEqual(1);
    expect(email.sent.map((m) => m.kind)).toEqual(expect.arrayContaining(['incident.declared', 'authorisation.expiring']));
    expect(email.sent.every((m) => m.to.endsWith('.test') && m.path.startsWith('/'))).toBe(true);
  });
});
