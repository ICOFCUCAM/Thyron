import type { Logger } from '@thyron/observability';
import type { Pool } from 'pg';
import { loadConfig } from '../../src/config/config';
import { brokerSubscriber, eventEnvelope, OutboxRelay, type BrokerAdapter, type EventSubscriber, type RelayedEvent } from '../../src/events/relay';
import { MetricsRegistry } from '../../src/metrics/registry';
import { MemoryEmailAdapter, noticePath } from '../../src/notifications/notifications';

const logger = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as unknown as Logger;

const event = (over: Partial<RelayedEvent> = {}): RelayedEvent => ({
  id: '00000000-0000-0000-0000-0000000000e1', seq: 1, tenantId: '00000000-0000-0000-0000-0000000000a1', workspaceId: null, eventType: 'content.approved',
  eventVersion: 1, aggregateType: 'content_asset', aggregateId: '00000000-0000-0000-0000-0000000000b1', correlationId: 'req-1', actorType: 'user',
  actorId: 'u1', payload: { approval_id: 'x' }, occurredAt: new Date('2026-12-01T10:00:00Z'), attempts: 0, ...over,
});

/** A scripted database: events.claim_batch hands out the queue once; record_delivery answers by success and attempts. */
function fakePool(rows: Record<string, unknown>[], maxAttempts = 5) {
  const recorded: { id: string; ok: boolean; error: string | null }[] = [];
  let handed = false;
  const client = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('events.claim_batch')) {
        const out = handed ? [] : rows;
        handed = true;
        return { rows: out };
      }
      if (sql.includes('events.record_delivery')) {
        const [id, ok, error] = params as [string, boolean, string | null];
        recorded.push({ id, ok, error });
        const attempts = Number(rows.find((r) => r.id === id)?.attempts ?? 0) + 1;
        return { rows: [{ o: ok ? 'delivered' : attempts >= maxAttempts ? 'dead_lettered' : 'retry' }] };
      }
      if (sql.includes('events.relay_health')) return { rows: [{ pending: '1', retrying: '0', oldest_pending_seconds: 3, dead_letters_open: '0' }] };
      return { rows: [] };
    },
    release() { /* pooled */ },
  };
  return { pool: { connect: async () => client, end: async () => undefined } as unknown as Pool, recorded };
}

const row = (id: string, eventType: string, attempts = 0) => ({
  id, seq: '1', tenant_id: null, workspace_id: null, event_type: eventType, event_version: 1, aggregate_type: 'thing', aggregate_id: id,
  correlation_id: null, actor_type: 'system', actor_id: null, payload: {}, occurred_at: new Date(), attempts,
});

describe('the outbox relay (M18; NFR-RL-05)', () => {
  const settings = { batch: 10, maxAttempts: 5, backoffSeconds: 2 };

  it('delivers each claimed event to every subscriber that accepts it, and records the delivery', async () => {
    const got: string[] = [];
    const subs: EventSubscriber[] = [
      { name: 'first', accepts: () => true, deliver: async (e) => { got.push(`first:${e.eventType}`); } },
      { name: 'second', accepts: (t) => t.startsWith('content.'), deliver: async (e) => { got.push(`second:${e.eventType}`); } },
    ];
    const { pool, recorded } = fakePool([row('00000000-0000-0000-0000-000000000001', 'content.approved'), row('00000000-0000-0000-0000-000000000002', 'publishing.job.failed')]);
    const metrics = new MetricsRegistry();
    const r = await new OutboxRelay(pool, settings, subs, logger, metrics).runOnce();
    expect(r).toEqual({ claimed: 2, delivered: 2, retried: 0, deadLettered: 0 });
    expect(got).toEqual(['first:content.approved', 'second:content.approved', 'first:publishing.job.failed']);
    expect(recorded.every((x) => x.ok && x.error === null)).toBe(true);
    const text = metrics.render();
    expect(text).toContain('thyron_events_emitted_total{event_type="content.approved"} 1');
    expect(text).toContain('thyron_outbox_oldest_unpublished_age_seconds 3');
    expect(text).toMatch(/thyron_event_delivery_lag_seconds_count\{consumer="relay"\} 2/);
  });

  it('a failing subscriber makes the event retry, naming the subscriber; at the limit it is a dead letter', async () => {
    const subs: EventSubscriber[] = [{ name: 'flaky', accepts: () => true, deliver: async () => { throw new Error('down'); } }];
    const { pool, recorded } = fakePool([row('00000000-0000-0000-0000-000000000003', 'x.y'), row('00000000-0000-0000-0000-000000000004', 'x.y', 4)]);
    const metrics = new MetricsRegistry();
    const r = await new OutboxRelay(pool, settings, subs, logger, metrics).runOnce();
    expect(r).toEqual({ claimed: 2, delivered: 0, retried: 1, deadLettered: 1 });
    expect(recorded.map((x) => x.error)).toEqual(['flaky: down', 'flaky: down']);
    expect(metrics.render()).toContain('thyron_dead_letter_messages_total{consumer="flaky",stream="outbox"} 1');
  });

  it('is off without its login, and refuses an unsafe subscriber name', async () => {
    const relay = new OutboxRelay(null, settings, [], logger);
    expect(relay.enabled).toBe(false);
    await expect(relay.runOnce()).resolves.toEqual({ claimed: 0, delivered: 0, retried: 0, deadLettered: 0 });
    expect(() => new OutboxRelay(null, settings, [{ name: 'Bad Name', accepts: () => true, deliver: async () => undefined }], logger)).toThrow();
  });

  it('a broker adapter is a subscriber: the catalogue envelope, the event type as subject and the event id for de-duplication', async () => {
    const sent: unknown[] = [];
    const adapter: BrokerAdapter = { name: 'test', publish: async (subject, envelope, id) => { sent.push({ subject, envelope, id }); } };
    const s = brokerSubscriber(adapter);
    expect(s.name).toBe('broker_test');
    await s.deliver(event());
    expect(sent).toEqual([{ subject: 'content.approved', id: event().id, envelope: eventEnvelope(event()) }]);
    expect(eventEnvelope(event())).toMatchObject({ event_id: event().id, event_type: 'content.approved', actor: { type: 'user', id: 'u1' } });
  });
});

describe('the metrics registry histogram', () => {
  it('renders cumulative buckets, sum and count', () => {
    const m = new MetricsRegistry();
    const h = m.histogram('x_seconds', 'help', [1, 5], { consumer: 'relay' });
    h.observe(0.5); h.observe(2); h.observe(10);
    const t = m.render();
    expect(t).toContain('# TYPE x_seconds histogram');
    expect(t).toContain('x_seconds_bucket{consumer="relay",le="1"} 1');
    expect(t).toContain('x_seconds_bucket{consumer="relay",le="5"} 2');
    expect(t).toContain('x_seconds_bucket{consumer="relay",le="+Inf"} 3');
    expect(t).toContain('x_seconds_sum{consumer="relay"} 12.5');
    expect(t).toContain('x_seconds_count{consumer="relay"} 3');
    expect(() => m.histogram('x_seconds', 'help', [1], { le: '1' })).toThrow();
  });
});

describe('notifications (M18)', () => {
  it('a notice links to the screen that shows its subject', () => {
    expect(noticePath('incident', 'i1', {})).toBe('/incidents/i1');
    expect(noticePath('content_asset', 'a1', { asset_id: 'a2' })).toBe('/content/a2');
    expect(noticePath('unknown', 'z', {})).toBe('/notifications');
  });

  it('the memory e-mail adapter is for development and tests', async () => {
    const a = new MemoryEmailAdapter();
    a.failNext = 1;
    const n = { deliveryId: 'd', tenantId: 't', to: 'x@example.test', kind: 'incident.declared', severity: 'critical' as const, subjectType: 'incident',
      subjectId: 'i', params: {}, createdAt: new Date(), path: '/incidents/i' };
    await expect(a.send(n)).rejects.toThrow('adapter refused');
    await a.send(n);
    expect(a.sent).toHaveLength(1);
  });

  it('the relay and the scheduled jobs have bounded settings with the NFR-RL-05 defaults', () => {
    const base = { DATABASE_URL: 'postgres://x/y', OIDC_ISSUER: 'http://idp', OIDC_AUDIENCE: 'thyron', OIDC_JWKS_URI: 'http://idp/jwks' };
    const c = loadConfig(base as NodeJS.ProcessEnv);
    expect(c.RELAY_MAX_ATTEMPTS).toBe(5);
    expect(c.RELAY_DATABASE_URL).toBeUndefined();
    expect(c.RETENTION_INTERVAL_MS).toBe(86400000);
    expect(() => loadConfig({ ...base, RELAY_MAX_ATTEMPTS: '0' } as NodeJS.ProcessEnv)).toThrow();
    expect(() => loadConfig({ ...base, RELAY_DATABASE_URL: 'http://not-postgres' } as NodeJS.ProcessEnv)).toThrow();
  });
});
