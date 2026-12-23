import { Client } from 'pg';
import { MemoryVault } from '../../services/core-api/src/accounts/vault';
import { OutboxRelay } from '../../services/core-api/src/events/relay';
import { DB, startHarness, T_A, type Harness } from '../../services/core-api/test/integration/harness';
import { approvedItems, connector, FakePlatform, publish, queue, quietLogger, registry, seedAccounts, seedPublisher, worker, workerPool } from './support';

// Specification 13 §6 (event replay, duplicate event handling) and NFR-RL-04:
// events are delivered at least once and processed effectively once. The
// services write events to the transactional outbox (events.outbox,
// ADR-0021, services/core-api/src/events/outbox.ts); events.processed_events
// is the consumers' record (migration 0007); thyron_relay may read the
// outbox and mark events published (migration 0008).
//
// The relay and the consumers in the first tests are REFERENCE implementations
// written in this test, on the database's contract: they show that the schema
// and grants support replay and duplicate handling. The last test runs the
// production relay (M18).
let h: Harness;
const vault = new MemoryVault();
const platform = new FakePlatform('facebook');
const { logger } = quietLogger();
const CONSUMER = 'reliability.reference_consumer';
/** A relay login for these tests only (roles are cluster-wide: a name of its own, dropped afterwards). */
const RELAY_LOGIN = 'thyron_relay_rel';

beforeAll(async () => {
  await platform.start();
  h = await startHarness({ worker: true, relay: true, vault, connectors: registry([['facebook', connector('facebook', platform)]]),
    env: { PUBLISHING_RUN_ON_REQUEST: 'false' } });
  await seedPublisher(h);
  // The reference consumer's side effect: one row per event it acted on.
  await h.admin.query(`CREATE TABLE test.rel_side_effects (event_id uuid NOT NULL, consumer_run int NOT NULL);
    GRANT SELECT, INSERT ON test.rel_side_effects TO thyron_worker; GRANT USAGE ON SCHEMA test TO thyron_worker;
    DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${RELAY_LOGIN}') THEN
      CREATE ROLE ${RELAY_LOGIN} LOGIN PASSWORD 'integration-only' IN ROLE thyron_relay; END IF; END $$;`);
});
afterAll(async () => {
  await h?.admin.query(`DROP ROLE IF EXISTS ${RELAY_LOGIN}`).catch(() => undefined);
  await h?.close();
  await platform.stop();
});

function login(user: string) {
  return new Client({ host: process.env.PGHOST, port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined, database: DB, user, password: 'integration-only' });
}

/** The reference relay: takes unpublished events in order (SKIP LOCKED, so relays share the work), hands them over, marks them published. */
async function relay(c: Client, deliver: (e: { id: string; event_type: string }) => Promise<void>, batch = 50) {
  let n = 0;
  for (;;) {
    await c.query('BEGIN');
    await c.query('SET LOCAL ROLE thyron_relay');
    const rows = (await c.query(`SELECT id, event_type FROM events.outbox WHERE published_at IS NULL ORDER BY occurred_at, id LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [batch])).rows;
    for (const e of rows) await deliver(e);
    if (rows.length) await c.query(`UPDATE events.outbox SET published_at = now(), attempts = attempts + 1 WHERE id = ANY($1)`, [rows.map((r) => r.id)]);
    await c.query('COMMIT');
    n += rows.length;
    if (rows.length === 0) return n;
  }
}

/** The reference consumer: records the event and acts on it in one transaction, only if it has not been processed. */
async function consume(c: Client, eventId: string, run: number) {
  await c.query('BEGIN');
  try {
    await c.query('SET LOCAL ROLE thyron_worker');
    const first = (await c.query(`INSERT INTO events.processed_events (consumer, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING event_id`,
      [CONSUMER, eventId])).rowCount === 1;
    if (first) await c.query('INSERT INTO test.rel_side_effects (event_id, consumer_run) VALUES ($1, $2)', [eventId, run]);
    await c.query('COMMIT');
    return first;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  }
}

async function sideEffects() {
  return (await h.admin.query(`SELECT event_id, count(*)::int AS n FROM test.rel_side_effects GROUP BY event_id`)).rows as { event_id: string; n: number }[];
}

describe('the outbox', () => {
  it('an event commits with its change, and a refused change leaves no event', async () => {
    const accounts = await seedAccounts(h, vault, 'facebook', 3);
    const [a, b] = await approvedItems(h, 2);
    const before = (await h.admin.query(`SELECT count(*)::int AS n FROM events.outbox WHERE event_type = 'publishing.job.created'`)).rows[0].n;
    // Refused by the database (the approval is for another version): no job, no event.
    const refused = await publish(h, { versionId: a!.versionId, approvalId: b!.approvalId }, 'rel-ev-refused-1', accounts.slice(0, 2));
    expect(refused.status).toBe(403);
    expect((await h.admin.query(`SELECT count(*)::int AS n FROM events.outbox WHERE event_type = 'publishing.job.created'`)).rows[0].n).toBe(before);
    const ids = await queue(h, a!, 'rel-ev-ok-00001', accounts);
    const created = (await h.admin.query(`SELECT aggregate_id FROM events.outbox WHERE event_type = 'publishing.job.created' AND aggregate_id = ANY($1)`, [ids])).rows;
    expect(created.map((r) => r.aggregate_id).sort()).toEqual([...ids].sort());
    // Each step of the worker commits its own event with it, once.
    const pool = workerPool(DB, 2);
    try { await worker(pool, registry([['facebook', connector('facebook', platform)]]), vault, logger).drain(); } finally { await pool.end(); }
    for (const id of ids) {
      const types = (await h.admin.query(`SELECT event_type FROM events.outbox WHERE aggregate_id = $1 ORDER BY occurred_at, id`, [id])).rows.map((r) => r.event_type);
      expect(types).toEqual(['publishing.job.created', 'publishing.job.started', 'publishing.job.completed']);
    }
  });
});

describe('delivery, duplicates and replay (reference relay and consumer)', () => {
  it('two relays share the outbox: each event handed over once; duplicate deliveries have one effect', async () => {
    const r1 = login(RELAY_LOGIN); const r2 = login(RELAY_LOGIN);
    const consumers = Array.from({ length: 4 }, () => login('thyron_worker_it'));
    const [c1, c2, c3, c4] = consumers as [Client, Client, Client, Client];
    await Promise.all([r1, r2, ...consumers].map((c) => c.connect()));
    try {
      const handed: string[] = [];
      // At least once: each event handed over is delivered three times, twice concurrently on two connections.
      const deliver = (a: Client, b: Client) => async (e: { id: string }) => {
        handed.push(e.id);
        await Promise.all([consume(a, e.id, 1), consume(b, e.id, 1)]);
        await consume(a, e.id, 1);
      };
      const total = (await h.admin.query('SELECT count(*)::int AS n FROM events.outbox WHERE published_at IS NULL')).rows[0].n;
      expect(total).toBeGreaterThan(0);
      const [n1, n2] = await Promise.all([relay(r1, deliver(c1, c2), 5), relay(r2, deliver(c3, c4), 5)]);
      expect(n1 + n2).toBe(total);
      expect(new Set(handed).size).toBe(total);
      expect(handed).toHaveLength(total);
      const effects = await sideEffects();
      expect(effects).toHaveLength(total);
      expect(effects.every((e) => e.n === 1)).toBe(true);
      expect((await h.admin.query('SELECT count(*)::int AS n FROM events.outbox WHERE published_at IS NULL')).rows[0].n).toBe(0);

      // Replay: the relay is asked to deliver a tenant's events again (published_at cleared). Nothing happens twice.
      await r1.query('BEGIN');
      await r1.query('SET LOCAL ROLE thyron_relay');
      const replayed = (await r1.query('UPDATE events.outbox SET published_at = NULL WHERE tenant_id = $1 RETURNING id', [T_A])).rowCount;
      await r1.query('COMMIT');
      expect(replayed).toBeGreaterThan(0);
      let acted = 0;
      const again = await relay(r1, async (e) => { if (await consume(c1, e.id, 2)) acted++; });
      expect(again).toBe(replayed);
      expect(acted).toBe(0);
      expect((await sideEffects()).every((e) => e.n === 1)).toBe(true);
      expect((await h.admin.query('SELECT count(*)::int AS n FROM test.rel_side_effects WHERE consumer_run = 2')).rows[0].n).toBe(0);
    } finally {
      await Promise.all([r1, r2, ...consumers].map((c) => c.end()));
    }
  });

  it('a duplicate publishing event cannot cause a second post: the worker reads the job queue, not events', async () => {
    const accounts = await seedAccounts(h, vault, 'facebook', 1, undefined, 'dup');
    const [it_] = await approvedItems(h, 1);
    const [id] = await queue(h, it_!, 'rel-ev-dup-00001', accounts);
    // The same job.created event, delivered again (copied into the outbox as a redelivery would appear).
    await h.admin.query(`INSERT INTO events.outbox (tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
      SELECT tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload FROM events.outbox
       WHERE event_type = 'publishing.job.created' AND aggregate_id = $1`, [id]);
    const pool = workerPool(DB, 2);
    try {
      const w = worker(pool, registry([['facebook', connector('facebook', platform)]]), vault, logger);
      await Promise.all([w.drain(), w.drain()]);
    } finally { await pool.end(); }
    expect(platform.postsTo(`rel-ev-dup-00001:${accounts[0]}`)).toBe(1);
  });
});

// Production delivery (M18, migration 0038): the outbox relay
// (services/core-api/src/events/relay.ts) runs with the application on its
// own thyron_relay login, delivers every event at least once, in order per
// aggregate, to the subscribers (the notifications service records
// events.processed_events), retries with exponential back-off and sets an
// event aside as a dead letter after RELAY_MAX_ATTEMPTS (NFR-RL-05). Formerly
// the RELIABILITY GAP of this file.
describe('production delivery', () => {
  it('events written by the application are delivered and marked published', async () => {
    const accounts = await seedAccounts(h, vault, 'facebook', 1, undefined, 'gap');
    const [it_] = await approvedItems(h, 1);
    await queue(h, it_!, 'rel-ev-gap-00001', accounts);
    const relay = h.app.get(OutboxRelay);
    expect(relay.enabled).toBe(true);
    relay.start(200);
    await new Promise((r) => setTimeout(r, 3000));
    expect((await h.admin.query('SELECT count(*)::int AS n FROM events.outbox WHERE published_at IS NULL')).rows[0].n).toBe(0);
    expect((await h.admin.query('SELECT count(*)::int AS n FROM events.dead_letters')).rows[0].n).toBe(0);
    expect((await h.admin.query(`SELECT count(*)::int AS n FROM events.processed_events WHERE consumer = 'notifications'`)).rows[0].n).toBeGreaterThan(0);
  });
});
