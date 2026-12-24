import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { MetricsRegistry, METRICS } from '../../src/metrics/registry';
import { MemoryEmailAdapter } from '../../src/notifications/notifications';
import { ReliabilityRunner } from '../../src/reliability/reliability.runner';
import { statusLinkToken } from '../../src/reliability/status-links';
import { startHarness, T_A, T_B, W_A1, type Harness } from './harness';

// Milestone M22, workstream D: reliability runs, service levels per edition, the status page and
// support tickets (migrations 0066-0068), through the API and the reliability worker.
let h: Harness;
const email = new MemoryEmailAdapter();
const LINK_SECRET = randomBytes(32).toString('base64url');   // generated at test time, never committed
const ADMIN2 = '99999999-0000-0000-0000-0000000022a2';

const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const owner = () => h.token('idp|owner-a');
const author = () => h.token('idp|author');
const reviewer = () => h.token('idp|reviewer');
const bUser = () => h.token('idp|b-user');
const admin = () => h.staffToken('staff|admin');
const admin2 = () => h.staffToken('staff|admin-m22');
const operator = () => h.staffToken('staff|operator');
const runner = () => h.app.get(ReliabilityRunner);
const metrics = () => h.app.get<MetricsRegistry>(METRICS);

const recordRun = (kind: string, check: string, result: string, env = 'staging', minutesAgo = 1) =>
  h.admin.query(`SELECT operations.record_reliability_run($1, $2, $3, 'eu-1', $4, now() - make_interval(mins => $5 + 1), now() - make_interval(mins => $5),
                 '{"seconds": 12}', NULL, 'it-m22', NULL)`, [kind, check, env, result, minutesAgo]);

beforeAll(async () => {
  process.env.STATUS_LINK_SECRET = LINK_SECRET;
  h = await startHarness({ staff: true, worker: true, emailAdapter: email,
    env: { STATUS_PAGE_ENABLED: 'true', STATUS_PAGE_URL: 'https://status.example.test', WORKER_DATABASE_URL: 'postgres://placeholder/thyron',
      PUBLISHING_RUN_ON_REQUEST: 'false', MONITORING_RUN_ON_REQUEST: 'false', DATA_EXPORT_RUN_ON_REQUEST: 'false' } });
  await h.admin.query(`INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status)
                       VALUES ('${ADMIN2}', 'staff|admin-m22', 'Second Admin M22', 'human', 'platform_super_admin', 'active')`);
  // The reliability scripts record their runs on their own login (thyron_reliability); the test's superuser stands in.
  await h.admin.query(`SELECT set_config('app.tenant_id', '', false)`);
});
afterAll(async () => { await h?.close(); delete process.env.STATUS_LINK_SECRET; });

describe('reliability runs and their gauges', () => {
  it('staff read the latest result of every check and the recorded runs; the worker turns them into the alerts\' gauges', async () => {
    await h.admin.query('SET ROLE thyron_reliability');
    await recordRun('restore_test', 'scheduled_restore', 'passed', 'staging', 30);
    await recordRun('chaos', 'pod_loss', 'passed');
    await recordRun('chaos', 'database_failover', 'failed');
    await recordRun('synthetic', 'sign_in', 'passed', 'production', 2);
    await recordRun('synthetic', 'dashboard', 'failed', 'production', 1);
    await h.admin.query('RESET ROLE');
    const summary = (await http().get('/api/v1/global/reliability/summary').set(as(await operator())).expect(200)).body.data;
    expect(summary).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'chaos', check_name: 'database_failover', last_result: 'failed', runs_30d: 1, passed_30d: 0 }),
      expect.objectContaining({ kind: 'synthetic', check_name: 'sign_in', environment: 'production', last_result: 'passed' })]));
    const runs = (await http().get('/api/v1/global/reliability/runs?kind=chaos').set(as(await operator())).expect(200)).body.data;
    expect(runs.map((r: { check_name: string }) => r.check_name).sort()).toEqual(['database_failover', 'pod_loss']);
    expect((await http().get('/api/v1/global/reliability/runs?kind=magic').set(as(await operator())).expect(400)).body.code).toBe('request.invalid');
    expect((await http().get('/api/v1/global/reliability/summary').set(as(await owner()))).status).toBe(401);

    await runner().sampleGauges();
    const text = metrics().render();
    expect(text).toContain('thyron_restore_check_last_result{check="scheduled_restore",environment="staging"} 1');
    expect(text).toContain('thyron_chaos_test_last_result{environment="staging",experiment="database_failover"} 0');
    expect(text).toContain('thyron_synthetic_journey_last_result{environment="production",journey="dashboard"} 0');
    expect(text).toMatch(/thyron_synthetic_journey_runs_30d\{environment="production",journey="sign_in"\} 1/);
    expect(text).toMatch(/thyron_edition_availability_objective\{edition="national",status="placeholder"\} 0\.99/);
  });

  it('a production database failover is never recorded', async () => {
    await h.admin.query('SET ROLE thyron_reliability');
    await expect(recordRun('chaos', 'database_failover', 'passed', 'production')).rejects.toThrow();
    await h.admin.query('RESET ROLE');
  });
});

describe('service levels per edition (two people, D-45)', () => {
  let proposal: string;
  it('lists the placeholders; one super administrator proposes, the same one cannot approve, another does', async () => {
    const levels = (await http().get('/api/v1/global/service-levels').set(as(await operator())).expect(200)).body.data;
    expect(levels.filter((l: { status: string }) => l.status === 'placeholder')).toHaveLength(5);
    const body = { edition: 'national', availability_objective: 0.999, response_minutes: { sev1: 15, sev2: 60, sev3: 480, sev4: 1440 },
      update_minutes: { sev1: 30, sev2: 120 }, support_coverage: '24x7', reason: 'Approved by the owner for the launch' };
    expect((await http().post('/api/v1/global/service-levels').set(as(await operator())).send(body)).status).toBe(403);
    const p = await http().post('/api/v1/global/service-levels').set(as(await admin())).send(body).expect(201);
    proposal = p.body.data.id;
    expect(p.body.data).toMatchObject({ edition: 'national', status: 'proposed', availability_objective: 0.999 });
    const self = await http().post(`/api/v1/global/service-levels/${proposal}/decision`).set(as(await admin())).send({ approve: true, reason: 'Looks right to me' });
    expect(self.status).toBe(403);
    expect(self.body.code).toBe('global.two_person_rule');
    const ok = await http().post(`/api/v1/global/service-levels/${proposal}/decision`).set(as(await admin2())).send({ approve: true, reason: 'Second pair of eyes' }).expect(200);
    expect(ok.body.data.status).toBe('approved');
    const audit = await h.admin.query(`SELECT action FROM compliance.audit_events WHERE object_id = $1 ORDER BY occurred_at, seq`, [proposal]);
    expect(audit.rows.map((r) => r.action)).toEqual(['global.service_level.proposed', 'global.service_level.approved']);
  });
});

describe('support tickets', () => {
  let ticket: string;
  it('a customer opens a ticket from the portal; staff are notified, see its SLA timer, assign and answer it', async () => {
    const t = await http().post('/api/v1/support/tickets').set(as(await author())).set('X-Workspace-Id', W_A1)
      .send({ subject: 'Publishing queue stuck', description: 'Nothing has been published since this morning.', priority: 'sev2', category: 'outage' }).expect(201);
    ticket = t.body.data.id;
    // Tenant A is national: the level approved above is in force, so the customer sees its due time.
    expect(t.body.data).toMatchObject({ reference: expect.stringMatching(/^TKT-\d{6}$/), status: 'new', service_level_status: 'approved' });
    expect(t.body.data.response_due_at).not.toBeNull();
    expect(t.body.data).not.toHaveProperty('assigned_to');
    const staff = (await http().get('/api/v1/global/support/tickets?status=active').set(as(await operator())).expect(200)).body.data;
    expect(staff.find((x: { id: string }) => x.id === ticket)).toMatchObject({ tenant_id: T_A, sla_state: 'response_running', priority: 'sev2' });
    const assignees = (await http().get('/api/v1/global/support/assignees').set(as(await operator())).expect(200)).body.data;
    const me = assignees.find((a: { display_name: string }) => a.display_name === 'Staff Operator').operator_id;
    await http().post(`/api/v1/global/support/tickets/${ticket}/changes`).set(as(await operator())).send({ assigned_to: me, status: 'open' }).expect(200);
    await http().post(`/api/v1/global/support/tickets/${ticket}/messages`).set(as(await operator())).send({ body: 'Seen: investigating the queue.', internal: true }).expect(201);
    const answered = await http().post(`/api/v1/global/support/tickets/${ticket}/messages`).set(as(await operator()))
      .send({ body: 'We are looking into it and will update you within the hour.' }).expect(201);
    expect(answered.body.data.first_response_at).not.toBeNull();
    expect(answered.body.data.notes).toHaveLength(1);
    const audit = await h.admin.query(`SELECT action FROM compliance.audit_events WHERE object_id = $1 ORDER BY occurred_at, seq`, [ticket]);
    expect(audit.rows.map((r) => r.action)).toEqual(['support.ticket.opened', 'global.support.ticket_changed', 'global.support.note_added', 'global.support.message_sent']);
  });

  it('the customer sees the conversation but never the internal note or the assignee; another workspace\'s person and another tenant see nothing', async () => {
    const mine = (await http().get(`/api/v1/support/tickets/${ticket}`).set(as(await author())).set('X-Workspace-Id', W_A1).expect(200)).body.data;
    expect(mine.events.filter((e: { kind: string; actor_type: string }) => e.kind === 'message' && e.actor_type === 'operator')).toHaveLength(1);
    expect(JSON.stringify(mine)).not.toContain('Seen: investigating');
    expect(mine).not.toHaveProperty('notes');
    expect((await http().get(`/api/v1/support/tickets/${ticket}`).set(as(await reviewer())).set('X-Workspace-Id', W_A1)).status).toBe(404);
    expect((await http().get(`/api/v1/support/tickets/${ticket}`).set(as(await bUser()))).status).toBe(404);
    expect((await http().get('/api/v1/support/tickets').set(as(await bUser())).expect(200)).body.data).toEqual([]);
    // The tenant owner follows every ticket of the customer.
    expect((await http().get('/api/v1/support/tickets').set(as(await owner())).expect(200)).body.data.map((x: { id: string }) => x.id)).toContain(ticket);
  });

  it('links to a status-page incident, escalates, and the customer replies and closes', async () => {
    const inc = await http().post('/api/v1/global/status/incidents').set(as(await operator())).send({ impact: 'major', status: 'investigating',
      components: ['publishing'], title: { en: 'Publishing delayed', fr: 'Publication retardée', ar: 'تأخر النشر' }, message: { en: 'We are investigating.' }, publish: true })
      .expect(201);
    const linked = await http().put(`/api/v1/global/support/tickets/${ticket}/status-incident`).set(as(await operator()))
      .send({ status_incident_id: inc.body.data.id }).expect(200);
    expect(linked.body.data.status_incident_id).toBe(inc.body.data.id);
    expect((await http().get(`/api/v1/global/status/incidents/${inc.body.data.id}`).set(as(await operator())).expect(200)).body.data.tickets).toHaveLength(1);
    const esc = await http().post(`/api/v1/global/support/tickets/${ticket}/escalation`).set(as(await operator())).send({ reason: 'Affects every publication' }).expect(200);
    expect(esc.body.data.escalation_level).toBe(1);
    await http().post(`/api/v1/support/tickets/${ticket}/messages`).set(as(await author())).set('X-Workspace-Id', W_A1).send({ body: 'Thanks, it works again.' }).expect(201);
    const closed = await http().post(`/api/v1/support/tickets/${ticket}/closure`).set(as(await author())).set('X-Workspace-Id', W_A1).expect(200);
    expect(closed.body.data.status).toBe('closed');
  });

  it('refuses an unknown priority and a ticket of another customer by id', async () => {
    expect((await http().post('/api/v1/support/tickets').set(as(await bUser())).send({ subject: 'Hello there', description: 'A long enough description', priority: 'p1' })).status)
      .toBe(400);
    expect((await http().post(`/api/v1/support/tickets/${ticket}/messages`).set(as(await bUser())).send({ body: 'Let me in' })).status).toBe(404);
    expect((await http().get('/api/v1/support/service-level-reports').set(as(await bUser()))).status).toBe(403);
    expect((await http().get('/api/v1/support/service-level-reports').set(as(await owner())).expect(200)).body.data).toEqual([]);
    void T_B;
  });
});

describe('the status page', () => {
  it('serves its content publicly; staff drafts stay off it', async () => {
    await http().post('/api/v1/global/status/incidents').set(as(await operator())).send({ impact: 'minor', status: 'investigating', components: ['api'],
      title: { en: 'Draft only' }, message: { en: 'Not yet' } }).expect(201);
    const feed = (await http().get('/api/v1/status/feed').expect(200)).body.data;
    expect(feed.components).toHaveLength(7);
    expect(feed.incidents.map((i: { title: { en?: string } }) => i.title.en)).toEqual(['Publishing delayed']);
    expect(feed.components.find((c: { code: string }) => c.code === 'publishing').status).toBe('degraded');
  });

  it('subscribes by double opt-in: the link arrives by e-mail only, confirms, and unsubscribes', async () => {
    const a = await http().post('/api/v1/status/subscriptions').send({ email: 'Watcher@Example.TEST', language: 'fr' }).expect(202);
    expect(a.body.data).toEqual({ status: 'confirmation_sent' });
    await runner().sendStatusEmails();
    const again = await http().post('/api/v1/status/subscriptions').send({ email: 'watcher@example.test', language: 'fr' }).expect(202);
    expect(again.body.data).toEqual(a.body.data);
    await runner().sendStatusEmails();
    const confirm = email.sent.filter((n) => n.kind === 'status.subscription_confirm' && n.to === 'watcher@example.test');
    expect(confirm.length).toBe(2);
    const link = String(confirm[confirm.length - 1]!.params.confirm_link);
    expect(link).toMatch(/^https:\/\/status\.example\.test\/fr\/subscription\/confirm#[A-Za-z0-9_-]{43}$/);
    const token = link.split('#')[1]!;
    // The first e-mail's link was replaced by the second subscription.
    const old = String(confirm[0]!.params.confirm_link).split('#')[1]!;
    expect((await http().post('/api/v1/status/subscriptions/confirmation').send({ token: old })).status).toBe(404);
    await http().post('/api/v1/status/subscriptions/confirmation').send({ token }).expect(200);
    const counts = (await http().get('/api/v1/global/status/subscribers').set(as(await operator())).expect(200)).body.data;
    expect(counts.confirmed).toBe(1);
    // An update to a published incident is e-mailed in the subscriber's language, with an unsubscribe link derived again.
    const list = (await http().get('/api/v1/global/status/incidents?state=open').set(as(await operator())).expect(200)).body.data;
    await http().post(`/api/v1/global/status/incidents/${list[0].id}/updates`).set(as(await operator()))
      .send({ status: 'resolved', message: { en: 'Fixed.', fr: 'Corrigé.' } }).expect(201);
    await runner().sendStatusEmails();
    const update = email.sent.find((n) => n.kind === 'status.incident_update' && n.to === 'watcher@example.test')!;
    expect(update.params).toMatchObject({ language: 'fr', message: 'Corrigé.', title: 'Publication retardée', status: 'resolved' });
    const subId = (await h.admin.query(`SELECT id FROM status.subscribers WHERE email = 'watcher@example.test'`)).rows[0].id;
    expect(String(update.params.unsubscribe_link)).toBe(`https://status.example.test/fr/subscription/cancel#${statusLinkToken(LINK_SECRET, subId)}`);
    await http().post('/api/v1/status/subscriptions/cancellation').send({ token }).expect(200);
    expect((await h.admin.query(`SELECT unsubscribed_at FROM status.subscribers WHERE id = $1`, [subId])).rows[0].unsubscribed_at).not.toBeNull();
    // No address and no link is ever in the audit log or the logs.
    expect(h.logs.join('\n')).not.toContain(token);
    expect(h.logs.join('\n')).not.toContain('watcher@example.test');
  });

  it('staff override a component, audited; the worker refreshes automated health from the journeys', async () => {
    await http().put('/api/v1/global/status/components/website/override').set(as(await operator()))
      .send({ status: 'maintenance', reason: 'Planned DNS change' }).expect(200);
    const tick = await runner().tick();
    expect(tick.components).toBe(7);
    const comps = (await http().get('/api/v1/global/status/components').set(as(await operator())).expect(200)).body.data;
    expect(comps.find((c: { code: string }) => c.code === 'website')).toMatchObject({ override_status: 'maintenance' });
    // sign_in passed, dashboard failed in the last 30 minutes: the web application is degraded.
    expect(comps.find((c: { code: string }) => c.code === 'web_application').automated_status).not.toBe('unknown');
    const audit = await h.admin.query(`SELECT count(*) AS n FROM compliance.audit_events WHERE action = 'global.status.component_overridden'`);
    expect(Number(audit.rows[0].n)).toBe(1);
  });

  it('publishes nothing until a host is configured', async () => {
    expect(await runner().publishStatus()).toBe(false);
  });
});
