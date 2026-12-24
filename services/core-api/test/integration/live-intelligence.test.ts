import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import request from 'supertest';
import { ScriptedProvider } from '../../src/ai/gateway';
import { OutboxRelay } from '../../src/events/relay';
import { EnrichmentRunner } from '../../src/intelligence/enrichment.runner';
import { MonitoringRunner } from '../../src/intelligence/monitoring.runner';
import { startHarness, T_A, T_B, W_A1, W_A2, W_B1, type Harness } from './harness';

// Milestone M21 workstream A: live intelligence and search through the API
// (specification 19 §13; migrations 0042-0044): the event stream, search and
// saved searches, enrichment (entities, places, duplicates, narratives,
// watchlists, translation, credibility), the feature switches, and alerting
// (snooze, on-call, escalation, dry run, date filters).
let h: Harness;
let base: string;
const llm = new ScriptedProvider('test-region');
const http = () => request(h.app.getHttpServer());
const as = (t: string, ws = W_A2) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': ws });
const tok = (sub: string) => h.token(sub);
const monitor = () => h.app.get(MonitoringRunner);
const enrich = () => h.app.get(EnrichmentRunner);
const relay = () => h.app.get(OutboxRelay);
const inDays = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString();
const audits = async (action: string) => (await h.admin.query('SELECT object_id, actor_id, details FROM compliance.audit_events WHERE action = $1 ORDER BY occurred_at',
  [action])).rows;
const ANALYST = '11111111-0000-0000-0000-0000000021a1';
const IC = '11111111-0000-0000-0000-0000000021a3';
const CO = '11111111-0000-0000-0000-0000000021a5';

let task: string;
const sources: string[] = [];
let n = 0;
const ingest = (summary: string, o: { source?: number; personal?: boolean } = {}) => {
  n++;
  return monitor().ingest(T_A, W_A2, { taskId: task, sourceId: sources[o.source ?? 0]!, observedAt: new Date(), language: 'en', contentRef: `obj://m21/${n}`,
    sha256: (n + 4096).toString(16).padStart(64, '0'), summary, credibility: 3, containsPersonalData: o.personal ?? false, text: summary });
};

interface LiveEvent { seq: number; kind: string; change: string; id: string }
/** Opens the stream as a browser would, through fetch, and collects its events. */
async function stream(token: string, ws: string, query = '') {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/v1/intelligence/stream${query}`, { headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Id': ws }, signal: ctrl.signal });
  const events: LiveEvent[] = [];
  const comments: string[] = [];
  if (res.ok && res.body) {
    void (async () => {
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const lines = buf.slice(0, i).split('\n');
            buf = buf.slice(i + 2);
            const id = lines.find((l) => l.startsWith('id: '));
            const data = lines.find((l) => l.startsWith('data: '));
            comments.push(...lines.filter((l) => l.startsWith(':')));
            if (data) events.push({ seq: Number(id?.slice(4)), ...JSON.parse(data.slice(6)) });
          }
        }
      } catch { /* aborted */ }
    })();
  }
  return {
    res, events, comments, close: () => ctrl.abort(),
    async until(pred: (e: LiveEvent[]) => boolean, ms = 5000) {
      const end = Date.now() + ms;
      while (!pred(events) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
      return pred(events);
    },
  };
}

beforeAll(async () => {
  h = await startHarness({ llm, relay: true, env: { MONITORING_RUN_ON_REQUEST: 'false', AI_RUN_ON_REQUEST: 'false', PUBLISHING_RUN_ON_REQUEST: 'false',
    LIVE_POLL_MS: '250', LIVE_HEARTBEAT_MS: '1000', LIVE_MAX_SECONDS: '30', CREDIBILITY_INTERVAL_MS: '86400000', ESCALATION_INTERVAL_MS: '3600000' } });
  const srv = h.app.getHttpServer() as Server;
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  await h.admin.query(`
    INSERT INTO identity.users (id, external_identity_id, email) VALUES
      ('${ANALYST}', 'idp|m21-analyst', 'm21-an@a.test'), ('11111111-0000-0000-0000-0000000021a2', 'idp|m21-admin', 'm21-ad@a.test'),
      ('${IC}', 'idp|m21-ic', 'm21-ic@a.test'), ('11111111-0000-0000-0000-0000000021a4', 'idp|m21-analyst-a1', 'm21-an1@a.test'),
      ('${CO}', 'idp|m21-co', 'm21-co@a.test'), ('22222222-0000-0000-0000-0000000021b1', 'idp|m21-analyst-b', 'm21-an@b.test');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
      ('${T_A}', '${ANALYST}', '${W_A2}', 'analyst'), ('${T_A}', '11111111-0000-0000-0000-0000000021a2', '${W_A2}', 'client_admin'),
      ('${T_A}', '${IC}', '${W_A2}', 'incident_coordinator'), ('${T_A}', '11111111-0000-0000-0000-0000000021a4', '${W_A1}', 'analyst'),
      ('${T_A}', '${CO}', NULL, 'compliance_officer'), ('${T_B}', '22222222-0000-0000-0000-0000000021b1', '${W_B1}', 'analyst');
    INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
    SELECT '${T_A}', 'a0000000-0000-0000-0000-0000000e0001', m FROM unnest(ARRAY['psi', 'threat_detection']) m;`);
  const admin = await tok('idp|m21-admin');
  for (const name of ['Testland News', 'Testland Daily', 'Testland Radio']) {
    const s = await http().post('/api/v1/intelligence/sources').set(as(admin)).send({ workspace_id: W_A2, source_type: 'news_media', name,
      access_terms: 'Licensed feed, internal use', reliability: 'B' });
    sources.push(s.body.data.id);
  }
  const inv = await tok('idp|investigator');
  const t = await http().post('/api/v1/intelligence/collection-tasks').set(as(inv)).send({ workspace_id: W_A2, module_code: 'psi',
    purpose: 'Water supply rumours', query_definition: { topics: ['water'] }, ends_at: inDays(7) });
  task = t.body.data.id;
  await http().post(`/api/v1/intelligence/collection-tasks/${task}/activation`).set(as(inv));
});
afterAll(async () => { await h.close(); });

describe('the live stream', () => {
  it('sends identifiers and a change type, only to readers of the workspace and tenant, from the outbox', async () => {
    const mine = await stream(await tok('idp|m21-analyst'), W_A2);
    const other = await stream(await tok('idp|m21-analyst-a1'), W_A1);
    const b = await stream(await tok('idp|m21-analyst-b'), W_B1);
    const co = await stream(await tok('idp|m21-co'), W_A2);
    expect(mine.res.status).toBe(200);
    expect(mine.res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    expect(mine.res.headers.get('cache-control')).toContain('no-transform');
    expect(mine.res.headers.get('x-accel-buffering')).toBe('no');
    const r = await ingest('Reservoir water poisoned in Testland, says the Testland Water Authority');
    const alert = (await http().post('/api/v1/intelligence/incidents').set(as(await tok('idp|m21-ic'))).send({ workspace_id: W_A2, incident_number: 'INC-M21-1',
      title: 'Reservoir rumour', severity: 'SEV3', category: 'disinformation', commander_id: IC }));
    expect(alert.body).toMatchObject({ data: { id: expect.any(String) } });
    await relay().drain();
    expect(await mine.until((e) => e.some((x) => x.kind === 'observation' && x.id === r.observationId)
      && e.some((x) => x.kind === 'incident' && x.id === alert.body.data.id))).toBe(true);
    const ev = mine.events.find((x) => x.id === r.observationId)!;
    expect(Object.keys(ev).sort()).toEqual(['change', 'id', 'kind', 'seq']);
    expect(ev.change).toBe('created');
    // A compliance officer reads observations, not incidents.
    expect(await co.until((e) => e.some((x) => x.id === r.observationId))).toBe(true);
    expect(co.events.some((x) => x.kind === 'incident')).toBe(false);
    await new Promise((res) => setTimeout(res, 600));
    expect(other.events).toEqual([]);
    expect(b.events).toEqual([]);
    expect(mine.comments.some((c) => c.startsWith(': kinds '))).toBe(true);
    for (const s of [mine, other, b, co]) s.close();
    // Resuming after a sequence number replays what came after it.
    const resumed = await stream(await tok('idp|m21-analyst'), W_A2, `?after=${ev.seq - 1}&kinds=observation`);
    expect(await resumed.until((e) => e.some((x) => x.id === r.observationId))).toBe(true);
    expect(resumed.events.every((x) => x.kind === 'observation')).toBe(true);
    resumed.close();
    // Last-Event-ID resumes too.
    const res = await fetch(`${base}/api/v1/intelligence/stream`, { headers: { Authorization: `Bearer ${await tok('idp|m21-analyst')}`, 'X-Workspace-Id': W_A2,
      'Last-Event-ID': 'x' } });
    expect(res.status).toBe(400);
  });

  it('refuses roles that read no live kind, and bad parameters', async () => {
    expect((await http().get('/api/v1/intelligence/stream').set(as(await tok('idp|author'), W_A1))).status).toBe(403);
    expect((await http().get('/api/v1/intelligence/stream?kinds=content').set(as(await tok('idp|m21-analyst')))).status).toBe(400);
    expect((await http().get('/api/v1/intelligence/stream?after=-1').set(as(await tok('idp|m21-analyst')))).status).toBe(400);
  });
});

describe('enrichment', () => {
  it('extracts entities (AI where permitted, else rules), keeps people to the roles that may read them, and maps places', async () => {
    await enrich().round();   // what earlier tests ingested, so the scripted answer goes to this item
    llm.answer({ entities: [{ type: 'organisation', value: 'Testland Water Authority' }, { type: 'place', value: 'Testland' }, { type: 'place', value: 'Atlantis' }] });
    const topic = await ingest('Testland Water Authority denies reservoir water poisoned claims across Testland', { source: 1 });
    const person = await ingest('Dr Jane Example told reporters the reservoir water poisoned story was false', { source: 2, personal: true });
    const round = await enrich().round();
    expect(round.failed).toBe(0);
    const analyst = await tok('idp|m21-analyst');
    const e = await http().get(`/api/v1/intelligence/observations/${topic.observationId}/entities`).set(as(analyst));
    expect(e.status).toBe(200);
    expect(e.body.data.map((x: { entity_type: string; value: string; method: string; country_code: string | null }) => [x.entity_type, x.value, x.method, x.country_code]))
      .toEqual([['organisation', 'Testland Water Authority', 'ai', null], ['place', 'Testland', 'ai', 'ZZ']]);   // Atlantis is not in the text
    const ai = await audits('intelligence.observation.entities_extracted');
    expect(ai.some((a) => a.details.provider === 'scripted' && a.details.region === 'test-region')).toBe(true);
    // Personal data never goes to the model: the rules found the person.
    expect(llm.calls.some((c) => c.user.includes('Jane Example'))).toBe(false);
    const p = await http().get(`/api/v1/intelligence/observations/${person.observationId}/entities`).set(as(analyst));
    expect(p.body.data.find((x: { entity_type: string }) => x.entity_type === 'person')).toMatchObject({ value: 'Jane Example', personal_data: true, method: 'rules' });
    expect((await audits('intelligence.observation.entities_read')).map((a) => a.object_id)).toContain(person.observationId);
    const co = await http().get(`/api/v1/intelligence/observations/${person.observationId}/entities`).set(as(await tok('idp|m21-co')));
    expect(co.status).toBe(200);
    expect(co.body.data.some((x: { entity_type: string }) => x.entity_type === 'person')).toBe(false);
    const places = await http().get('/api/v1/intelligence/observation-places').set(as(analyst));
    expect(places.body.data).toEqual(expect.arrayContaining([expect.objectContaining({ country_code: 'ZZ', observations: expect.any(Number) })]));
    expect((await http().get('/api/v1/intelligence/observation-places').set(as(await tok('idp|m21-analyst-a1'), W_A1))).body.data).toEqual([]);
  });

  it('finds near duplicates and groups narratives, which analysts review with an audit trail', async () => {
    const a = await ingest('Officials confirm reservoir water poisoned rumour spreading online is false', { source: 0 });
    const b = await ingest('Officials confirm reservoir water poisoned rumour spreading online is false', { source: 1 });
    await enrich().round();
    const analyst = await tok('idp|m21-analyst');
    const d = await http().get(`/api/v1/intelligence/observations/${b.observationId}/duplicates`).set(as(analyst));
    expect(d.body.data).toMatchObject({ fingerprinted: true, duplicate_of: a.observationId, distance: 0 });
    const list = await http().get('/api/v1/intelligence/narratives').set(as(analyst));
    expect(list.status).toBe(200);
    expect(list.body.data.length).toBeGreaterThan(0);
    const k = list.body.data[0];
    expect(k.shared_terms.length).toBeGreaterThanOrEqual(2);
    const detail = await http().get(`/api/v1/intelligence/narratives/${k.id}`).set(as(analyst));
    expect(detail.body.data.explanation.sources.length).toBeGreaterThan(0);
    expect(detail.body.data.changes[0].change).toBe('created');
    expect((await http().post(`/api/v1/intelligence/narratives/${k.id}/review`).set(as(await tok('idp|m21-co'))).send({ action: 'confirm' })).status).toBe(403);
    expect((await http().post(`/api/v1/intelligence/narratives/${k.id}/review`).set(as(analyst)).send({ action: 'reject' })).status).toBe(400);
    expect((await http().post(`/api/v1/intelligence/narratives/${k.id}/review`).set(as(analyst)).send({ action: 'merge', into_cluster_id: k.id,
      reason: 'Same story' })).status).toBe(400);
    const renamed = await http().post(`/api/v1/intelligence/narratives/${k.id}/review`).set(as(analyst)).send({ action: 'rename', label: 'Poisoned reservoir' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data).toMatchObject({ label: 'Poisoned reservoir', reviewed_by: ANALYST });
    const changes = (await http().get(`/api/v1/intelligence/narratives/${k.id}`).set(as(analyst))).body.data.changes;
    expect(changes.map((c: { change: string }) => c.change)).toContain('renamed');
    expect((await audits('intelligence.narrative.renamed')).map((x) => x.object_id)).toContain(k.id);
    expect((await http().get('/api/v1/intelligence/narratives').set(as(await tok('idp|m21-analyst-a1'), W_A1))).body.data).toEqual([]);
  });

  it('scores source credibility with reasons, and records an analyst\'s override', async () => {
    // The first round scored every source; a second within a day scores none again.
    expect(await enrich().runCredibility()).toBe(0);
    const analyst = await tok('idp|m21-analyst');
    const c = await http().get(`/api/v1/intelligence/sources/${sources[0]}/credibility`).set(as(analyst));
    expect(c.status).toBe(200);
    expect(c.body.data).toMatchObject({ method: 'computed', score: expect.any(Number) });
    expect(c.body.data.reasons.length).toBeGreaterThan(0);
    expect((await http().post(`/api/v1/intelligence/sources/${sources[0]}/credibility-override`).set(as(await tok('idp|m21-admin')))
      .send({ score: 90, reason: 'Known good outlet' })).status).toBe(403);
    const o = await http().post(`/api/v1/intelligence/sources/${sources[0]}/credibility-override`).set(as(analyst)).send({ score: 20, reason: 'Retracted twice this month' });
    expect(o.status).toBe(200);
    expect(o.body.data).toMatchObject({ score: 20, method: 'override', actor_id: ANALYST });
    expect(o.body.data.computed_score).toBe(c.body.data.score);
    const cleared = await http().post(`/api/v1/intelligence/sources/${sources[0]}/credibility-override`).set(as(analyst)).send({ score: null, reason: 'Corrections published' });
    expect(cleared.body.data.method).toBe('computed');
    expect((await audits('intelligence.source.credibility_overridden')).length).toBe(1);
  });
});

describe('feature switches and translation', () => {
  it('keeps coordinated-activity detection and machine translation off by default, and only the tenant owner switches them', async () => {
    const f = await http().get('/api/v1/intelligence/features').set(as(await tok('idp|m21-analyst')));
    expect(f.body.data.map((x: { feature: string; enabled: boolean }) => [x.feature, x.enabled])).toEqual([['coordinated_activity', false], ['machine_translation', false]]);
    expect((await http().put('/api/v1/intelligence/features/machine_translation').set(as(await tok('idp|m21-analyst')))
      .send({ enabled: true, reason: 'Analysts read French sources' })).status).toBe(403);
    const coord = await http().put('/api/v1/intelligence/features/coordinated_activity').set(as(await tok('idp|owner-a'), W_A2))
      .send({ enabled: true, reason: 'Election period monitoring' });
    expect(coord.status).toBe(403);
    expect(coord.body.code).toBe('intelligence.not_permitted_in_country');
    expect((await http().put('/api/v1/intelligence/features/unknown_thing').set(as(await tok('idp|owner-a'), W_A2)).send({ enabled: true, reason: 'Because' })).status).toBe(404);
    expect((await http().put('/api/v1/intelligence/features/machine_translation').set(as(await tok('idp|owner-a'), W_A2)).send({ enabled: true })).status).toBe(400);
  });

  it('translates through the provider chain only once switched on, keeps the original and marks the translation machine-made', async () => {
    const analyst = await tok('idp|m21-analyst');
    const o = await ingest('Reservoir water is safe to drink, the authority says');
    await enrich().round();   // enriched (no scripted entities: rules) before the translation is asked for
    const off = await http().post(`/api/v1/intelligence/observations/${o.observationId}/translations`).set(as(analyst)).send({ target_language: 'fr' });
    expect(off.status).toBe(403);
    expect(off.body.code).toBe('intelligence.feature_off');
    const on = await http().put('/api/v1/intelligence/features/machine_translation').set(as(await tok('idp|owner-a'), W_A2))
      .send({ enabled: true, reason: 'Analysts read French sources' });
    expect(on.status).toBe(200);
    expect(on.body.data).toMatchObject({ feature: 'machine_translation', enabled: true, tenant_enabled: true });
    expect((await audits('intelligence.feature.enabled')).length).toBe(1);
    expect((await http().post(`/api/v1/intelligence/observations/${o.observationId}/translations`).set(as(analyst)).send({ target_language: 'en' })).status).toBe(409);
    const asked = await http().post(`/api/v1/intelligence/observations/${o.observationId}/translations`).set(as(analyst)).send({ target_language: 'fr' });
    expect(asked.status).toBe(201);
    expect(asked.body.data).toMatchObject({ status: 'requested', machine: true });
    llm.answer({ text: 'L’eau du réservoir est potable, selon l’autorité' });
    await enrich().round();
    const t = await http().get(`/api/v1/intelligence/observations/${o.observationId}/translations`).set(as(analyst));
    expect(t.body.data[0]).toMatchObject({ status: 'done', machine: true, provider: 'scripted', region: 'test-region', text: 'L’eau du réservoir est potable, selon l’autorité' });
    const orig = (await h.admin.query('SELECT summary FROM intelligence.observations WHERE id = $1', [o.observationId])).rows[0].summary;
    expect(orig).toBe('Reservoir water is safe to drink, the authority says');
    expect((await audits('intelligence.observation.translated')).length).toBe(1);
  });
});

describe('watchlists and saved searches', () => {
  it('raise alerts for new observations; individuals only under a legal authorisation', async () => {
    const analyst = await tok('idp|m21-analyst');
    const w = await http().post('/api/v1/intelligence/watchlists').set(as(analyst)).send({ name: 'Water supply', alert_severity: 'high' });
    expect(w.status).toBe(201);
    expect((await http().post('/api/v1/intelligence/watchlists').set(as(await tok('idp|m21-co'))).send({ name: 'Nope list' })).status).toBe(403);
    const entry = await http().post(`/api/v1/intelligence/watchlists/${w.body.data.id}/entries`).set(as(analyst)).send({ entry_type: 'term', value: 'boil notice' });
    expect(entry.status).toBe(201);
    expect((await http().post(`/api/v1/intelligence/watchlists/${w.body.data.id}/entries`).set(as(analyst))
      .send({ entry_type: 'individual', value: 'Jane Example' })).status).toBe(400);
    const auth = (await h.admin.query(`SELECT id FROM intelligence.legal_authorisations WHERE workspace_id = $1 LIMIT 1`, [W_A2])).rows[0]?.id
      ?? '00000000-0000-0000-0000-000000000000';
    expect((await http().post(`/api/v1/intelligence/watchlists/${w.body.data.id}/entries`).set(as(analyst))
      .send({ entry_type: 'individual', value: 'Jane Example', authorisation_id: auth })).status).toBe(403);
    const saved = await http().post('/api/v1/saved-searches').set(as(analyst)).send({ name: 'Cholera', query: 'cholera outbreak', alert_severity: 'medium',
      kinds: ['observation'] });
    expect(saved.status).toBe(201);
    expect((await http().post('/api/v1/saved-searches').set(as(analyst)).send({ name: 'x', query: 'y', tenant_id: T_B })).status).toBe(400);
    const hit = await ingest('City issues boil notice after cholera outbreak reports near the reservoir');
    await enrich().round();
    const alerts = (await http().get('/api/v1/intelligence/alerts').set(as(analyst))).body.data as { rule_code: string; title: string; observation_id: string }[];
    const wch = alerts.find((a) => a.rule_code === 'WCH-01' && a.observation_id === hit.observationId);
    const sav = alerts.find((a) => a.rule_code === 'SAV-01' && a.observation_id === hit.observationId);
    expect(wch?.title).toBe('WCH-01: watchlist Water supply');
    expect(sav).toBeDefined();
    const hits = await http().get(`/api/v1/intelligence/watchlists/${w.body.data.id}/hits`).set(as(analyst));
    expect(hits.body.data.map((x: { observation_id: string }) => x.observation_id)).toEqual([hit.observationId]);
    const removed = await http().post(`/api/v1/intelligence/watchlist-entries/${entry.body.data.id}/removal`).set(as(analyst));
    expect(removed.status).toBe(200);
    expect(removed.body.data.removed_by).toBe(ANALYST);
    expect((await http().post(`/api/v1/intelligence/watchlist-entries/${entry.body.data.id}/removal`).set(as(analyst))).status).toBe(409);
    expect((await http().patch(`/api/v1/intelligence/watchlists/${w.body.data.id}`).set(as(analyst)).send({ status: 'retired' })).status).toBe(400);
    expect((await http().patch(`/api/v1/intelligence/watchlists/${w.body.data.id}`).set(as(analyst)).send({ status: 'retired', reason: 'Season over' })).body.data.status)
      .toBe('retired');
    expect((await http().get('/api/v1/intelligence/watchlists').set(as(await tok('idp|m21-analyst-a1'), W_A1))).body.data).toEqual([]);
  });
});

describe('search', () => {
  it('finds records of the kinds the caller may list, in the environment\'s language, never across workspaces or tenants', async () => {
    const analyst = await tok('idp|m21-analyst');
    const r = await http().get('/api/v1/search?q=reservoirs%20poisoned').set(as(analyst));   // english stemming: reservoirs -> reservoir
    expect(r.status).toBe(200);
    const kinds = new Set(r.body.data.map((x: { kind: string }) => x.kind));
    expect(kinds.has('observation')).toBe(true);
    // Personal-data items are never indexed.
    expect(r.body.data.some((x: { title: string }) => x.title.includes('Jane'))).toBe(false);
    const inc = await http().get('/api/v1/search?q=reservoir%20rumour&kinds=incident').set(as(analyst));
    expect(inc.body.data.map((x: { kind: string }) => x.kind)).toEqual(['incident']);
    // A content creator searches content, not intelligence.
    const creator = await http().get('/api/v1/search?q=reservoir').set(as(await tok('idp|author'), W_A1));
    expect(creator.status).toBe(200);
    expect(creator.body.data.every((x: { kind: string }) => x.kind === 'content')).toBe(true);
    expect((await http().get('/api/v1/search?q=reservoir').set(as(await tok('idp|m21-analyst-a1'), W_A1))).body.data).toEqual([]);
    expect((await http().get('/api/v1/search?q=reservoir').set(as(await tok('idp|m21-analyst-b'), W_B1))).body.data).toEqual([]);
    expect((await http().get('/api/v1/search').set(as(analyst))).status).toBe(400);
    expect((await http().get('/api/v1/search?q=x&kinds=secret').set(as(analyst))).status).toBe(400);
    expect((await http().get('/api/v1/search?q=x&lang=not a tag').set(as(analyst))).status).toBe(400);
    expect((await http().get(`/api/v1/search?q=reservoir&from=${encodeURIComponent(inDays(1))}`).set(as(analyst))).body.data).toEqual([]);
    const mine = await http().get('/api/v1/saved-searches').set(as(analyst));
    expect(mine.body.data.map((s: { name: string }) => s.name)).toContain('Cholera');
  });
});

describe('alerting', () => {
  it('filters the dashboard lists by date', async () => {
    const analyst = await tok('idp|m21-analyst');
    const all = await http().get('/api/v1/intelligence/alerts').set(as(analyst));
    expect(all.body.data.length).toBeGreaterThan(0);
    expect((await http().get(`/api/v1/intelligence/alerts?from=${encodeURIComponent(inDays(1))}`).set(as(analyst))).body.data).toEqual([]);
    expect((await http().get(`/api/v1/intelligence/alerts?from=${inDays(-1).slice(0, 10)}`).set(as(analyst))).body.data.length).toBe(all.body.data.length);
    expect((await http().get('/api/v1/intelligence/alerts?from=2026-02-01&to=2026-01-01').set(as(analyst))).status).toBe(400);
    expect((await http().get('/api/v1/intelligence/alerts?from=yesterday').set(as(analyst))).status).toBe(400);
    expect((await http().get(`/api/v1/intelligence/observations?to=${inDays(-30).slice(0, 10)}`).set(as(analyst))).body.data).toEqual([]);
    const sum = await http().get(`/api/v1/intelligence/observations/summary?from=${encodeURIComponent(inDays(1))}`).set(as(analyst));
    expect(sum.body.data.total).toBe(0);
    expect((await http().get(`/api/v1/intelligence/incidents?from=${encodeURIComponent(inDays(1))}`).set(as(await tok('idp|m21-ic')))).body.data).toEqual([]);
    expect((await http().get(`/api/v1/intelligence/cases?to=${inDays(-1).slice(0, 10)}`).set(as(await tok('idp|investigator')))).body.data).toEqual([]);
  });

  it('snoozes with a reason, pages the person on call through the escalation policy, and dry-runs a rule', async () => {
    const analyst = await tok('idp|m21-analyst');
    const ic = await tok('idp|m21-ic');
    const alerts = (await http().get('/api/v1/intelligence/alerts?status=open').set(as(analyst))).body.data as { id: string; rule_code: string; severity: string }[];
    const wch = alerts.find((a) => a.rule_code === 'WCH-01')!;
    const sav = alerts.find((a) => a.rule_code === 'SAV-01')!;
    expect((await http().post(`/api/v1/intelligence/alerts/${sav.id}/snooze`).set(as(analyst)).send({ until: inDays(0.1) })).status).toBe(400);
    expect((await http().post(`/api/v1/intelligence/alerts/${sav.id}/snooze`).set(as(analyst)).send({ until: inDays(40), reason: 'Next quarter' })).status).toBe(409);
    const z = await http().post(`/api/v1/intelligence/alerts/${sav.id}/snooze`).set(as(analyst)).send({ until: inDays(0.1), reason: 'Waiting for the lab results' });
    expect(z.status).toBe(200);
    expect(z.body.data).toMatchObject({ snoozed_by: ANALYST, snooze_reason: 'Waiting for the lab results' });

    expect((await http().post('/api/v1/intelligence/on-call-schedules').set(as(analyst)).send({ name: 'Night desk', time_zone: 'Etc/UTC' })).status).toBe(403);
    expect((await http().post('/api/v1/intelligence/on-call-schedules').set(as(ic)).send({ name: 'Night desk', time_zone: 'Mars/Olympus' })).status).toBe(409);
    const sched = await http().post('/api/v1/intelligence/on-call-schedules').set(as(ic)).send({ name: 'Night desk', time_zone: 'Etc/UTC' });
    expect(sched.status).toBe(201);
    const shift = await http().post(`/api/v1/intelligence/on-call-schedules/${sched.body.data.id}/shifts`).set(as(ic))
      .send({ user_id: IC, starts_at: inDays(-0.1), ends_at: inDays(1) });
    expect(shift.status).toBe(201);
    expect((await http().get('/api/v1/intelligence/on-call-schedules').set(as(analyst))).body.data[0].on_call_now).toBe(IC);
    const pol = await http().post('/api/v1/intelligence/escalation-policies').set(as(ic)).send({ name: 'Default', min_severity: 'medium',
      steps: [{ after_minutes: 1, schedule_id: sched.body.data.id }] });
    expect(pol.status).toBe(201);
    expect((await http().post('/api/v1/intelligence/escalation-policies').set(as(ic)).send({ name: 'Second', min_severity: 'low',
      steps: [{ after_minutes: 1, schedule_id: sched.body.data.id }] })).status).toBe(409);
    expect((await http().post('/api/v1/intelligence/escalation-policies').set(as(ic)).send({ name: 'Bad order', min_severity: 'low',
      steps: [{ after_minutes: 5, schedule_id: sched.body.data.id }, { after_minutes: 5, schedule_id: sched.body.data.id }] })).status).toBe(400);
    // As if both had been raised five minutes ago (past the trigger that keeps a finding unchanged).
    await h.admin.query(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE intelligence.alerts SET created_at = now() - interval '5 minutes' WHERE id IN ('${wch.id}', '${sav.id}'); COMMIT;`);
    expect(await enrich().runEscalations()).toBeGreaterThan(0);
    const steps = await http().get(`/api/v1/intelligence/alerts/${wch.id}/escalations`).set(as(analyst));
    expect(steps.body.data).toEqual([expect.objectContaining({ step_no: 1, user_id: IC, schedule_id: sched.body.data.id })]);
    // The snoozed alert is not paged.
    expect((await http().get(`/api/v1/intelligence/alerts/${sav.id}/escalations`).set(as(analyst))).body.data).toEqual([]);
    await relay().drain();
    const note = (await h.admin.query(`SELECT params FROM notifications.notifications WHERE user_id = $1 AND kind = 'alert.on_call'`, [IC])).rows;
    expect(note.length).toBe(1);
    expect(Object.keys(note[0].params).sort()).toEqual(['alert_id', 'severity', 'step_no']);
    expect((await http().post(`/api/v1/intelligence/on-call-schedules/${sched.body.data.id}/retirement`).set(as(ic)).send({ reason: 'Desk closed' })).status).toBe(409);

    expect((await http().post('/api/v1/intelligence/threat-rules/dry-run').set(as(ic)).send({ match_kind: 'keywords', keywords: ['reservoir'] })).status).toBe(403);
    const dry = await http().post('/api/v1/intelligence/threat-rules/dry-run').set(as(analyst)).send({ match_kind: 'keywords', keywords: ['reservoir'] });
    expect(dry.status).toBe(200);
    expect(dry.body.data).toMatchObject({ days: 30, alerts: expect.any(Number) });
    expect(dry.body.data.observations_matched).toBeGreaterThan(2);
    expect(dry.body.data.alerts_by_day.length).toBeGreaterThan(0);
    expect((await http().post('/api/v1/intelligence/threat-rules/dry-run').set(as(analyst)).send({ match_kind: 'pattern', keywords: ['x'] })).status).toBe(400);
    expect((await audits('intelligence.threat_rule.dry_run')).length).toBe(1);
  });
});
