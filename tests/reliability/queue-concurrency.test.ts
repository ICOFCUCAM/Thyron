import { MemoryVault } from '../../services/core-api/src/accounts/vault';
import type { PublishingRunner } from '../../services/core-api/src/publishing/runner';
import { DB, startHarness, type Harness } from '../../services/core-api/test/integration/harness';
import {
  ageStarted, approvedItem, approvedItems, connector, due, FakePlatform, outbox, percentile, queue, quietLogger, registry, seedAccounts, seedPublisher,
  worker, workerPool,
} from './support';

// Specification 13 §5 (500 concurrent queued worker tasks, 100 concurrent
// publishing workers, queue recovery: no lost acknowledged jobs) and
// NFR-RL-01. The queue is publishing.jobs, claimed with FOR UPDATE SKIP
// LOCKED by publishing.next_job() (migration 0019). Each worker is a real
// PublishingRunner with its own connector; they share one thyron_worker pool,
// as worker processes share a database. The pool is kept small (the
// database's connection limit is shared with other suites), so 100 workers
// contend for 20 connections: more contention than 100 workers with one
// connection each, not less.
const TASKS = 500;
const WORKERS = 100;
const POOL = 20;

let h: Harness;
const vault = new MemoryVault();
const platform = new FakePlatform('facebook');
const { logger, lines } = quietLogger();
let pool: ReturnType<typeof workerPool>;
let accounts: string[];

beforeAll(async () => {
  await platform.start();
  h = await startHarness({ worker: true, vault, connectors: registry([['facebook', connector('facebook', platform)]]),
    // The burst is one customer's hundreds of requests in seconds: the per-customer API limit (M18,
    // its own tests in core-api) would refuse most of them, and the queue is what is under test here.
    env: { PUBLISHING_RUN_ON_REQUEST: 'false', API_RATE_LIMIT_BACKEND: 'off' } });
  await seedPublisher(h);
  accounts = await seedAccounts(h, vault, 'facebook', TASKS);
  pool = workerPool(DB, POOL);
});
afterAll(async () => { await pool?.end(); await h?.close(); await platform.stop(); });

const workers = (n: number, tag: string) => Array.from({ length: n }, (_, i) =>
  worker(pool, registry([['facebook', connector('facebook', platform, { worker: `${tag}${i}` })]]), vault, logger));

/** Queues one job per item, `parallel` requests at a time, each with its own Idempotency-Key; returns the acknowledged job ids. */
async function queueEach(items: { versionId: string; approvalId: string }[], accountIds: string[], tag: string, parallel = 10) {
  const out: string[] = [];
  for (let i = 0; i < items.length; i += parallel) {
    const batch = items.slice(i, i + parallel).map((it, k) => queue(h, it, `rel-${tag}-${i + k}-0000`, [accountIds[i + k]!]));
    out.push(...(await Promise.all(batch)).flat());
  }
  return out;
}

async function statusCounts(ids: string[]) {
  return (await h.admin.query(`SELECT status, count(*)::int AS n FROM publishing.jobs WHERE id = ANY($1) GROUP BY status ORDER BY status`, [ids])).rows;
}

/**
 * Recovery as the system provides it: a job left `started` by a worker whose
 * result was never recorded is taken again once its 15-minute lease has
 * passed (simulated by ageing it), recorded ambiguous, and reconciled with
 * the platform's lookup. Returns how many jobs needed it.
 */
async function recoverStuck(ids: string[], runners: PublishingRunner[]) {
  let recovered = 0;
  for (let round = 0; round < 10; round++) {
    const stuck = (await h.admin.query(`SELECT id, status FROM publishing.jobs WHERE id = ANY($1) AND status IN ('started', 'ambiguous', 'queued')`, [ids])).rows;
    if (stuck.length === 0) break;
    for (const s of stuck) {
      // (due() touches updated_at, so a started job is only aged.)
      if (s.status === 'started') { await ageStarted(h, s.id, 20); recovered++; } else await due(h, s.id);
    }
    await Promise.all(runners.map((r) => r.drain(TASKS).catch(() => 0)));
    for (const s of stuck) await due(h, s.id).catch(() => undefined);
    await Promise.all(runners.map((r) => r.drain(TASKS).catch(() => 0)));
  }
  return recovered;
}

describe('500 queued tasks, 100 concurrent workers', () => {
  it('every acknowledged job is published exactly once; none is claimed twice or lost', async () => {
    const items = await approvedItems(h, TASKS);
    const acknowledged = await queueEach(items, accounts, 'burst');
    expect(new Set(acknowledged).size).toBe(TASKS);

    platform.latencyMs = 20;
    const runners = workers(WORKERS, 'w');
    const t0 = Date.now();
    const done = await Promise.all(runners.map((r) => r.drain(TASKS)));
    const seconds = (Date.now() - t0) / 1000;

    const jobs = (await h.admin.query(`SELECT id, status, attempts_made, idempotency_key FROM publishing.jobs WHERE id = ANY($1)`, [acknowledged])).rows;
    expect(jobs).toHaveLength(TASKS);
    expect(jobs.filter((j) => j.status !== 'completed' || j.attempts_made !== 1)).toEqual([]);
    // One attempt and one receipt per job: no job was started twice.
    const attempts = (await h.admin.query(`SELECT job_id, count(*)::int AS n FROM publishing.attempts WHERE job_id = ANY($1) GROUP BY job_id`, [acknowledged])).rows;
    expect(attempts).toHaveLength(TASKS);
    expect(attempts.every((a) => a.n === 1)).toBe(true);
    expect((await h.admin.query(`SELECT count(*)::int AS n FROM publishing.receipts WHERE job_id = ANY($1)`, [acknowledged])).rows[0].n).toBe(TASKS);
    // One platform operation per job, sent by one worker.
    const sentBy = new Map<string, Set<string | null>>();
    for (const r of platform.publishRequests) sentBy.set(r.key!, (sentBy.get(r.key!) ?? new Set()).add(r.worker));
    expect(platform.publishRequests).toHaveLength(TASKS);
    expect(jobs.every((j) => platform.postsTo(j.idempotency_key) === 1 && sentBy.get(j.idempotency_key)?.size === 1)).toBe(true);
    expect(done.reduce((a, b) => a + b, 0)).toBe(TASKS);
    // The work was shared: many workers took part.
    const workersUsed = new Set(platform.publishRequests.map((r) => r.worker)).size;
    expect(workersUsed).toBeGreaterThan(POOL / 2);
    for (const id of acknowledged.slice(0, 25)) {
      expect(await outbox(h, 'publishing.job.started', id)).toHaveLength(1);
      expect(await outbox(h, 'publishing.job.completed', id)).toHaveLength(1);
    }
    expect(lines.filter((l) => /"level":(50|60)/.test(l))).toEqual([]);

    // From the moment the workers started (the jobs were queued before them).
    const waits = (await h.admin.query(`SELECT extract(epoch FROM a.started_at - greatest(j.created_at, $2::timestamptz)) * 1000 AS ms
      FROM publishing.attempts a JOIN publishing.jobs j ON j.id = a.job_id WHERE j.id = ANY($1)`, [acknowledged, new Date(t0)])).rows.map((r) => Number(r.ms));
    // Local figures only, for the report; not a capacity claim.
    process.stdout.write(`[reliability] ${TASKS} jobs, ${WORKERS} workers, pool ${POOL}: drained in ${seconds.toFixed(1)} s ` +
      `(${(TASKS / seconds).toFixed(0)} jobs/s); workers-started-to-attempt p50 ${percentile(waits, 50).toFixed(0)} ms, p95 ${percentile(waits, 95).toFixed(0)} ms; ` +
      `${workersUsed} workers published\n`);
  });

  it('jobs acknowledged while workers are draining are all completed (no lost acknowledged job)', async () => {
    platform.latencyMs = 5;
    const runners = workers(20, 'r');
    let stop = false;
    const loops = runners.map(async (r) => { while (!stop) { if ((await r.drain(50)) === 0) await new Promise((x) => setTimeout(x, 10)); } });
    const items = await approvedItems(h, 200);
    const acknowledged = await queueEach(items, accounts, 'live', 20);
    const end = Date.now() + 60_000;
    while (Date.now() < end && (await statusCounts(acknowledged)).some((r) => r.status !== 'completed')) await new Promise((x) => setTimeout(x, 100));
    stop = true;
    await Promise.all(loops);
    expect(acknowledged).toHaveLength(200);
    expect(await statusCounts(acknowledged)).toEqual([{ status: 'completed', n: 200 }]);
    const keys = (await h.admin.query(`SELECT idempotency_key FROM publishing.jobs WHERE id = ANY($1)`, [acknowledged])).rows.map((r) => r.idempotency_key);
    expect(keys.every((k) => platform.postsTo(k) === 1)).toBe(true);
  });

  // RELIABILITY GAP: one request for many accounts queues one job per account
  // for the same content item. When two workers record those jobs' results at
  // the same time, publishing.record_receipt (migration 0019) reads the item
  // as still 'approved' in both transactions and both call
  // content.move_item(asset, 'published'); the second fails with "a content
  // item cannot move from published to published", the result of a post the
  // platform did make is rolled back, the worker's drain() rejects, and the
  // job stays 'started' until its 15-minute lease passes and reconciliation
  // finds the post (see the next test). Nothing is duplicated or lost, but
  // the receipt is late by the lease and the worker stops its round. Expected
  // fix (not made here: production code is out of scope): lock the item row
  // in record_receipt, or move it only when it is still 'approved' (UPDATE …
  // WHERE status = 'approved'). Unskip once fixed.
  it('jobs of one item for many accounts complete at once under concurrent workers (fixed by migration 0026)', async () => {
    const item = await approvedItem(h, 'One notice for many accounts.');
    const acknowledged: string[] = [];
    for (let i = 0; i < TASKS / 50; i++) acknowledged.push(...await queue(h, item, `rel-many-${i}-000`, accounts.slice(i * 50, i * 50 + 50)));
    platform.latencyMs = 20;
    await Promise.all(workers(WORKERS, 'm').map((r) => r.drain(TASKS)));
    expect(await statusCounts(acknowledged)).toEqual([{ status: 'completed', n: TASKS }]);
  });

  it('the same burst is still recovered with no duplicate and no lost job, through the lease and reconciliation', async () => {
    const item = await approvedItem(h, 'Another notice for many accounts.');
    const acknowledged: string[] = [];
    for (let i = 0; i < 200 / 50; i++) acknowledged.push(...await queue(h, item, `rel-rec-${i}-0000`, accounts.slice(i * 50, i * 50 + 50)));
    platform.latencyMs = 20;
    const runners = workers(50, 'c');
    const rejected = (await Promise.all(runners.map((r) => r.drain(TASKS).then(() => 0, () => 1)))).reduce((a: number, b: number) => a + b, 0);
    const stuckAfterBurst = (await statusCounts(acknowledged)).filter((r) => r.status !== 'completed').reduce((a, r) => a + r.n, 0);
    const recovered = await recoverStuck(acknowledged, runners);
    expect(await statusCounts(acknowledged)).toEqual([{ status: 'completed', n: 200 }]);
    const keys = (await h.admin.query(`SELECT idempotency_key FROM publishing.jobs WHERE id = ANY($1)`, [acknowledged])).rows.map((r) => r.idempotency_key);
    expect(keys.every((k) => platform.postsTo(k) === 1)).toBe(true);
    process.stdout.write(`[reliability] one item for 200 accounts, 50 workers: ${rejected} worker rounds rejected, ${stuckAfterBurst} jobs not completed ` +
      `after the burst, ${recovered} recovered through the lease; 0 duplicates\n`);
  });
});
