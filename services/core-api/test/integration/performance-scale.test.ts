import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { Pool } from 'pg';
import { DbService } from '../../src/db/db.service';
import { ReadDbService } from '../../src/db/read-db.service';
import { NatsJetStreamAdapter } from '../../src/events/nats';
import { OutboxRelay } from '../../src/events/relay';
import { LOGGER } from '../../src/logger.provider';
import { MetricsRegistry } from '../../src/metrics/registry';
import { DB, LOGIN_PASSWORD, startHarness, T_A, T_B, W_A1, W_A2, W_B1, type Harness } from './harness';
import { MemoryJetStream } from '../support/memory-broker';

// Milestone M22 workstream C: performance and scale through the real API and database: the per-tenant dashboard
// cache never serves another tenant's (or workspace's) aggregate; dashboard reads on a read replica keep row-level
// security and fall back to the primary; the outbox relay on a message broker stores each event once; the
// page-speed beacon records nothing personal.
const pg = () => ({ host: process.env.PGHOST, port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined, database: DB });
const replica = new Pool({ ...pg(), user: 'thyron_api_it', password: LOGIN_PASSWORD, max: 2 });
const metrics = new MetricsRegistry();
const broker = new MemoryJetStream();
let h: Harness;
const http = () => request(h.app.getHttpServer());
const as = (t: string, ws: string) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': ws });
const emit = (type: string, id: string) => h.admin.query(`INSERT INTO events.outbox (tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
  VALUES ($1, $2, $3, 'test', gen_random_uuid(), 'system', 'test', jsonb_build_object('label', $4::text)) RETURNING id`, [T_A, W_A1, type, id]).then((r) => r.rows[0].id as string);
const observations = (tenant: string, ws: string, n: number) => h.admin.query(`
  INSERT INTO intelligence.observations (tenant_id, workspace_id, source_id, observed_at, language, content_ref, content_sha256, summary, retention_until)
  SELECT $1, $2, s.id, now() - interval '1 hour', 'en', 'obj://m22/' || g, repeat('b', 64), 'm22 ' || g, current_date + 30
    FROM generate_series(1, $3::int) g, (SELECT id FROM intelligence.sources WHERE tenant_id = $1 AND workspace_id = $2 LIMIT 1) s`, [tenant, ws, n]);

beforeAll(async () => {
  h = await startHarness({ relay: true, deps: { readPool: replica, metrics, broker },
    env: { DASHBOARD_CACHE_TTL_SECONDS: '60', RUM_ENABLED: 'true', RUM_COUNTRY_HEADER: 'X-Edge-Country', WEB_ALLOWED_ORIGINS: 'https://app.example',
      RELAY_BACKOFF_SECONDS: '1', RELAY_MAX_ATTEMPTS: '3', MONITORING_RUN_ON_REQUEST: 'false' } });
  await h.admin.query(`
    INSERT INTO identity.users (id, external_identity_id, email) VALUES
      ('11111111-0000-0000-0000-0000000022a1', 'idp|m22-a1', 'm22a1@a.test'), ('11111111-0000-0000-0000-0000000022a2', 'idp|m22-a2', 'm22a2@a.test'),
      ('22222222-0000-0000-0000-0000000022b1', 'idp|m22-b1', 'm22b1@b.test');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
      ('${T_A}', '11111111-0000-0000-0000-0000000022a1', '${W_A1}', 'analyst'), ('${T_A}', '11111111-0000-0000-0000-0000000022a2', '${W_A2}', 'analyst'),
      ('${T_B}', '22222222-0000-0000-0000-0000000022b1', '${W_B1}', 'analyst');
    INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code) VALUES ('${T_A}', 'a0000000-0000-0000-0000-0000000e0001', 'analytics');
    INSERT INTO intelligence.sources (tenant_id, workspace_id, source_type, name, access_terms, reliability) VALUES
      ('${T_A}', '${W_A1}', 'news_media', 'M22 A1', 'Test terms', 'B'), ('${T_A}', '${W_A2}', 'news_media', 'M22 A2', 'Test terms', 'B'),
      ('${T_B}', '${W_B1}', 'news_media', 'M22 B1', 'Test terms', 'B');`);
  await observations(T_A, W_A1, 7);
  await observations(T_A, W_A2, 3);
  await observations(T_B, W_B1, 5);
});
afterAll(async () => { await h.close(); await replica.end().catch(() => undefined); });

describe('dashboards: per-tenant cache and read replica', () => {
  it('serves each tenant and workspace its own aggregate, from the replica, and keeps it for the TTL', async () => {
    const [a1, a2, b1] = await Promise.all([h.token('idp|m22-a1'), h.token('idp|m22-a2'), h.token('idp|m22-b1')]);
    const sum = async (t: string, ws: string) => {
      const r = await http().get('/api/v1/intelligence/observations/summary').set(as(t, ws));
      expect(r.status).toBe(200);
      return r.body.data.total as number;
    };
    expect([await sum(a1, W_A1), await sum(a2, W_A2), await sum(b1, W_B1)]).toEqual([7, 3, 5]);
    // New rows in every workspace: each cached aggregate stays its own (never another's), until it expires.
    await observations(T_A, W_A1, 1);
    await observations(T_B, W_B1, 10);
    expect([await sum(a1, W_A1), await sum(a2, W_A2), await sum(b1, W_B1)]).toEqual([7, 3, 5]);
    // A person of tenant B naming tenant A's workspace is refused before any cache is read.
    expect((await http().get('/api/v1/intelligence/observations/summary').set(as(b1, W_A1))).status).toBeGreaterThanOrEqual(403);
    const out = metrics.render();
    expect(out).toMatch(/thyron_dashboard_cache_requests_total\{cache="intelligence.observation_summary",outcome="hit"\} 3/);
    expect(out).toMatch(/thyron_dashboard_cache_requests_total\{cache="intelligence.observation_summary",outcome="miss"\} 3/);
    expect(out).toMatch(/thyron_read_queries_total\{target="replica"\} [1-9]/);
  });

  it('keeps the module check outside the cache: a withdrawn entitlement refuses at once', async () => {
    const a1 = await h.token('idp|m22-a1');
    const first = await http().get('/api/v1/analytics/overview').set(as(a1, W_A1));
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ workspace_id: W_A1, accounts_connected: 1 });
    const a2 = await h.token('idp|m22-a2');
    expect((await http().get('/api/v1/analytics/overview').set(as(a2, W_A2))).body.data).toMatchObject({ workspace_id: W_A2, accounts_connected: 0 });
    await h.admin.query(`UPDATE commercial.module_entitlements SET enabled = false WHERE tenant_id = $1 AND module_code = 'analytics'`, [T_A]);
    const off = await http().get('/api/v1/analytics/overview').set(as(a1, W_A1));
    expect(off.status).toBe(403);
    expect(off.body.code).toBe('commercial.module_not_enabled');
  });

  it('applies row-level security on the replica exactly as on the primary, and falls back to the primary when the replica is gone', async () => {
    const ctxA = { tenantId: T_A, workspaceId: W_A2, actorId: '11111111-0000-0000-0000-0000000022a2', scope: 'workspace' as const };
    const reads = h.app.get(ReadDbService);
    const onReplica = await reads.withReadContext(ctxA, async (c) => (await c.query(`SELECT count(*)::int AS n, count(DISTINCT tenant_id)::int AS t FROM intelligence.observations`)).rows[0]);
    expect(onReplica).toEqual({ n: 3, t: 1 });
    // Writes are refused on the read path, wherever it runs.
    await expect(reads.withReadContext(ctxA, (c) => c.query(`DELETE FROM intelligence.observations`))).rejects.toThrow(/read-only/);
    const gone = new Pool({ host: '127.0.0.1', port: 1, database: DB, user: 'thyron_api_it', password: LOGIN_PASSWORD, connectionTimeoutMillis: 500 });
    const m = new MetricsRegistry();
    const fallback = new ReadDbService(h.app.get(DbService), gone, { maxLagSeconds: 10, retryAfterMs: 60000, lagCheckMs: 0 }, h.app.get(LOGGER), m);
    const onPrimary = await fallback.withReadContext(ctxA, async (c) => (await c.query(`SELECT count(*)::int AS n, count(DISTINCT tenant_id)::int AS t FROM intelligence.observations`)).rows[0]);
    expect(onPrimary).toEqual({ n: 3, t: 1 });
    expect(m.render()).toMatch(/thyron_read_queries_total\{target="primary_fallback"\} 1/);
    await gone.end().catch(() => undefined);
  });
});

describe('outbox relay on a message broker', () => {
  const relay = () => h.app.get(OutboxRelay);

  it('stores each event once, even when an acknowledgement is lost and the relay delivers it again', async () => {
    await relay().drain();
    const before = broker.messages.length;
    const e1 = await emit('test.broker_mtwentytwo', 'a1');
    const e2 = await emit('test.broker_mtwentytwo', 'a2');
    broker.crashAfterStore = 1;
    const first = await relay().drain();
    expect(first.retried).toBe(1);
    await new Promise((r) => setTimeout(r, 1200));
    await relay().drain();
    const mine = broker.messages.slice(before).map((m) => m.id);
    expect(mine.sort()).toEqual([e1, e2].sort());
    expect(broker.duplicates).toBeGreaterThanOrEqual(1);
    const rows = (await h.admin.query(`SELECT id, published_at IS NOT NULL AS done FROM events.outbox WHERE id = ANY ($1)`, [[e1, e2]])).rows;
    expect(rows.every((r) => r.done)).toBe(true);
    expect(metrics.render()).toMatch(/thyron_broker_publish_lag_seconds_count\{broker="memory"\} [1-9]/);
  });

  it('keeps an event in the outbox while the broker is down, then sets it aside after the retry limit', async () => {
    await relay().drain();
    const e = await emit('test.broker_mtwentytwo', 'down');
    broker.failNext = 100;
    await relay().drain();
    for (let i = 0; i < 2; i++) { await new Promise((r) => setTimeout(r, 2100 * (i + 1))); await relay().drain(); }
    const row = (await h.admin.query(`SELECT published_at FROM events.outbox WHERE id = $1`, [e])).rows[0];
    expect(row.published_at).toBeNull();
    expect(Number((await h.admin.query(`SELECT count(*) AS n FROM events.dead_letters WHERE event_id = $1`, [e])).rows[0].n)).toBe(1);
    expect(broker.messages.some((m) => m.id === e)).toBe(false);
    broker.failNext = 0;
  }, 20000);
});

describe('page-speed beacon', () => {
  const beacon = (body: unknown, headers: Record<string, string> = {}) => http().post('/api/rum/beacon')
    .set({ 'Content-Type': 'text/plain;charset=UTF-8', Origin: 'https://app.example', 'X-Forwarded-For': '203.0.113.77', ...headers })
    .send(typeof body === 'string' ? body : JSON.stringify(body));

  it('adds a beacon to the histograms without a token, cookie, address or page, and logs nothing of it', async () => {
    const logsBefore = h.logs.length;
    const r = await beacon({ v: 1, app: 'agency-portal', nav: 'load', ttfb: 80, fcp: 450, lcp: 700, load: 950 }, { 'X-Edge-Country': 'GH' });
    expect(r.status).toBe(204);
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(metrics.render()).toMatch(/thyron_rum_timing_seconds_count\{app="agency-portal",country="GH",nav="load",timing="fcp"\} 1/);
    const lines = h.logs.slice(logsBefore).join('\n');
    expect(lines).toMatch(/"path":"\/api\/rum\/beacon"/);
    expect(lines).not.toMatch(/203\.0\.113\.77|"ip"|agency-portal|GH/);
  });

  it('refuses anything but the fixed measurements, and counts nothing for Do Not Track, Global Privacy Control or another origin', async () => {
    expect((await beacon({ v: 1, app: 'agency-portal', nav: 'load', lcp: 1, user_id: 'x' })).status).toBe(400);
    expect((await beacon('{"v":1')).status).toBe(400);
    expect((await beacon({ v: 1, app: 'agency-portal', nav: 'load', lcp: 1 }, { DNT: '1', 'X-Edge-Country': 'NG' })).status).toBe(204);
    expect((await beacon({ v: 1, app: 'agency-portal', nav: 'load', lcp: 1 }, { 'Sec-GPC': '1', 'X-Edge-Country': 'NG' })).status).toBe(204);
    expect((await beacon({ v: 1, app: 'agency-portal', nav: 'load', lcp: 1 }, { Origin: 'https://elsewhere.example', 'X-Edge-Country': 'NG' })).status).toBe(204);
    expect(metrics.render()).not.toMatch(/country="NG"/);
    expect((await beacon('x'.repeat(5000))).status).toBe(413);
  });
});

// A real NATS server with JetStream, when its binary is on this machine (NATS_SERVER_BIN or nats-server on the PATH).
const natsBin = process.env.NATS_SERVER_BIN ?? (spawnSync('sh', ['-c', 'command -v nats-server']).stdout?.toString().trim() || '');
(natsBin ? describe : describe.skip)('outbox relay on a real NATS JetStream server', () => {
  let proc: ChildProcess;
  let dir: string;
  let port = 0;
  beforeAll(async () => {
    port = await new Promise<number>((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)); }); });
    dir = mkdtempSync(join(tmpdir(), 'thyron-nats-'));
    proc = spawn(natsBin, ['-js', '-a', '127.0.0.1', '-p', String(port), '-sd', dir, '--auth', 'test-only-token'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 800));
  });
  afterAll(() => { proc?.kill(); rmSync(dir, { recursive: true, force: true }); });

  it('creates the stream, publishes with acknowledgement and keeps one copy of an event delivered twice', async () => {
    const a = new NatsJetStreamAdapter({ url: `nats://127.0.0.1:${port}`, stream: 'THYRON_EVENTS_IT', subjectPrefix: 'thyron.events', timeoutMs: 3000,
      ensureStream: true, duplicateWindowSeconds: 600, replicas: 1, auth: { token: 'test-only-token' } });
    try {
      await a.publish('content.version.created', { event_id: 'n1' }, 'n1');
      await a.publish('content.version.created', { event_id: 'n1' }, 'n1');
      await a.publish('intelligence.live.changed', { event_id: 'n2' }, 'n2');
      const info = await a.streamInfo();
      expect(info?.state.messages).toBe(2);
      expect(info?.config).toMatchObject({ name: 'THYRON_EVENTS_IT', subjects: ['thyron.events.>'] });
      const wrong = new NatsJetStreamAdapter({ url: `nats://127.0.0.1:${port}`, stream: 'S', subjectPrefix: 'p', timeoutMs: 1000, ensureStream: false,
        duplicateWindowSeconds: 600, replicas: 1, auth: { token: 'wrong' } });
      await expect(wrong.publish('x', {}, 'x')).rejects.toThrow(/nats/i);
      await wrong.close();
    } finally {
      await a.close();
    }
  });
});
