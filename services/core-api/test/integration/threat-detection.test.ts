import request from 'supertest';
import { MonitoringRunner } from '../../src/intelligence/monitoring.runner';
import { startHarness, T_A, W_A1, W_A2, type Harness } from './harness';

// Milestone M18 workstream F: minimum digital threat detection through the
// API (specification 19 §3; migration 0037): rules as data, indicators from
// the worker's round, analyst indicators, false positives, STIX 2.1 export,
// escalation of an alert to an incident and a case, and observations read
// in aggregate with an audited drill-down.
let h: Harness;
const http = () => request(h.app.getHttpServer());
const as = (t: string, ws = W_A2) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': ws });
const runner = () => h.app.get(MonitoringRunner);
const tok = (sub: string) => h.token(sub);
const inDays = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString();
const events = async (type: string) => (await h.admin.query('SELECT aggregate_id, payload FROM events.outbox WHERE event_type = $1 ORDER BY id', [type])).rows;
const ANALYST = '11111111-0000-0000-0000-0000000037e1';
const IC = '11111111-0000-0000-0000-0000000037e3';

let task: string;
let source: string;
let n = 0;
const ingest = (text: string, credibility = 2) => {
  n++;
  return runner().ingest(T_A, W_A2, { taskId: task, sourceId: source, observedAt: new Date(), language: 'en', contentRef: `obj://td/${n}`,
    sha256: n.toString(16).padStart(64, '0'), summary: `Item ${n}`, credibility, containsPersonalData: false, text });
};

beforeAll(async () => {
  h = await startHarness({ worker: true, env: { MONITORING_RUN_ON_REQUEST: 'false', PUBLISHING_RUN_ON_REQUEST: 'false' } });
  await h.admin.query(`
    INSERT INTO identity.users (id, external_identity_id, email) VALUES
      ('${ANALYST}', 'idp|td-analyst', 'td-an@a.test'), ('11111111-0000-0000-0000-0000000037e2', 'idp|td-admin', 'td-ad@a.test'),
      ('${IC}', 'idp|td-ic', 'td-ic@a.test'), ('11111111-0000-0000-0000-0000000037e4', 'idp|td-analyst-a1', 'td-an1@a.test');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
      ('${T_A}', '${ANALYST}', '${W_A2}', 'analyst'), ('${T_A}', '11111111-0000-0000-0000-0000000037e2', '${W_A2}', 'client_admin'),
      ('${T_A}', '${IC}', '${W_A2}', 'incident_coordinator'), ('${T_A}', '11111111-0000-0000-0000-0000000037e4', '${W_A1}', 'analyst');
    INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
    SELECT '${T_A}', 'a0000000-0000-0000-0000-0000000e0001', m FROM unnest(ARRAY['psi', 'threat_detection']) m;`);
  const s = await http().post('/api/v1/intelligence/sources').set(as(await tok('idp|td-admin'))).send({ workspace_id: W_A2, source_type: 'news_media',
    name: 'Testland News', access_terms: 'Licensed feed, internal use', reliability: 'B' });
  source = s.body.data.id;
  const inv = await tok('idp|investigator');
  const t = await http().post('/api/v1/intelligence/collection-tasks').set(as(inv)).send({ workspace_id: W_A2, module_code: 'psi',
    purpose: 'Water supply rumours', query_definition: { topics: ['water'] }, ends_at: inDays(7) });
  task = t.body.data.id;
  await http().post(`/api/v1/intelligence/collection-tasks/${task}/activation`).set(as(inv));
});
afterAll(async () => { await h.close(); });

describe('detection rules (spec 19 §3 step 1)', () => {
  it('are drafted by analysts and administrators only, validated, and activated', async () => {
    const analyst = await tok('idp|td-analyst');
    const base = { workspace_id: W_A2, name: 'Poisoned water narrative', indicator_type: 'disinformation_narrative', confidence: 60, severity: 'high' };
    expect((await http().post('/api/v1/intelligence/threat-rules').set(as(await tok('idp|custodian'))).send({ ...base, rule_code: 'TDR-01',
      match_kind: 'keywords', keywords: ['poisoned water'] })).status).toBe(403);
    expect((await http().post('/api/v1/intelligence/threat-rules').set(as(analyst)).send({ ...base, rule_code: 'TDR-01', match_kind: 'keywords' })).status).toBe(400);
    const bad = await http().post('/api/v1/intelligence/threat-rules').set(as(analyst)).send({ ...base, rule_code: 'TDR-09', match_kind: 'pattern', pattern: '([a-z' });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('intelligence.rule_invalid');
    const kw = await http().post('/api/v1/intelligence/threat-rules').set(as(analyst)).send({ ...base, rule_code: 'TDR-01', match_kind: 'keywords',
      keywords: ['Poisoned Water'], min_sightings: 2, window_minutes: 60 });
    expect(kw.status).toBe(201);
    expect(kw.body.data).toMatchObject({ status: 'draft', keywords: ['poisoned water'], created_by: ANALYST });
    const pat = await http().post('/api/v1/intelligence/threat-rules').set(as(await tok('idp|td-admin'))).send({ workspace_id: W_A2, rule_code: 'TDR-02',
      name: 'Look-alike ministry domains', indicator_type: 'phishing_domain', match_kind: 'pattern', pattern: '(ministry-[a-z0-9-]+\\.[a-z]{2,})',
      max_credibility: 3, confidence: 80, severity: 'critical' });
    expect(pat.status).toBe(201);
    for (const id of [kw.body.data.id, pat.body.data.id]) {
      const a = await http().post(`/api/v1/intelligence/threat-rules/${id}/activation`).set(as(analyst));
      expect(a.status).toBe(200);
      expect(a.body.data.status).toBe('active');
    }
    expect((await http().post(`/api/v1/intelligence/threat-rules/${kw.body.data.id}/activation`).set(as(analyst))).status).toBe(409);
    expect((await events('intelligence.threat_rule.activated')).length).toBe(2);
    const list = await http().get('/api/v1/intelligence/threat-rules?status=active').set(as(analyst));
    expect(list.body.data.map((r: { rule_code: string }) => r.rule_code).sort()).toEqual(['TDR-01', 'TDR-02']);
    expect((await http().get('/api/v1/intelligence/threat-rules').set(as(await tok('idp|td-analyst-a1'), W_A1))).body.data).toEqual([]);
  });
});

describe('indicators and alerts from the worker\'s round (spec 19 §3 steps 1-2)', () => {
  let alert: string;
  let narrative: string;

  it('keeps one indicator per value and raises an alert when the volume threshold is crossed', async () => {
    expect((await ingest('Nothing to see')).threatAlertIds).toEqual([]);
    expect((await ingest('Rumour: POISONED WATER in the east')).threatAlertIds).toEqual([]);
    const second = await ingest('They say poisoned water again');
    expect(second.threatAlertIds).toHaveLength(1);
    alert = second.threatAlertIds[0]!;
    expect(await events('intelligence.alert.raised')).toEqual([expect.objectContaining({ aggregate_id: alert,
      payload: expect.objectContaining({ rule_code: 'TDR-01', module_code: 'threat_detection', severity: 'high', generated_by: 'rule' }) })]);
    const board = await http().get('/api/v1/intelligence/threat-indicators?status=active').set(as(await tok('idp|td-analyst')));
    expect(board.status).toBe(200);
    expect(board.body.data).toEqual([expect.objectContaining({ value: 'poisoned water', sightings: 2, origin: 'rule', open_alerts: 1 })]);
    narrative = board.body.data[0].id;
    const one = await http().get(`/api/v1/intelligence/threat-indicators/${narrative}`).set(as(await tok('idp|td-analyst')));
    expect(one.body.data.recent_sightings).toHaveLength(2);
    expect(one.body.data.recent_sightings[0]).toMatchObject({ rule_code: 'TDR-01' });
    expect(one.body.data.alerts).toEqual([expect.objectContaining({ id: alert, status: 'open' })]);
    expect((await events('intelligence.threat_indicator.detected')).length).toBe(1);
  });

  it('applies the credibility threshold of a pattern rule', async () => {
    expect((await ingest('Pay at ministry-water.example', 5)).threatAlertIds).toEqual([]);
    expect((await ingest('Pay at https://Ministry-Water.example/pay', 2)).threatAlertIds).toHaveLength(1);
  });

  it('lets an analyst dismiss an alert as a false positive, which marks its indicator', async () => {
    const analyst = await tok('idp|td-analyst');
    expect((await http().patch(`/api/v1/intelligence/alerts/${alert}`).set(as(analyst)).send({ status: 'acknowledged', false_positive: true })).status).toBe(400);
    const d = await http().patch(`/api/v1/intelligence/alerts/${alert}`).set(as(analyst))
      .send({ status: 'dismissed', note: 'A cooking blog, not a narrative', false_positive: true });
    expect(d.status).toBe(200);
    const i = await http().get(`/api/v1/intelligence/threat-indicators/${narrative}`).set(as(analyst));
    expect(i.body.data).toMatchObject({ status: 'false_positive', status_reason: 'A cooking blog, not a narrative', status_changed_by: ANALYST });
    expect((await ingest('poisoned water, once more')).threatAlertIds).toEqual([]);
  });

  it('lets analysts add and keep indicators by hand, with a reason for each status change', async () => {
    const analyst = await tok('idp|td-analyst');
    const add = await http().post('/api/v1/intelligence/threat-indicators').set(as(analyst)).send({ workspace_id: W_A2, indicator_type: 'phishing_domain',
      value: 'Login-Ministry.Example.', confidence: 90, description: 'Reported by the national CERT' });
    expect(add.status).toBe(201);
    expect(add.body.data).toMatchObject({ value: 'login-ministry.example', origin: 'analyst', created_by: ANALYST, sightings: 0 });
    expect((await http().post('/api/v1/intelligence/threat-indicators').set(as(await tok('idp|custodian'))).send({ workspace_id: W_A2,
      indicator_type: 'malicious_url', value: 'https://x.example/', confidence: 1 })).status).toBe(403);
    expect((await http().patch(`/api/v1/intelligence/threat-indicators/${add.body.data.id}`).set(as(analyst)).send({ status: 'expired' })).status).toBe(400);
    const conf = await http().patch(`/api/v1/intelligence/threat-indicators/${add.body.data.id}`).set(as(analyst)).send({ confidence: 95 });
    expect(conf.body.data.confidence).toBe(95);
    const fp = await http().patch(`/api/v1/intelligence/threat-indicators/${narrative}`).set(as(analyst)).send({ status: 'active', reason: 'Reconsidered it' });
    expect(fp.status).toBe(409);
    expect(fp.body.code).toBe('intelligence.invalid_transition');
  });

  it('exports the observable indicators as a STIX 2.1 bundle under the TLP marking chosen', async () => {
    const analyst = await tok('idp|td-analyst');
    expect((await http().get('/api/v1/intelligence/threat-indicators/stix').set(as(analyst))).status).toBe(400);
    expect((await http().get('/api/v1/intelligence/threat-indicators/stix?tlp=amber').set(as(await tok('idp|investigator')))).status).toBe(403);
    const x = await http().get('/api/v1/intelligence/threat-indicators/stix?tlp=amber').set(as(analyst));
    expect(x.status).toBe(200);
    const { bundle } = x.body.data;
    expect(bundle.type).toBe('bundle');
    expect(bundle.id).toMatch(/^bundle--[0-9a-f-]{36}$/);
    const indicators = bundle.objects.filter((o: { type: string }) => o.type === 'indicator');
    expect(indicators.map((i: { pattern: string }) => i.pattern).sort()).toEqual(["[domain-name:value = 'login-ministry.example']",
      "[domain-name:value = 'ministry-water.example']"]);
    for (const i of indicators) {
      expect(i).toMatchObject({ spec_version: '2.1', pattern_type: 'stix', created_by_ref: `identity--${W_A2}`,
        object_marking_refs: ['marking-definition--f88d31f6-486f-44da-b317-01333bde0b82'] });
      expect(i.id).toMatch(/^indicator--[0-9a-f-]{36}$/);
    }
    expect(JSON.stringify(bundle)).not.toContain('poisoned water');
    const audit = (await h.admin.query(`SELECT details FROM compliance.audit_events WHERE action = 'intelligence.threat_indicators.exported'`)).rows;
    expect(audit).toEqual([expect.objectContaining({ details: expect.objectContaining({ tlp: 'amber', exported: 2 }) })]);
  });
});

describe('escalation of an alert (spec 19 §3 step 4)', () => {
  it('declares an incident linked to the alert in one transaction, only by someone who may declare', async () => {
    const r = await ingest('Pay now at ministry-refunds.example', 1);
    const alert = r.threatAlertIds[0]!;
    const body = { note: 'Phishing site impersonating the ministry', incident: { incident_number: 'INC-37-1', title: 'Phishing impersonating the ministry',
      severity: 'SEV2', category: 'disinformation', commander_id: IC } };
    const refused = await http().post(`/api/v1/intelligence/alerts/${alert}/escalation`).set(as(await tok('idp|td-analyst'))).send(body);
    expect(refused.status).toBe(403);
    expect((await h.admin.query('SELECT status FROM intelligence.alerts WHERE id = $1', [alert])).rows[0].status).toBe('open');
    expect((await http().post(`/api/v1/intelligence/alerts/${alert}/escalation`).set(as(await tok('idp|td-ic'))).send({ note: 'short' })).status).toBe(200);
  });

  it('records the incident on the alert and the escalation in the incident log', async () => {
    const r = await ingest('Pay now at ministry-grants.example', 1);
    const alert = r.threatAlertIds[0]!;
    const ic = await tok('idp|td-ic');
    const e = await http().post(`/api/v1/intelligence/alerts/${alert}/escalation`).set(as(ic)).send({ note: 'Phishing site impersonating the ministry',
      incident: { incident_number: 'INC-37-2', title: 'Phishing impersonating the ministry', severity: 'SEV2', category: 'disinformation', commander_id: IC } });
    expect(e.status).toBe(200);
    expect(e.body.data).toMatchObject({ status: 'escalated', escalated_incident_id: expect.any(String), escalated_case_id: null, triaged_by: IC });
    const incident = e.body.data.escalated_incident_id;
    const log = await http().get(`/api/v1/intelligence/incidents/${incident}/actions`).set(as(ic));
    expect(log.body.data.map((a: { action_type: string }) => a.action_type)).toContain('escalation');
    expect(await events('intelligence.alert.escalated')).toEqual(expect.arrayContaining([expect.objectContaining({ aggregate_id: alert,
      payload: expect.objectContaining({ incident_id: incident }) })]));
    expect((await http().post(`/api/v1/intelligence/alerts/${alert}/escalation`).set(as(ic)).send({ note: 'Again please' })).status).toBe(409);
  });

  it('opens a case led by the investigator who escalates', async () => {
    const r = await ingest('Pay now at ministry-loans.example', 1);
    const alert = r.threatAlertIds[0]!;
    const inv = await tok('idp|investigator');
    const e = await http().post(`/api/v1/intelligence/alerts/${alert}/escalation`).set(as(inv)).send({ note: 'Needs an investigation',
      case: { case_number: 'C-37-1', case_type: 'threat_assessment', title: 'Look-alike ministry domains' } });
    expect(e.status).toBe(200);
    const c = await http().get(`/api/v1/intelligence/cases/${e.body.data.escalated_case_id}`).set(as(inv));
    expect(c.body.data).toMatchObject({ case_number: 'C-37-1', lead_investigator: '11111111-0000-0000-0000-000000000003', status: 'open' });
  });
});

describe('observations (spec 19 §2 controls)', () => {
  it('lists metadata, aggregates by day, language and credibility, and audits a drill-down', async () => {
    const analyst = await tok('idp|td-analyst');
    const personal = await runner().ingest(T_A, W_A2, { taskId: task, sourceId: source, observedAt: new Date(), language: 'fr', contentRef: 'obj://td/pd',
      sha256: 'e'.repeat(64), summary: 'Contact jane@example.test', credibility: 3, containsPersonalData: true, text: null });
    const list = await http().get(`/api/v1/intelligence/observations?collection_task_id=${task}&limit=200`).set(as(analyst));
    expect(list.status).toBe(200);
    const item = list.body.data.find((o: { id: string }) => o.id === personal.observationId);
    expect(item).toMatchObject({ contains_personal_data: true, summary: null, source_name: 'Testland News' });
    expect(list.body.data.some((o: { summary: string | null }) => o.summary?.startsWith('Item '))).toBe(true);
    const sum = await http().get(`/api/v1/intelligence/observations/summary?collection_task_id=${task}`).set(as(analyst));
    expect(sum.body.data).toMatchObject({ total: list.body.data.length, with_personal_data: 1, by_language: expect.objectContaining({ fr: 1 }) });
    expect((await http().get(`/api/v1/intelligence/observations/${personal.observationId}`).set(as(await tok('idp|custodian')))).status).toBe(403);
    const one = await http().get(`/api/v1/intelligence/observations/${personal.observationId}`).set(as(analyst));
    expect(one.body.data.summary).toBe('Contact jane@example.test');
    const audit = (await h.admin.query(`SELECT actor_id FROM compliance.audit_events WHERE action = 'intelligence.observation.read' AND object_id = $1`,
      [personal.observationId])).rows;
    expect(audit).toEqual([{ actor_id: ANALYST }]);
    expect((await http().get('/api/v1/intelligence/observations').set(as(await tok('idp|td-analyst-a1'), W_A1))).body.data).toEqual([]);
  });
});
