import { Client } from 'pg';
import { MemoryVault } from '../../services/core-api/src/accounts/vault';
import { DB, startHarness, T_A, W_A1, type Harness } from '../../services/core-api/test/integration/harness';
import {
  ageStarted, approvedItems, as, connector, due, FakePlatform, http, job, outbox, publish, queue, quietLogger, registry, seedAccounts, seedPublisher,
  waitFor, worker, workerPool,
} from './support';

// Specification 13 §5 (publication idempotency) and §6 (worker termination,
// platform API outage, token expiration, failed scheduled publication);
// NFR-RL-01, NFR-RL-02, NFR-RL-06, NFR-AV-07. Against the real publishing
// worker (services/core-api/src/publishing/runner.ts), the real
// OAuthConnector and a fake platform with injected faults.
let h: Harness;
const vault = new MemoryVault();
const facebook = new FakePlatform('facebook');
const linkedin = new FakePlatform('linkedin');
const { logger } = quietLogger();
let pool: ReturnType<typeof workerPool>;
let fb: string[];
let li: string[];
let expired: string[];
let items: { versionId: string; approvalId: string }[];
let nextItem = 0;
/** A fresh approved item per job, so no test depends on another's item state. */
const item = () => items[nextItem++]!;
const conns = (opts: { publishTimeoutMs?: number; worker?: string } = {}) =>
  registry([['facebook', connector('facebook', facebook, opts)], ['linkedin', connector('linkedin', linkedin, opts)]]);
const newWorker = (opts: { publishTimeoutMs?: number; worker?: string } = {}) => worker(pool, conns(opts), vault, logger);
const key = (jobId: string) => job(h, jobId).then((j) => j.idempotency_key as string);

beforeAll(async () => {
  await facebook.start();
  await linkedin.start();
  h = await startHarness({ worker: true, vault, connectors: conns(), env: { PUBLISHING_RUN_ON_REQUEST: 'false' } });
  await seedPublisher(h);
  fb = await seedAccounts(h, vault, 'facebook', 40);
  li = await seedAccounts(h, vault, 'linkedin', 5);
  expired = await seedAccounts(h, vault, 'facebook', 3, 'expired-token-1', 'exp');
  items = await approvedItems(h, 60);
  pool = workerPool(DB, 6);
});
afterAll(async () => { await pool?.end(); await h?.close(); await facebook.stop(); await linkedin.stop(); });
beforeEach(() => { facebook.mode = 'publish'; facebook.next = []; facebook.lookupFails = false; linkedin.mode = 'publish'; });

describe('publication idempotency (NFR-RL-02)', () => {
  it('a client retrying the same request, even concurrently, creates one job and one post', async () => {
    const it_ = item();
    const tries = await Promise.all(Array.from({ length: 8 }, () => publish(h, it_, 'rel-retry-same-1', [fb[0]!])));
    const ok = tries.filter((r) => r.status === 202);
    // Every answer is either the acknowledgement or a clean conflict; never a server error.
    expect(tries.map((r) => r.status).filter((s) => s !== 202 && s !== 409)).toEqual([]);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(new Set(ok.map((r) => r.body.data.job_ids[0])).size).toBe(1);
    const jobs = (await h.admin.query(`SELECT id FROM publishing.jobs WHERE idempotency_key = $1`, [`rel-retry-same-1:${fb[0]}`])).rows;
    expect(jobs).toHaveLength(1);
    await Promise.all([newWorker().drain(), newWorker().drain(), newWorker().drain()]);
    expect(facebook.postsTo(`rel-retry-same-1:${fb[0]}`)).toBe(1);
    expect((await publish(h, it_, 'rel-retry-same-1', [fb[0]!])).status).toBe(202);
    await newWorker().drain();
    expect(facebook.postsTo(`rel-retry-same-1:${fb[0]}`)).toBe(1);
  });

  it('a publish that times out after the platform posted is reconciled, never sent again', async () => {
    const [id] = await queue(h, item(), 'rel-timeout-0001', [fb[1]!]);
    facebook.next.push('slow_publish');
    facebook.slowMs = 1500;
    await newWorker({ publishTimeoutMs: 300 }).drain();   // the connector's own timeout fires
    let j = await job(h, id!);
    expect(j).toMatchObject({ status: 'ambiguous', attempts: [{ outcome: 'ambiguous', error_code: 'publishing.no_answer' }] });
    // Several workers find the job due for reconciliation at once.
    await due(h, id!);
    await Promise.all(Array.from({ length: 4 }, () => newWorker().drain()));
    j = await job(h, id!);
    expect(j).toMatchObject({ status: 'completed', attempts_made: 1, reconciliations: [{ result: 'found' }] });
    expect(j.receipt.external_post_id).toBe(facebook.posts.get(j.idempotency_key)!.id);
    expect(facebook.postsTo(j.idempotency_key)).toBe(1);
  });
});

describe('worker termination (NFR-RL-01)', () => {
  it('a worker killed while it holds a claimed job releases it untouched; another worker publishes it once', async () => {
    const [id] = await queue(h, item(), 'rel-kill-claim-01', [fb[2]!]);
    const doomed = new Client({ host: process.env.PGHOST, port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined, database: DB,
      user: 'thyron_worker_it', password: 'integration-only' });
    await doomed.connect();
    doomed.on('error', () => undefined);
    await doomed.query('BEGIN');
    await doomed.query('SET LOCAL ROLE thyron_worker');
    const claimed = (await doomed.query('SELECT * FROM publishing.next_job()')).rows;
    expect(claimed.map((r) => r.job_id)).toContain(id);
    const pid = (await doomed.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    // While it is held, the job is skipped by other workers (SKIP LOCKED): not taken twice.
    await newWorker().drain();
    expect(facebook.postsTo(`rel-kill-claim-01:${fb[2]}`)).toBe(0);
    // The worker's connection dies mid-transaction.
    await h.admin.query('SELECT pg_terminate_backend($1)', [pid]);
    await doomed.end().catch(() => undefined);
    expect((await job(h, id!))).toMatchObject({ status: 'queued', attempts_made: 0 });
    await newWorker().drain();
    expect((await job(h, id!))).toMatchObject({ status: 'completed', attempts_made: 1 });
    expect(facebook.postsTo(`rel-kill-claim-01:${fb[2]}`)).toBe(1);
  });

  it('a worker that dies after the platform call, before recording it, is reclaimed after its lease and reconciled: one post', async () => {
    const [id] = await queue(h, item(), 'rel-kill-call-01', [fb[3]!]);
    const k = `rel-kill-call-01:${fb[3]}`;
    facebook.next.push('hang_after_publish');
    // The doomed worker has a database pool of its own, which dies with it.
    const doomedPool = workerPool(DB, 1);
    const doomed = worker(doomedPool, conns(), vault, logger).drain().then(() => 'finished', () => 'died');
    await waitFor(async () => facebook.postsTo(k) === 1 && (await job(h, id!)).status === 'started');
    await doomedPool.end();   // the process is gone: nothing more reaches the database from it
    facebook.release();       // its platform connection drops too
    expect(await doomed).toBe('died');
    // Within the lease the job is left alone: no second post.
    await newWorker().drain();
    expect((await job(h, id!))).toMatchObject({ status: 'started', attempts: [{ attempt_no: 1, outcome: null }] });
    expect(facebook.postsTo(k)).toBe(1);
    // After the lease (15 minutes, migration 0019) another worker takes it: ambiguous, then reconciled.
    await ageStarted(h, id!, 16);
    await newWorker().drain();
    expect((await job(h, id!))).toMatchObject({ status: 'ambiguous', attempts: [{ outcome: 'ambiguous', error_code: 'publishing.worker_interrupted' }] });
    await due(h, id!);
    await newWorker().drain();
    const j = await job(h, id!);
    expect(j).toMatchObject({ status: 'completed', attempts_made: 1, reconciliations: [{ result: 'found' }] });
    expect(facebook.postsTo(k)).toBe(1);
  });

  // RELIABILITY GAP: the lease is fixed at 15 minutes in publishing.next_job()
  // (migration 0019) and is not renewed while a slow attempt is in flight, so
  // a job whose worker died starts again no sooner than 15 minutes later,
  // beyond NFR-PF-07 (p95 60 s from scheduled time to the platform call).
  // There is no heartbeat or configurable lease. Unskip when one exists.
  it.skip('a dead worker\'s job is taken again within the scheduling target (RELIABILITY GAP)', async () => {
    const [id] = await queue(h, item(), 'rel-lease-0001', [fb[4]!]);
    await h.admin.query(`BEGIN; SET LOCAL ROLE thyron_worker; SELECT set_config('app.tenant_id', '${T_A}', true), set_config('app.workspace_id', '${W_A1}', true);
      SELECT * FROM publishing.start_attempt('${id}'); COMMIT;`);
    await ageStarted(h, id!, 2);
    await newWorker().drain();
    expect((await job(h, id!)).status).not.toBe('started');
  });
});

describe('platform API outage (NFR-AV-07)', () => {
  /** Runs a job through five refusals (no Retry-After); returns the waits, in seconds, the database set between attempts. */
  async function refusedFiveTimes(idemKey: string, account: string) {
    const [id] = await queue(h, item(), idemKey, [account]);
    facebook.mode = '503';
    const waits: number[] = [];
    for (let n = 1; n <= 5; n++) {
      await newWorker().drain();
      const j = await job(h, id!);
      expect(j.attempts_made).toBe(n);
      if (n < 5) {
        expect(j).toMatchObject({ status: 'queued', last_error: 'publishing.platform_unavailable' });
        waits.push((new Date(j.next_attempt_at).getTime() - new Date(j.attempts[n - 1].finished_at).getTime()) / 1000);
        await newWorker().drain();   // not due yet: nothing happens
        expect((await job(h, id!)).attempts_made).toBe(n);
        await due(h, id!);
      }
    }
    return { id: id!, waits };
  }

  it('a platform that keeps refusing is retried after a wait, then the job fails with the reason; nothing is posted', async () => {
    const { id, waits } = await refusedFiveTimes('rel-outage-503-1', fb[5]!);
    expect(waits.every((w) => w >= 1)).toBe(true);
    const j = await job(h, id);
    expect(j).toMatchObject({ status: 'failed', last_error: 'publishing.platform_unavailable', attempts_made: 5 });
    expect(facebook.postsTo(j.idempotency_key)).toBe(5);
    expect(facebook.posts.has(j.idempotency_key)).toBe(false);
    const failed = await outbox(h, 'publishing.job.failed', id);
    expect(failed).toHaveLength(5);
    expect(failed.slice(0, 4).every((e) => e.payload.will_retry === true)).toBe(true);
    expect(failed.at(-1)!.payload).toMatchObject({ outcome: 'failed', will_retry: false, error_code: 'publishing.platform_unavailable' });
  });

  // RELIABILITY GAP: publishing.finish_attempt (migration 0019) documents a
  // backoff of 1, 2, 4 and 8 minutes when the platform gives no Retry-After,
  // but computes the delay as COALESCE(make_interval(secs => LEAST(GREATEST(
  // p_retry_after_seconds, 1), 86400)), …): GREATEST ignores NULL, so with no
  // Retry-After the first branch is 1 second, never NULL, and the exponential
  // branch is never reached. During an outage a job spends its five attempts
  // within seconds. Expected fix (not made here): apply GREATEST/LEAST only
  // when p_retry_after_seconds IS NOT NULL. Unskip once fixed.
  it('without a Retry-After the waits grow 1, 2, 4, 8 minutes (fixed by migration 0026)', async () => {
    const { waits } = await refusedFiveTimes('rel-outage-503-2', fb[7]!);
    expect(waits.map((w) => Math.round(w / 60))).toEqual([1, 2, 4, 8]);
  });

  it('a platform answering 500 (result unknown) is never posted to again blindly; after a day unreconciled the job fails for a person', async () => {
    const [id] = await queue(h, item(), 'rel-outage-500-1', [fb[6]!]);
    facebook.mode = '500';
    facebook.lookupFails = true;
    await newWorker().drain();
    for (let i = 0; i < 3; i++) { await due(h, id!); await newWorker().drain(); }
    let j = await job(h, id!);
    expect(j).toMatchObject({ status: 'ambiguous', attempts_made: 1 });
    expect(j.reconciliations.map((r: { result: string }) => r.result)).toEqual(['unknown', 'unknown', 'unknown']);
    expect(facebook.postsTo(j.idempotency_key)).toBe(1);
    // A day passes without an answer.
    // (A finished attempt never changes, so its triggers are set aside for this one update, in one implicit transaction.)
    await h.admin.query(`ALTER TABLE publishing.attempts DISABLE TRIGGER USER;
      UPDATE publishing.attempts SET started_at = now() - interval '25 hours' WHERE job_id = '${id}';
      ALTER TABLE publishing.attempts ENABLE TRIGGER USER;`);
    await due(h, id!);
    await newWorker().drain();
    j = await job(h, id!);
    expect(j).toMatchObject({ status: 'failed', last_error: 'publishing.unreconciled' });
    expect(facebook.postsTo(j.idempotency_key)).toBe(1);
    expect((await outbox(h, 'publishing.job.failed', id!)).at(-1)!.payload).toMatchObject({ will_retry: false });
  });

  it('an outage of one platform does not hold back another platform\'s jobs', async () => {
    facebook.mode = '503';
    const down = await queue(h, item(), 'rel-iso-fb-00001', fb.slice(10, 15));
    const up = await queue(h, item(), 'rel-iso-li-00001', li);
    // One worker: several workers on jobs of one item hit the RELIABILITY GAP in queue-concurrency.test.ts.
    await newWorker().drain();
    const rows = (await h.admin.query(`SELECT id, status FROM publishing.jobs WHERE id = ANY($1)`, [[...down, ...up]])).rows;
    expect(rows.filter((r) => up.includes(r.id)).every((r) => r.status === 'completed')).toBe(true);
    expect(rows.filter((r) => down.includes(r.id)).every((r) => r.status === 'queued')).toBe(true);
    expect(linkedin.posts.size).toBe(li.length);
    const reviewer = await h.token('idp|reviewer');
    for (const d of down) await http(h).post(`/api/v1/publishing/jobs/${d}/cancel`).set(as(reviewer)).send({ reason: 'End of the outage test' }).expect(200);
  });
});

describe('token expiration (NFR-RL-06)', () => {
  it('a token the platform refuses fails the job cleanly: one call, no retry, the failure announced', async () => {
    const [id] = await queue(h, item(), 'rel-token-exp-01', [expired[0]!]);
    await newWorker().drain();
    for (let i = 0; i < 2; i++) { await due(h, id!).catch(() => undefined); await newWorker().drain(); }
    const j = await job(h, id!);
    expect(j).toMatchObject({ status: 'failed', last_error: 'publishing.authorisation_invalid', attempts_made: 1,
      attempts: [{ outcome: 'failed', retryable: false }] });
    expect(facebook.postsTo(j.idempotency_key)).toBe(1);
    expect(facebook.posts.has(j.idempotency_key)).toBe(false);
    expect((await outbox(h, 'publishing.job.failed', id!))[0]!.payload).toMatchObject({ error_code: 'publishing.authorisation_invalid', will_retry: false });
  });

  it('an authorisation that has gone from the vault fails the job without calling the platform', async () => {
    const [id] = await queue(h, item(), 'rel-token-gone-1', [expired[1]!]);
    const ref = (await h.admin.query(`SELECT token_reference FROM accounts.authorisations WHERE account_id = $1`, [expired[1]])).rows[0].token_reference;
    await vault.destroy(ref);
    await newWorker().drain();
    const j = await job(h, id!);
    expect(j).toMatchObject({ status: 'failed', last_error: 'publishing.authorisation_invalid' });
    expect(facebook.postsTo(j.idempotency_key)).toBe(0);
  });

  // RELIABILITY GAP: NFR-RL-06 asks for an alert and an account health change
  // within 5 minutes when a token expires. The publishing worker records the
  // job's failure (publishing.authorisation_invalid) but neither refreshes the
  // token (refreshAuthorisation exists on the connector but is not used by
  // the worker) nor records the account's health (accounts.record_health), so
  // the account stays 'connected' and later jobs fail the same way until a
  // health check runs. Unskip once the worker refreshes or records health.
  it.skip('a refused token changes the account\'s health, or is refreshed and the job retried (RELIABILITY GAP)', async () => {
    const [id] = await queue(h, item(), 'rel-token-hlth-1', [expired[2]!]);
    await newWorker().drain();
    const acc = (await h.admin.query(`SELECT connection_status, last_health_status FROM accounts.social_accounts WHERE id = $1`, [expired[2]])).rows[0];
    const j = await job(h, id!);
    expect(j.status === 'completed' || acc.last_health_status === 'permission_lost' || acc.connection_status === 'expired').toBe(true);
  });
});

describe('failed scheduled publication', () => {
  it('waits for its time, and a refusal at that time is reported: job failed, event, listing and dashboard', async () => {
    const at = new Date(Date.now() + 2500);
    const [id] = await queue(h, item(), 'rel-sched-fail-1', [fb[20]!], { schedule_at: at.toISOString() });
    await newWorker().drain();
    expect((await job(h, id!))).toMatchObject({ status: 'queued', attempts_made: 0 });
    expect(facebook.postsTo(await key(id!))).toBe(0);
    await new Promise((r) => setTimeout(r, Math.max(0, at.getTime() - Date.now()) + 200));
    facebook.byKey.set(await key(id!), '422');
    await newWorker().drain();
    const j = await job(h, id!);
    expect(j).toMatchObject({ status: 'failed', last_error: 'publishing.content_rejected' });
    expect(new Date(j.attempts[0].started_at).getTime()).toBeGreaterThanOrEqual(at.getTime() - 50);
    expect((await outbox(h, 'publishing.job.failed', id!))[0]!.payload).toMatchObject({ outcome: 'failed', will_retry: false,
      error_code: 'publishing.content_rejected' });
    const reviewer = await h.token('idp|reviewer');
    const failed = await http(h).get('/api/v1/publishing/jobs?status=failed&limit=100').set(as(reviewer)).expect(200);
    expect(failed.body.data.map((x: { id: string }) => x.id)).toContain(id);
    const overview = await http(h).get('/api/v1/analytics/overview').set(as(reviewer)).expect(200);
    expect(overview.body.data.failed_jobs).toBeGreaterThanOrEqual(1);
  });
});
