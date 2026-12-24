import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import { loadConfig } from '../../src/config/config';
import type { DbService } from '../../src/db/db.service';
import { isConnectionFailure, ReadDbService } from '../../src/db/read-db.service';
import { cacheKey, TenantCache, type CacheScope } from '../../src/db/tenant-cache';
import { NatsJetStreamAdapter, subjectFor, brokerFromConfig } from '../../src/events/nats';
import { brokerSubscriber, type RelayedEvent } from '../../src/events/relay';
import { MetricsRegistry } from '../../src/metrics/registry';
import { countryOf, optedOut, RumBeacon, RumController, type RumSettings } from '../../src/metrics/rum.controller';
import { MemoryJetStream } from '../support/memory-broker';

const logger = { warn: () => undefined, info: () => undefined, error: () => undefined } as unknown as Logger;
const A: CacheScope = { tenantId: 'a0000000-0000-0000-0000-000000000000', workspaceId: 'a0000000-0000-0000-0000-00000000a001', scope: 'workspace', roles: ['analyst'] };
const B: CacheScope = { tenantId: 'b0000000-0000-0000-0000-000000000000', workspaceId: 'b0000000-0000-0000-0000-00000000b001', scope: 'workspace', roles: ['analyst'] };

describe('per-tenant dashboard cache (M22)', () => {
  const cache = (ttlSeconds = 30, maxEntries = 100) => new TenantCache({ ttlSeconds, maxEntries }, new MetricsRegistry());

  it('never serves one tenant\'s aggregate to another, whatever the parameters', async () => {
    const c = cache();
    const a = await c.get(A, 'analytics.overview', { period: 'last_30_days' }, async () => ({ tenant: 'A', publications: 7 }));
    const b = await c.get(B, 'analytics.overview', { period: 'last_30_days' }, async () => ({ tenant: 'B', publications: 1 }));
    expect(a.tenant).toBe('A');
    expect(b.tenant).toBe('B');
    // The same workspace id under another tenant (impossible in the database, but the key must not rely on it).
    const forged = { ...B, workspaceId: A.workspaceId };
    expect((await c.get(forged, 'analytics.overview', { period: 'last_30_days' }, async () => ({ tenant: 'B2', publications: 0 }))).tenant).toBe('B2');
    expect((await c.get(A, 'analytics.overview', { period: 'last_30_days' }, async () => ({ tenant: 'never', publications: -1 }))).tenant).toBe('A');
  });

  it('keys every part of the row-level-security context: workspace, scope and roles', async () => {
    const c = cache();
    let n = 0;
    const compute = async () => ++n;
    await c.get(A, 'x.summary', {}, compute);
    await c.get({ ...A, workspaceId: 'a0000000-0000-0000-0000-00000000a002' }, 'x.summary', {}, compute);
    await c.get({ ...A, workspaceId: null, scope: 'tenant' }, 'x.summary', {}, compute);
    await c.get({ ...A, scope: 'tenant' }, 'x.summary', {}, compute);
    await c.get({ ...A, roles: ['client_admin'] }, 'x.summary', {}, compute);
    await c.get(A, 'x.summary', { period: 'last_7_days' }, compute);
    expect(n).toBe(6);
    expect(await c.get({ ...A, roles: ['analyst'] }, 'x.summary', {}, compute)).toBe(1);
    // Per-user entries for a route whose rows depend on the person.
    expect(cacheKey({ ...A, perUser: true, userId: 'u1' }, 'x.mine')).not.toBe(cacheKey({ ...A, perUser: true, userId: 'u2' }, 'x.mine'));
    expect(() => cacheKey({ ...A, perUser: true }, 'x.mine')).toThrow(/needs the user/);
  });

  it('refuses an entry without a tenant', async () => {
    const c = cache();
    await expect(c.get({ ...A, tenantId: '' }, 'x.summary', {}, async () => 1)).rejects.toThrow(/belongs to a tenant/);
  });

  it('expires after the TTL, computes once for concurrent misses, keeps no failure and evicts the oldest', async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    try {
      const c = cache(10, 2);
      let n = 0;
      const slow = () => new Promise<number>((r) => setTimeout(() => r(++n), 5));
      const both = Promise.all([c.get(A, 'x.s', {}, slow), c.get(A, 'x.s', {}, slow)]);
      await jest.advanceTimersByTimeAsync(10);
      expect(await both).toEqual([1, 1]);
      jest.setSystemTime(1_000_000 + 11_000);
      const again = c.get(A, 'x.s', {}, slow);
      await jest.advanceTimersByTimeAsync(10);
      expect(await again).toBe(2);
      await expect(c.get(B, 'x.s', {}, async () => { throw new Error('db down'); })).rejects.toThrow('db down');
      expect(await c.get(B, 'x.s', {}, async () => 42)).toBe(42);
      await c.get(A, 'x.t', {}, async () => 3);
      expect(c.size).toBe(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('is off with a TTL of 0 (the default)', async () => {
    const c = cache(0);
    let n = 0;
    await c.get(A, 'x.s', {}, async () => ++n);
    await c.get(A, 'x.s', {}, async () => ++n);
    expect(n).toBe(2);
    expect(c.enabled).toBe(false);
    expect(loadConfig(baseEnv()).DASHBOARD_CACHE_TTL_SECONDS).toBe(0);
  });

  it('forgets a tenant without touching another', async () => {
    const c = cache();
    await c.get(A, 'x.s', {}, async () => 1);
    await c.get(B, 'x.s', {}, async () => 2);
    c.forgetTenant(A.tenantId);
    expect(await c.get(A, 'x.s', {}, async () => 3)).toBe(3);
    expect(await c.get(B, 'x.s', {}, async () => 4)).toBe(2);
  });
});

// ---------------------------------------------------------------- read replica
interface FakeClient { queries: string[]; released: unknown[] }
function fakePool(opts: { connectError?: unknown; queryError?: unknown; lag?: number | null }): Pool & { client: FakeClient; connects: number } {
  const client: FakeClient = { queries: [], released: [] };
  const pool = {
    client, connects: 0,
    async connect() {
      pool.connects++;
      if (opts.connectError) throw opts.connectError;
      return {
        async query(sql: string) {
          client.queries.push(sql);
          if (opts.queryError && /SELECT 'work'/.test(sql)) throw opts.queryError;
          return { rows: [{ v: 'replica' }] };
        },
        release(e?: unknown) { client.released.push(e); },
      } as unknown as PoolClient;
    },
    async query() {
      if (opts.connectError) throw opts.connectError;
      return { rows: [{ lag: opts.lag ?? 0 }] };
    },
    async end() { /* nothing */ },
  };
  return pool as unknown as Pool & { client: FakeClient; connects: number };
}
const primary = { withContext: jest.fn(async (_ctx: unknown, fn: (c: PoolClient) => Promise<unknown>) => fn({ query: async () => ({ rows: [{ v: 'primary' }] }) } as unknown as PoolClient)) };
const ctx = { tenantId: A.tenantId, workspaceId: A.workspaceId, actorId: 'u1', scope: 'workspace' as const };
const work = async (c: PoolClient) => ((await c.query(`SELECT 'work'`)).rows[0] as { v: string }).v;

describe('read replica with fallback to the primary (M22)', () => {
  beforeEach(() => primary.withContext.mockClear());

  it('reads from the primary when no replica is configured', async () => {
    const r = new ReadDbService(primary as unknown as DbService, null, { maxLagSeconds: 10, retryAfterMs: 1000, lagCheckMs: 0 }, logger, new MetricsRegistry());
    expect(await r.withReadContext(ctx, work)).toBe('primary');
    expect(r.replicaConfigured).toBe(false);
  });

  it('runs on the replica read-only, as thyron_app, with the request\'s tenant context', async () => {
    const pool = fakePool({});
    const m = new MetricsRegistry();
    const r = new ReadDbService(primary as unknown as DbService, pool, { maxLagSeconds: 10, retryAfterMs: 1000, lagCheckMs: 0 }, logger, m);
    expect(await r.withReadContext(ctx, work)).toBe('replica');
    expect(pool.client.queries[0]).toBe('BEGIN READ ONLY');
    expect(pool.client.queries[1]).toBe('SET LOCAL ROLE thyron_app');
    expect(pool.client.queries[2]).toMatch(/set_config\('app.tenant_id'/);
    expect(pool.client.queries.at(-1)).toBe('COMMIT');
    expect(primary.withContext).not.toHaveBeenCalled();
    expect(m.render()).toMatch(/thyron_read_queries_total\{target="replica"\} 1/);
  });

  it('falls back to the primary when the replica cannot be reached, and leaves it alone for a while', async () => {
    const pool = fakePool({ connectError: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    const m = new MetricsRegistry();
    const r = new ReadDbService(primary as unknown as DbService, pool, { maxLagSeconds: 10, retryAfterMs: 60000, lagCheckMs: 60000 }, logger, m);
    expect(await r.withReadContext(ctx, work)).toBe('primary');
    expect(await r.withReadContext(ctx, work)).toBe('primary');
    expect(pool.connects).toBe(0);
    expect(m.render()).toMatch(/thyron_read_queries_total\{target="primary_fallback"\} 2/);
    expect(m.render()).toMatch(/thyron_read_replica_failures_total 1/);
  });

  it('falls back when the replica drops the connection mid-read, and discards that connection', async () => {
    const pool = fakePool({ queryError: Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' }) });
    const r = new ReadDbService(primary as unknown as DbService, pool, { maxLagSeconds: 10, retryAfterMs: 60000, lagCheckMs: 0 }, logger, new MetricsRegistry());
    expect(await r.withReadContext(ctx, work)).toBe('primary');
    expect(pool.client.released[0]).toBeInstanceOf(Error);
  });

  it('never retries a refusal from the database elsewhere', async () => {
    const pool = fakePool({ queryError: Object.assign(new Error('permission denied'), { code: '42501' }) });
    const r = new ReadDbService(primary as unknown as DbService, pool, { maxLagSeconds: 10, retryAfterMs: 1000, lagCheckMs: 0 }, logger, new MetricsRegistry());
    await expect(r.withReadContext(ctx, work)).rejects.toThrow('permission denied');
    expect(primary.withContext).not.toHaveBeenCalled();
    expect(pool.client.queries).toContain('ROLLBACK');
  });

  it('uses the primary while the replica is further behind than allowed', async () => {
    const pool = fakePool({ lag: 120 });
    const m = new MetricsRegistry();
    const r = new ReadDbService(primary as unknown as DbService, pool, { maxLagSeconds: 10, retryAfterMs: 1000, lagCheckMs: 0 }, logger, m);
    expect(await r.withReadContext(ctx, work)).toBe('primary');
    expect(m.render()).toMatch(/thyron_read_replica_lag_seconds 120/);
  });

  it('tells connection failures from answers', () => {
    expect(isConnectionFailure({ code: '08006' })).toBe(true);
    expect(isConnectionFailure({ code: '57P03' })).toBe(true);
    expect(isConnectionFailure(new Error('Connection terminated unexpectedly'))).toBe(true);
    expect(isConnectionFailure({ code: '42501' })).toBe(false);
    expect(isConnectionFailure({ code: '23514' })).toBe(false);
    expect(isConnectionFailure(null)).toBe(false);
  });
});

// ---------------------------------------------------------------- real-user monitoring
function baseEnv(extra: Record<string, string> = {}) {
  return { NODE_ENV: 'test', DATABASE_URL: 'postgres://x/y', OIDC_ISSUER: 'https://id.example/', OIDC_AUDIENCE: 'a', OIDC_JWKS_URI: 'https://id.example/jwks',
    OIDC_ALGORITHMS: 'RS256', ...extra };
}
const ORIGIN = 'https://app.example';
function beaconReq(body: unknown, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { origin: ORIGIN, ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])) };
  return { header: (n: string) => h[n.toLowerCase()], rawBody: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) } as never;
}
const rum = (s: Partial<RumSettings> = {}) => {
  const m = new MetricsRegistry();
  return { m, c: new RumController({ enabled: true, countryHeader: 'x-edge-country', countries: [], maxPerSecond: 100, allowedOrigins: [ORIGIN], ...s }, m) };
};
const good = { v: 1, app: 'client-portal', nav: 'load', ttfb: 120, fcp: 640, lcp: 900, load: 1100, cls: 0.02 };

describe('real-user monitoring beacon (M22)', () => {
  it('is off by default, everywhere', () => {
    const c = loadConfig(baseEnv());
    expect(c.RUM_ENABLED).toBe(false);
    expect(c.RUM_COUNTRY_HEADER).toBeUndefined();
    expect(c.RUM_COUNTRIES).toEqual([]);
    const { c: ctl } = rum({ enabled: false });
    expect(() => ctl.beacon(beaconReq(good))).toThrow(expect.objectContaining({ status: 404 }));
  });

  it('records timings by application, country and timing only, in seconds', () => {
    const { m, c } = rum();
    c.beacon(beaconReq(good, { 'X-Edge-Country': 'ke' }));
    const out = m.render();
    expect(out).toMatch(/thyron_rum_timing_seconds_count\{app="client-portal",country="KE",nav="load",timing="lcp"\} 1/);
    expect(out).toMatch(/thyron_rum_timing_seconds_sum\{app="client-portal",country="KE",nav="load",timing="lcp"\} 0.9/);
    expect(out).toMatch(/thyron_rum_layout_shift_count\{app="client-portal",country="KE"\} 1/);
    expect(out).toMatch(/thyron_rum_beacons_total\{outcome="recorded"\} 1/);
    // Every label of every RUM series is one of the four fixed names.
    for (const line of out.split('\n').filter((l) => l.startsWith('thyron_rum_'))) {
      const labels = [...line.matchAll(/([a-z_]+)="/g)].map((x) => x[1]);
      for (const l of labels) expect(['app', 'country', 'timing', 'nav', 'le', 'outcome']).toContain(l);
    }
  });

  it('stores no personal data: identifiers, addresses, pages and anything else are refused', () => {
    const { m, c } = rum();
    for (const extra of [{ user_id: 'u1' }, { url: 'https://app.example/cases/123' }, { path: '/cases/123' }, { ip: '203.0.113.9' }, { ua: 'Mozilla' },
      { session: 'abc' }, { tenant_id: A.tenantId }]) {
      expect(() => c.beacon(beaconReq({ ...good, ...extra }))).toThrow(expect.objectContaining({ status: 400 }));
    }
    expect(RumBeacon.safeParse({ ...good, app: 'somewhere-else' }).success).toBe(false);
    expect(RumBeacon.safeParse({ ...good, lcp: -1 }).success).toBe(false);
    expect(() => c.beacon(beaconReq('not json'))).toThrow(expect.objectContaining({ status: 400 }));
    expect(m.render()).not.toMatch(/thyron_rum_timing_seconds_count/);
  });

  it('takes the country from the configured edge header only, else "unknown"', () => {
    const req = (h: Record<string, string>) => ({ header: (n: string) => h[n.toLowerCase()] });
    expect(countryOf(req({ 'x-edge-country': 'xn' }), 'x-edge-country')).toBe('XN');
    expect(countryOf(req({ 'x-edge-country': 'XX' }), 'x-edge-country')).toBe('unknown');
    expect(countryOf(req({ 'x-edge-country': 'T1' }), 'x-edge-country')).toBe('unknown');
    expect(countryOf(req({ 'x-edge-country': 'Narnia' }), 'x-edge-country')).toBe('unknown');
    expect(countryOf(req({ 'x-edge-country': 'XN' }), null)).toBe('unknown');
    expect(countryOf(req({}), 'x-edge-country')).toBe('unknown');
  });

  it('respects Do Not Track and Global Privacy Control', () => {
    const { m, c } = rum();
    c.beacon(beaconReq(good, { DNT: '1' }));
    c.beacon(beaconReq(good, { 'Sec-GPC': '1' }));
    expect(optedOut({ header: (n: string) => (n === 'sec-gpc' ? '1' : undefined) })).toBe(true);
    expect(m.render()).toMatch(/thyron_rum_beacons_total\{outcome="opted_out"\} 2/);
    expect(m.render()).not.toMatch(/thyron_rum_timing_seconds_count/);
  });

  it('ignores other origins, countries not switched on, and floods', () => {
    const { m, c } = rum({ countries: ['KE'], maxPerSecond: 2 });
    c.beacon(beaconReq(good, { origin: 'https://elsewhere.example', 'x-edge-country': 'KE' }));
    c.beacon(beaconReq(good, { 'x-edge-country': 'TZ' }));
    c.beacon(beaconReq(good));
    for (let i = 0; i < 4; i++) c.beacon(beaconReq(good, { 'x-edge-country': 'KE' }));
    const out = m.render();
    expect(out).toMatch(/outcome="foreign_origin"\} 1/);
    expect(out).toMatch(/outcome="country_not_enabled"\} 2/);
    expect(out).toMatch(/outcome="recorded"\} 2/);
    expect(out).toMatch(/outcome="rate_limited"\} 2/);
  });
});

// ---------------------------------------------------------------- broker
const ev = (id: string, occurredAt = new Date()): RelayedEvent => ({ id, seq: 1, tenantId: A.tenantId, workspaceId: A.workspaceId, eventType: 'content.version.created',
  eventVersion: 1, aggregateType: 'content', aggregateId: 'x', correlationId: null, actorType: 'user', actorId: null, payload: { a: 1 }, occurredAt, attempts: 0 });

describe('message broker adapter (M22)', () => {
  it('is in-process by default: no broker unless EVENT_BROKER names one', () => {
    const c = loadConfig(baseEnv());
    expect(c.EVENT_BROKER).toBe('none');
    expect(brokerFromConfig(c, {})).toBeNull();
    expect(() => loadConfig(baseEnv({ EVENT_BROKER: 'nats' }))).toThrow(/NATS_URL/);
    expect(() => loadConfig(baseEnv({ EVENT_BROKER: 'kafka' }))).toThrow(/EVENT_BROKER/);
    const n = loadConfig(baseEnv({ EVENT_BROKER: 'nats', NATS_URL: 'nats://127.0.0.1:4222' }));
    expect(brokerFromConfig(n, {})).toBeInstanceOf(NatsJetStreamAdapter);
  });

  it('publishes each event once to the stream however often the relay delivers it (exactly one message per event)', async () => {
    const broker = new MemoryJetStream();
    const m = new MetricsRegistry();
    const sub = brokerSubscriber(broker, () => true, m);
    await sub.deliver(ev('e1'));
    broker.crashAfterStore = 1;
    await expect(sub.deliver(ev('e2'))).rejects.toThrow('acknowledgement lost');
    await sub.deliver(ev('e2')); // the relay's retry
    await sub.deliver(ev('e1')); // a relay that died before recording the delivery
    expect(broker.messages.map((x) => x.id)).toEqual(['e1', 'e2']);
    expect(broker.duplicates).toBe(2);
    expect(broker.messages[0]!.envelope).toMatchObject({ event_id: 'e1', event_type: 'content.version.created', tenant_id: A.tenantId });
    expect(m.render()).toMatch(/thyron_broker_publish_failures_total\{broker="memory"\} 1/);
    expect(m.render()).toMatch(/thyron_broker_publish_lag_seconds_count\{broker="memory"\} 3/);
    expect(sub.name).toBe('broker_memory');
  });

  it('names subjects from the event type under the prefix', () => {
    expect(subjectFor('thyron.events', 'intelligence.live.changed')).toBe('thyron.events.intelligence.live.changed');
    expect(subjectFor('thyron.events', 'a b.c>*')).toBe('thyron.events.a_b.c__');
    expect(() => subjectFor('p', '...')).toThrow();
  });
});

// A NATS server speaking just enough of the protocol for the adapter: INFO, CONNECT, PING, SUB, HPUB and JetStream's
// acknowledgement with de-duplication by Nats-Msg-Id.
function fakeNats(): Promise<{ server: Server; port: number; stored: string[]; connects: Record<string, unknown>[] }> {
  const stored: string[] = [];
  const connects: Record<string, unknown>[] = [];
  const server = createServer((sock: Socket) => {
    sock.write(`INFO {"server_id":"fake","version":"2.10.0","headers":true,"jetstream":true,"max_payload":1048576}\r\n`);
    let buf = Buffer.alloc(0);
    let sid = '1';
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const i = buf.indexOf('\r\n');
        if (i < 0) return;
        const line = buf.subarray(0, i).toString();
        if (line.startsWith('HPUB ')) {
          const [, subject, reply, hl, tl] = line.split(' ');
          const total = Number(tl);
          if (buf.length < i + 2 + total + 2) return;
          const hdr = buf.subarray(i + 2, i + 2 + Number(hl)).toString();
          buf = buf.subarray(i + 2 + total + 2);
          const id = /Nats-Msg-Id: (.*)\r\n/.exec(hdr)![1]!;
          const duplicate = stored.includes(id);
          if (!duplicate) stored.push(id);
          const ack = subject!.startsWith('thyron.events.') ? JSON.stringify({ stream: 'THYRON_EVENTS', seq: stored.length, ...(duplicate ? { duplicate: true } : {}) })
            : JSON.stringify({ error: { code: 503, description: 'no stream' } });
          sock.write(`MSG ${reply} ${sid} ${Buffer.byteLength(ack)}\r\n${ack}\r\n`);
          continue;
        }
        buf = buf.subarray(i + 2);
        if (line.startsWith('CONNECT ')) connects.push(JSON.parse(line.slice(8)));
        else if (line === 'PING') sock.write('PONG\r\n');
        else if (line.startsWith('SUB ')) sid = line.split(' ')[2]!;
      }
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: (server.address() as AddressInfo).port, stored, connects })));
}

describe('NATS JetStream adapter, protocol (M22)', () => {
  it('publishes with Nats-Msg-Id, reads the acknowledgement and is de-duplicated by the stream', async () => {
    const f = await fakeNats();
    const a = new NatsJetStreamAdapter({ url: `nats://127.0.0.1:${f.port}`, stream: 'THYRON_EVENTS', subjectPrefix: 'thyron.events', timeoutMs: 2000,
      ensureStream: false, duplicateWindowSeconds: 7200, replicas: 1, auth: { token: 'test-only-token' } });
    try {
      await a.publish('content.version.created', { event_id: 'e1' }, 'e1');
      await a.publish('content.version.created', { event_id: 'e1' }, 'e1');
      await a.publish('content.version.created', { event_id: 'e2' }, 'e2');
      expect(f.stored).toEqual(['e1', 'e2']);
      expect(f.connects[0]).toMatchObject({ headers: true, auth_token: 'test-only-token', verbose: false });
    } finally {
      await a.close();
      f.server.close();
    }
  });

  it('fails a publish the stream refuses or never acknowledges (the relay retries it)', async () => {
    const f = await fakeNats();
    const a = new NatsJetStreamAdapter({ url: `nats://127.0.0.1:${f.port}`, stream: 'THYRON_EVENTS', subjectPrefix: 'other.prefix', timeoutMs: 2000,
      ensureStream: false, duplicateWindowSeconds: 7200, replicas: 1 });
    try {
      await expect(a.publish('content.version.created', {}, 'e1')).rejects.toThrow(/no stream/);
    } finally {
      await a.close();
      f.server.close();
    }
    const down = new NatsJetStreamAdapter({ url: 'nats://127.0.0.1:1', stream: 'S', subjectPrefix: 'p', timeoutMs: 500, ensureStream: false, duplicateWindowSeconds: 60, replicas: 1 });
    await expect(down.publish('x', {}, 'e')).rejects.toThrow(/nats/);
    await down.close();
    expect(() => new NatsJetStreamAdapter({ url: 'http://x', stream: 'S', subjectPrefix: 'p', timeoutMs: 500, ensureStream: false, duplicateWindowSeconds: 60, replicas: 1 })).toThrow();
  });
});
