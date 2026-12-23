import request from 'supertest';
import { MonitoringRunner } from '../../src/intelligence/monitoring.runner';
import { startHarness, W_A1, type Harness } from './harness';

// Milestone M9 part 1: public-information monitoring and analytics through
// the API (F-012, I-013, I-015, I-018; specification 19 §2, §5, §8; ADR-0032).
let h: Harness;
const TENANT = 'a0000000-0000-0000-0000-000000000000';
const W_A2 = 'a0000000-0000-0000-0000-00000000a002';
const http = () => request(h.app.getHttpServer());
const as = (t: string, ws = W_A2) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': ws });
const runner = () => h.app.get(MonitoringRunner);
const tok = (sub: string) => h.token(sub);
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const inDays = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString();
const sha = (c: string) => c.repeat(64);
const events = async (type: string) => (await h.admin.query('SELECT aggregate_id, payload FROM events.outbox WHERE event_type = $1 ORDER BY id', [type])).rows;

beforeAll(async () => {
  h = await startHarness({ worker: true, env: { MONITORING_RUN_ON_REQUEST: 'false', PUBLISHING_RUN_ON_REQUEST: 'false' } });
  await h.admin.query(`
    INSERT INTO identity.users (id, external_identity_id, email) VALUES
      ('11111111-0000-0000-0000-0000000019a1', 'idp|ao-1', 'ao1@a.test'), ('11111111-0000-0000-0000-0000000019a2', 'idp|ao-2', 'ao2@a.test'),
      ('11111111-0000-0000-0000-0000000019c1', 'idp|co-a', 'co@a.test'), ('11111111-0000-0000-0000-0000000019e1', 'idp|analyst-a2', 'an2@a.test'),
      ('11111111-0000-0000-0000-0000000019e2', 'idp|analyst-a1', 'an1@a.test'), ('11111111-0000-0000-0000-0000000019d1', 'idp|admin-a2', 'ad2@a.test');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
      ('${TENANT}', '11111111-0000-0000-0000-0000000019a1', NULL, 'authorisation_officer'),
      ('${TENANT}', '11111111-0000-0000-0000-0000000019a2', NULL, 'authorisation_officer'),
      ('${TENANT}', '11111111-0000-0000-0000-0000000019c1', NULL, 'compliance_officer'),
      ('${TENANT}', '11111111-0000-0000-0000-0000000019e1', '${W_A2}', 'analyst'),
      ('${TENANT}', '11111111-0000-0000-0000-0000000019e2', '${W_A1}', 'analyst'),
      ('${TENANT}', '11111111-0000-0000-0000-0000000019d1', '${W_A2}', 'client_admin');
    INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
    VALUES ('${TENANT}', 'a0000000-0000-0000-0000-0000000e0001', 'psi');`);
});
afterAll(async () => { await h.close(); });

describe('analytics (F-012)', () => {
  it('is refused while the module is not entitled, and its metrics are null, never zero, when no platform reported them', async () => {
    const t = await tok('idp|analyst-a1');
    const off = await http().get('/api/v1/analytics/overview').set(as(t, W_A1));
    expect(off.status).toBe(403);
    expect(off.body.code).toBe('commercial.module_not_enabled');
    await h.admin.query(`INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code) VALUES ('${TENANT}', 'a0000000-0000-0000-0000-0000000e0001', 'analytics')`);
    const on = await http().get('/api/v1/analytics/overview?period=last_7_days').set(as(t, W_A1));
    expect(on.status).toBe(200);
    expect(on.body.data).toMatchObject({ workspace_id: W_A1, period: 'last_7_days', accounts_connected: 1, impressions: null, engagements: null });
    const accounts = await http().get('/api/v1/analytics/accounts').set(as(t, W_A1));
    expect(accounts.body.data).toEqual([expect.objectContaining({ account_id: 'a0000000-0000-0000-0000-00000000ac01', source: 'thyron',
      metrics: { publications: 0, impressions: null, engagements: null } })]);
    expect((await http().get('/api/v1/analytics/overview?period=custom').set(as(t, W_A1))).status).toBe(400);
  });

  it('sums each account\'s and each item\'s metrics of the period in their own workspace only (migration 0033)', async () => {
    const A_ACCOUNT = 'a0000000-0000-0000-0000-00000000ac01';
    const A_ITEM = 'a0000000-0000-0000-0000-00000000c001';
    const t = await tok('idp|analyst-a1');
    const before = await http().get(`/api/v1/analytics/accounts/${A_ACCOUNT}`).set(as(t, W_A1));
    expect(before.body.data).toMatchObject({ source: 'thyron', metrics: { impressions: null, engagements: null } });
    // As the analytics collectors would have written them (superuser, past record_metric's own checks), with rows that must not count.
    await h.admin.query(`INSERT INTO analytics.metrics (tenant_id, workspace_id, metric_code, dimension, value, measured_at) VALUES
      ($1, $2, 'impressions', jsonb_build_object('account_id', $4::text), 100, now() - interval '1 day'),
      ($1, $2, 'impressions', jsonb_build_object('account_id', $4::text, 'platform', 'x'), 20, now() - interval '20 days'),
      ($1, $2, 'impressions', jsonb_build_object('account_id', $4::text), 7, now() - interval '40 days'),
      ($1, $2, 'engagements', jsonb_build_object('account_id', $4::text, 'asset_id', $5::text), 9, now() - interval '2 days'),
      ($1, $2, 'impressions', jsonb_build_object('asset_id', $5::text), 300, now() - interval '3 days'),
      ($1, $2, 'impressions', jsonb_build_object('account_id', upper($4::text)), 1000, now() - interval '1 day'),
      ($1, $3, 'impressions', jsonb_build_object('account_id', $4::text, 'asset_id', $5::text), 5000, now() - interval '1 day'),
      ($6, $7, 'impressions', jsonb_build_object('account_id', $4::text, 'asset_id', $5::text), 9000, now() - interval '1 day')`,
    [TENANT, W_A1, W_A2, A_ACCOUNT, A_ITEM, 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001']);
    const one = await http().get(`/api/v1/analytics/accounts/${A_ACCOUNT}`).set(as(t, W_A1));
    expect(one.status).toBe(200);
    expect(one.body.data).toMatchObject({ account_id: A_ACCOUNT, period: 'last_30_days', source: 'platform_api',
      metrics: { publications: 0, impressions: 120, engagements: 9 } });
    const week = await http().get(`/api/v1/analytics/accounts?period=last_7_days`).set(as(t, W_A1));
    expect(week.body.data).toEqual([expect.objectContaining({ account_id: A_ACCOUNT, metrics: { publications: 0, impressions: 100, engagements: 9 } })]);
    const items = await http().get('/api/v1/analytics/content').set(as(t, W_A1));
    expect(items.status).toBe(200);
    expect(items.body.data.find((r: { asset_id: string }) => r.asset_id === A_ITEM)).toMatchObject({ impressions: 300, engagements: 9, publications: 0 });
    // Another workspace of the same tenant neither sees the account nor counts its rows for it.
    const t2 = await tok('idp|analyst-a2');
    expect((await http().get(`/api/v1/analytics/accounts/${A_ACCOUNT}`).set(as(t2))).status).toBe(404);
    const a2 = await http().get('/api/v1/analytics/content').set(as(t2));
    expect(a2.body.data.map((r: { asset_id: string }) => r.asset_id)).not.toContain(A_ITEM);
    await h.admin.query(`DELETE FROM analytics.metrics WHERE dimension ? 'account_id' OR dimension ? 'asset_id'`);
  });

  it('builds a report from the catalogue with only aggregates of the workspace\'s own data', async () => {
    const t = await tok('idp|analyst-a1');
    const body = { workspace_id: W_A1, report_type: 'communications_summary', title: 'December summary' };
    expect((await http().post('/api/v1/analytics/reports').set(as(t, W_A1)).send(body)).status).toBe(400);
    const voter = await http().post('/api/v1/analytics/reports').set(as(t, W_A1)).set('Idempotency-Key', 'rep-voters-1')
      .send({ ...body, report_type: 'voter_segments' });
    expect(voter.status).toBe(400);
    const author = await http().post('/api/v1/analytics/reports').set(as(await tok('idp|author'), W_A1)).set('Idempotency-Key', 'rep-author-1').send(body);
    expect(author.status).toBe(403);
    const r = await http().post('/api/v1/analytics/reports').set(as(t, W_A1)).set('Idempotency-Key', 'rep-dec-0001').send(body);
    expect(r.status).toBe(202);
    expect(r.body.data).toMatchObject({ status: 'requested', report_type: 'communications_summary', requested_by: '11111111-0000-0000-0000-0000000019e2' });
    const again = await http().post('/api/v1/analytics/reports').set(as(t, W_A1)).set('Idempotency-Key', 'rep-dec-0001').send(body);
    expect(again.body.data.id).toBe(r.body.data.id);
    expect(await runner().drain()).toBe(1);
    const got = await http().get(`/api/v1/analytics/reports/${r.body.data.id}`).set(as(t, W_A1));
    expect(got.body.data.status).toBe('ready');
    expect(got.body.data.data).toMatchObject({ report_type: 'communications_summary', publications: 0, items_by_status: expect.any(Object) });
    const text = JSON.stringify(got.body.data.data);
    expect(text).not.toMatch(/idp\||@a\.test|Author/);
    expect(await events('analytics.report.ready')).toEqual([expect.objectContaining({ aggregate_id: r.body.data.id })]);
    // Another workspace's analyst does not see it.
    const other = await http().get(`/api/v1/analytics/reports/${r.body.data.id}`).set(as(await tok('idp|analyst-a2')));
    expect(other.status).toBe(404);
  });
});

describe('legal authorisations, sources and collection (spec 19 §5, I-018)', () => {
  let personAuth: string;
  let source: string;
  let personTask: string;

  it('records an authorisation as pending, and only a second person activates it', async () => {
    const ao1 = await tok('idp|ao-1');
    const rec = await http().post('/api/v1/intelligence/legal-authorisations').set(as(ao1)).send({
      workspace_id: W_A2, reference: 'W-19', legal_basis: 'Act s.5', issuing_authority: 'High Court', purpose: 'Flood fraud inquiry',
      permitted_modules: ['crime_intel', 'psi'], permits_individuals: true, subject_scope: 'Named suspects in case 2026-19', valid_from: day(0),
      valid_until: day(30), document_ref: 'dms://w-19', volume_threshold: 3 });
    expect(rec.status).toBe(201);
    expect(rec.body.data).toMatchObject({ status: 'pending', recorded_by: '11111111-0000-0000-0000-0000000019a1', verified_by: null });
    personAuth = rec.body.data.id;
    const self = await http().post(`/api/v1/intelligence/legal-authorisations/${personAuth}/verification`).set(as(ao1)).send({ decision: 'activate' });
    expect(self.status).toBe(403);
    expect(self.body.code).toBe('intelligence.same_person');
    expect((await http().post(`/api/v1/intelligence/legal-authorisations/${personAuth}/verification`).set(as(await tok('idp|investigator'))).send({ decision: 'activate' })).status).toBe(403);
    expect((await http().post(`/api/v1/intelligence/legal-authorisations/${personAuth}/verification`).set(as(await tok('idp|ao-2'))).send({ decision: 'reject' })).status).toBe(400);
    const ok = await http().post(`/api/v1/intelligence/legal-authorisations/${personAuth}/verification`).set(as(await tok('idp|ao-2')))
      .send({ decision: 'activate', note: 'Checked against the court register' });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ status: 'active', verified_by: '11111111-0000-0000-0000-0000000019a2' });
    expect(await events('intelligence.authorisation.activated')).toEqual([expect.objectContaining({ aggregate_id: personAuth })]);
  });

  it('lets the workspace\'s administrators register sources with their terms', async () => {
    expect((await http().post('/api/v1/intelligence/sources').set(as(await tok('idp|investigator'))).send({ workspace_id: W_A2, source_type: 'news_media',
      name: 'Daily News', access_terms: 'Public RSS feed', reliability: 'B' })).status).toBe(403);
    const s = await http().post('/api/v1/intelligence/sources').set(as(await tok('idp|admin-a2'))).send({ workspace_id: W_A2, source_type: 'news_media',
      name: 'Daily News', access_terms: 'Public RSS feed, terms of use 2026', reliability: 'B' });
    expect(s.status).toBe(201);
    source = s.body.data.id;
  });

  it('accepts only the closed query vocabulary: no voter or persuasion profile can be asked for (I-018)', async () => {
    const t = await tok('idp|investigator');
    const base = { workspace_id: W_A2, module_code: 'psi', purpose: 'Flood rumours in the north', ends_at: inDays(7) };
    const voters = await http().post('/api/v1/intelligence/collection-tasks').set(as(t)).send({ ...base, query_definition: { topics: ['election'], voter_segments: ['undecided'] } });
    expect(voters.status).toBe(400);
    const people = await http().post('/api/v1/intelligence/collection-tasks').set(as(t)).send({ ...base, query_definition: { subjects: ['Opposition leader'] } });
    expect(people.status).toBe(422);
    expect(people.body.code).toBe('intelligence.query_invalid');
    const ok = await http().post('/api/v1/intelligence/collection-tasks').set(as(t)).send({ ...base, query_definition: { topics: ['flood'], regions: ['north'] } });
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ status: 'draft', created_by: '11111111-0000-0000-0000-000000000003' });
  });

  it('activates collection only under a covering authorisation, and announces a refusal', async () => {
    const t = await tok('idp|investigator');
    const bare = await http().post('/api/v1/intelligence/collection-tasks').set(as(t)).send({ workspace_id: W_A2, module_code: 'crime_intel',
      purpose: 'Fraud topics', query_definition: { topics: ['fraud'] }, ends_at: inDays(7) });
    const refused = await http().post(`/api/v1/intelligence/collection-tasks/${bare.body.data.id}/activation`).set(as(t));
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('intelligence.authorisation_required');
    expect(await events('intelligence.collection.refused')).toEqual([expect.objectContaining({ aggregate_id: bare.body.data.id,
      payload: expect.objectContaining({ reason: 'intelligence.authorisation_required' }) })]);
    const long = await http().post('/api/v1/intelligence/collection-tasks').set(as(t)).send({ workspace_id: W_A2, module_code: 'crime_intel',
      purpose: 'Case 2026-19 suspects', query_definition: { subjects: ['Suspect 1'] }, targets_individuals: true, authorisation_id: personAuth, ends_at: inDays(60) });
    const outside = await http().post(`/api/v1/intelligence/collection-tasks/${long.body.data.id}/activation`).set(as(t));
    expect(outside.status).toBe(422);
    expect(outside.body.code).toBe('intelligence.outside_authorisation');
    const task = await http().post('/api/v1/intelligence/collection-tasks').set(as(t)).send({ workspace_id: W_A2, module_code: 'crime_intel',
      purpose: 'Case 2026-19 suspects', query_definition: { subjects: ['Suspect 1'] }, targets_individuals: true, authorisation_id: personAuth, ends_at: inDays(20) });
    personTask = task.body.data.id;
    const started = await http().post(`/api/v1/intelligence/collection-tasks/${personTask}/activation`).set(as(t));
    expect(started.status).toBe(200);
    expect(started.body.data).toMatchObject({ status: 'active', activated_by: '11111111-0000-0000-0000-000000000003' });
  });

  it('raises ALR-09 once a day when person-level collection passes the authorisation\'s threshold (I-015)', async () => {
    const item = (i: number) => ({ taskId: personTask, sourceId: source, observedAt: new Date(), language: 'en', contentRef: `obj://obs/${i}`, sha256: sha('d'),
      summary: 'Mention', credibility: 3, containsPersonalData: false });
    const results = [];
    for (let i = 1; i <= 5; i++) results.push(await runner().ingest(TENANT, W_A2, item(i)));
    expect(results.map((r) => r.alertId !== null)).toEqual([false, false, false, true, false]);
    expect(await events('intelligence.alert.raised')).toEqual([expect.objectContaining({ aggregate_id: results[3]!.alertId,
      payload: expect.objectContaining({ severity: 'high', rule_code: 'ALR-09', generated_by: 'rule' }) })]);
    const analyst = await tok('idp|analyst-a2');
    const list = await http().get('/api/v1/intelligence/alerts?severity=high&status=open').set(as(analyst));
    expect(list.body.data).toEqual([expect.objectContaining({ id: results[3]!.alertId, rule_code: 'ALR-09', collection_task_id: personTask })]);
    expect((await http().patch(`/api/v1/intelligence/alerts/${results[3]!.alertId}`).set(as(analyst)).send({ status: 'dismissed' })).status).toBe(409);
    const ack = await http().patch(`/api/v1/intelligence/alerts/${results[3]!.alertId}`).set(as(analyst)).send({ status: 'acknowledged' });
    expect(ack.body.data).toMatchObject({ status: 'acknowledged', triaged_by: '11111111-0000-0000-0000-0000000019e1' });
    expect((await http().patch(`/api/v1/intelligence/alerts/${results[3]!.alertId}`).set(as(await tok('idp|custodian'))).send({ status: 'closed' })).status).toBe(403);
  });

  it('deletes observations past retention unless a legal hold covers them (I-013)', async () => {
    const t = await tok('idp|investigator');
    const mk = async (purpose: string) => {
      const r = await http().post('/api/v1/intelligence/collection-tasks').set(as(t)).send({ workspace_id: W_A2, module_code: 'psi', purpose,
        query_definition: { keywords: ['dam'] }, ends_at: inDays(20) });
      await http().post(`/api/v1/intelligence/collection-tasks/${r.body.data.id}/activation`).set(as(t));
      return r.body.data.id as string;
    };
    const plain = await mk('Old dam coverage');
    const held = await mk('Held dam coverage');
    const old = new Date(Date.now() - 100 * 86400000);
    await runner().ingest(TENANT, W_A2, { taskId: plain, sourceId: source, observedAt: old, language: 'en', contentRef: 'obj://old', sha256: sha('b'),
      summary: 'Old', credibility: 3, containsPersonalData: false });
    await runner().ingest(TENANT, W_A2, { taskId: held, sourceId: source, observedAt: old, language: 'en', contentRef: 'obj://held', sha256: sha('c'),
      summary: 'Held', credibility: 3, containsPersonalData: false });
    await h.admin.query(`INSERT INTO compliance.legal_holds (tenant_id, scope, reason, placed_by) VALUES ($1, $2, 'Litigation hold', '11111111-0000-0000-0000-0000000019c1')`,
      [TENANT, JSON.stringify({ collection_task_id: held })]);
    const r = await runner().maintain();
    expect(r).toMatchObject({ observations_deleted: 1, observations_held: 1 });
    const left = (await h.admin.query(`SELECT content_ref FROM intelligence.observations WHERE content_ref IN ('obj://old', 'obj://held')`)).rows.map((x) => x.content_ref);
    expect(left).toEqual(['obj://held']);
  });

  it('stops every task relying on an authorisation when it is revoked', async () => {
    const co = await tok('idp|co-a');
    expect((await http().post(`/api/v1/intelligence/legal-authorisations/${personAuth}/revocation`).set(as(co)).send({ reason: 'no' })).status).toBe(400);
    const r = await http().post(`/api/v1/intelligence/legal-authorisations/${personAuth}/revocation`).set(as(co)).send({ reason: 'Inquiry closed by the court' });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ status: 'revoked', revoked_by: '11111111-0000-0000-0000-0000000019c1' });
    const task = await http().get(`/api/v1/intelligence/collection-tasks/${personTask}`).set(as(await tok('idp|investigator')));
    expect(task.body.data).toMatchObject({ status: 'stopped', stop_reason: 'Legal authorisation W-19 revoked' });
    expect((await events('intelligence.collection.stopped')).map((e) => e.aggregate_id)).toContain(personTask);
    await expect(runner().ingest(TENANT, W_A2, { taskId: personTask, sourceId: source, observedAt: new Date(), language: 'en', contentRef: 'obj://late',
      sha256: sha('e'), summary: null, credibility: null, containsPersonalData: false })).rejects.toMatchObject({ hint: 'intelligence.task_not_active' });
  });
});
