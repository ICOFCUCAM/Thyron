import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { ConnectorRegistry, OAuthConnector } from '../../src/accounts/connectors';
import { MemoryVault } from '../../src/accounts/vault';
import { PublishingRunner } from '../../src/publishing/runner';
import { startHarness, W_A1, W_B1, type Harness } from './harness';

// Milestone M8: the publishing engine through the API, against a fake
// platform (F-010, F-011, S-004, no duplicate publication; specification 04
// §8, 07 §3.6; ADR-0031).
let h: Harness;
let platformServer: Server;
const vault = new MemoryVault();
const ORG = 'a0000000-0000-0000-0000-0000000000a1';
const ACCOUNT = 'a0000000-0000-0000-0000-00000000ac01';
const PUBLISHER = '11111111-0000-0000-0000-0000000008b1';
const http = () => request(h.app.getHttpServer());
const as = (t: string, ws = W_A1) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': ws });
const author = () => h.token('idp|author');
const reviewer = () => h.token('idp|reviewer');
const publisher = () => h.token('idp|publisher');
const runner = () => h.app.get(PublishingRunner);

/** The fake platform: what it has published, and how it answers next. */
const platform = {
  posts: new Map<string, { id: string; text: string }>(),   // idempotency key -> post
  requests: [] as { method: string; url: string; auth: string; key: string | null; body: string }[],
  next: [] as ('publish' | 'timeout_after_publish' | '503' | '422')[],
  lookupFails: false,
  n: 0,
};
async function readBody(req: IncomingMessage) {
  let s = '';
  for await (const c of req) s += c;
  return s;
}

beforeAll(async () => {
  platformServer = createServer(async (req, res) => {
    const body = await readBody(req);
    const key = (req.headers['idempotency-key'] as string | undefined) ?? null;
    platform.requests.push({ method: req.method!, url: req.url!, auth: String(req.headers.authorization ?? ''), key, body });
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer platform-token-1') { res.statusCode = 401; res.end('{}'); return; }
    if (req.method === 'POST' && req.url === '/posts') {
      const mode = platform.next.shift() ?? 'publish';
      if (mode === '503') { res.statusCode = 503; res.setHeader('retry-after', '1'); res.end('{}'); return; }
      if (mode === '422') { res.statusCode = 422; res.end('{"error":"too long"}'); return; }
      const post = { id: `post-${++platform.n}`, text: JSON.parse(body).text };
      platform.posts.set(key!, post);
      if (mode === 'timeout_after_publish') { res.statusCode = 504; res.end('{}'); return; }
      res.statusCode = 201; res.end(JSON.stringify({ id: post.id, url: `https://social.test/p/${post.id}` }));
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/posts?key=')) {
      if (platform.lookupFails) { res.statusCode = 500; res.end('{}'); return; }
      const p = platform.posts.get(decodeURIComponent(req.url.slice('/posts?key='.length)));
      if (!p) { res.statusCode = 404; res.end('{}'); return; }
      res.end(JSON.stringify({ id: p.id }));
      return;
    }
    if (req.method === 'DELETE' && req.url?.startsWith('/posts/')) {
      const id = decodeURIComponent(req.url.slice('/posts/'.length));
      for (const [k, p] of platform.posts) if (p.id === id) platform.posts.delete(k);
      res.statusCode = 204; res.end();
      return;
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise<void>((r) => platformServer.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(platformServer.address() as AddressInfo).port}`;
  const connector = new OAuthConnector('facebook', {
    authorizeUrl: 'https://www.facebook.test/dialog/oauth', tokenUrl: `${base}/token`, profileIdField: 'id', clientId: 'c', clientSecret: 's',
    defaultScopes: ['pages_manage_posts'], clientIdParam: 'client_id',
    publishing: { publishUrl: `${base}/posts`, textField: 'text', idField: 'id', urlField: 'url', lookupUrl: `${base}/posts?key={key}`,
      deleteUrl: `${base}/posts/{id}`, maxTextLength: 500 },
  });
  h = await startHarness({ worker: true, vault, connectors: new ConnectorRegistry(new Map([['facebook', connector]])),
    env: { PUBLISHING_RUN_ON_REQUEST: 'false' } });
  const ref = await vault.put('accounts/a0000000-0000-0000-0000-00000000ac01/it', { access_token: 'platform-token-1' });
  await h.admin.query(`
    INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES ('${PUBLISHER}', 'idp|publisher', 'publisher@a.test', 'Publisher A');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES ('a0000000-0000-0000-0000-000000000000', '${PUBLISHER}', '${W_A1}', 'publishing_operator');
    INSERT INTO accounts.authorisations (tenant_id, workspace_id, account_id, token_reference, scopes)
      VALUES ('a0000000-0000-0000-0000-000000000000', '${W_A1}', '${ACCOUNT}', '${ref}', '{pages_manage_posts}');`);
});
afterAll(async () => { await h?.close(); await new Promise((r) => platformServer?.close(r)); });

/** An item written by the author and approved by the reviewer. */
async function approvedItem(body = 'The north bridge is closed on Saturday.') {
  const c = await http().post('/api/v1/content').set(as(await author())).send({ workspace_id: W_A1, content_type: 'public_announcement',
    responsible_organisation_id: ORG, language: 'en', title: 'Bridge closed', body }).expect(201);
  const id = c.body.data.id as string;
  const versionId = c.body.data.version_id as string;
  await http().post(`/api/v1/content/${id}/review-requests`).set(as(await author())).send({ version_id: versionId }).expect(201);
  const v = (await http().get(`/api/v1/content/${id}`).set(as(await author())).expect(200)).body.data.current_version;
  const a = await http().post(`/api/v1/content/${id}/approvals`).set(as(await reviewer()))
    .send({ version_id: versionId, version_sha256: v.content_sha256, decision: 'approved' }).expect(201);
  return { id, versionId, approvalId: a.body.data.id as string };
}
async function publish(item: { versionId: string; approvalId: string }, key: string, extra: Record<string, unknown> = {}, token?: string) {
  return http().post('/api/v1/publishing/jobs').set(as(token ?? await publisher())).set('Idempotency-Key', key)
    .send({ content_version_id: item.versionId, account_ids: [ACCOUNT], approval_reference: item.approvalId, ...extra });
}
async function queue(item: { versionId: string; approvalId: string }, key: string, extra: Record<string, unknown> = {}) {
  const r = await publish(item, key, extra);
  expect([r.status, r.body.code]).toEqual([202, undefined]);
  return r.body.data.job_ids[0] as string;
}
async function job(id: string) {
  return (await http().get(`/api/v1/publishing/jobs/${id}`).set(as(await publisher())).expect(200)).body.data;
}
/** Lets a job's backoff or reconciliation time pass. */
async function due(jobId: string) {
  await h.admin.query(`BEGIN; SELECT set_config('thyron.publishing_job', '${jobId}', true);
    UPDATE publishing.jobs SET next_attempt_at = now() - interval '1 second' WHERE id = '${jobId}'; COMMIT;`);
}
async function events(type: string, aggregate: string) {
  return (await h.admin.query('SELECT payload, actor_type, actor_id FROM events.outbox WHERE event_type = $1 AND aggregate_id = $2 ORDER BY occurred_at',
    [type, aggregate])).rows;
}
const postsTo = (key: string) => platform.requests.filter((r) => r.method === 'POST' && r.key === key).length;

describe('queueing (F-010)', () => {
  it('needs a publishing operator, an Idempotency-Key and a well-formed request', async () => {
    const item = await approvedItem();
    expect((await publish(item, 'req-role-0001', {}, await reviewer())).status).toBe(403);
    const noKey = await http().post('/api/v1/publishing/jobs').set(as(await publisher()))
      .send({ content_version_id: item.versionId, account_ids: [ACCOUNT], approval_reference: item.approvalId });
    expect([noKey.status, noKey.body.errors[0].field]).toEqual([400, 'Idempotency-Key']);
    expect((await publish(item, 'req-dup-0001', { account_ids: [ACCOUNT, ACCOUNT] })).status).toBe(400);
  });
  it('refuses a version that is not the approved one, for the whole request', async () => {
    const item = await approvedItem();
    const other = await approvedItem('Another notice.');
    const r = await publish({ versionId: item.versionId, approvalId: other.approvalId }, 'req-mismatch-01');
    expect([r.status, r.body.code]).toEqual([403, 'publishing.approval_mismatch']);
    expect((await h.admin.query(`SELECT count(*)::int AS n FROM publishing.jobs WHERE idempotency_key LIKE 'req-mismatch-01:%'`)).rows[0].n).toBe(0);
  });
  it('refuses a platform without a publishing connector', async () => {
    const item = await approvedItem();
    const b = (await h.admin.query(`SELECT s.id FROM accounts.social_accounts s JOIN global.platforms p ON p.id = s.platform_id WHERE p.code <> 'facebook' LIMIT 1`)).rows[0];
    if (!b) {
      await h.admin.query(`INSERT INTO accounts.social_accounts (tenant_id, workspace_id, platform_id, external_account_id, account_name, account_type, public_identity,
        ownership_status, connection_status) SELECT 'a0000000-0000-0000-0000-000000000000', '${W_A1}', id, 'ext-x', 'Second page', 'official_page', 'Second page (official)',
        'verified', 'connected' FROM global.platforms WHERE code <> 'facebook' ORDER BY code LIMIT 1`);
    }
    const other = (await h.admin.query(`SELECT s.id FROM accounts.social_accounts s JOIN global.platforms p ON p.id = s.platform_id
      WHERE p.code <> 'facebook' AND s.tenant_id = 'a0000000-0000-0000-0000-000000000000' LIMIT 1`)).rows[0].id;
    const r = await publish(item, 'req-noconn-001', { account_ids: [ACCOUNT, other] });
    expect([r.status, r.body.code]).toEqual([409, 'publishing.connector_not_configured']);
  });
  it('queues one job per account; a retried request creates nothing new', async () => {
    const item = await approvedItem();
    const r = await publish(item, 'req-retry-0001');
    expect(r.status).toBe(202);
    expect(r.body.data).toMatchObject({ status: 'queued', account_count: 1 });
    const again = await publish(item, 'req-retry-0001');
    expect([again.status, again.body.data.job_ids]).toEqual([202, r.body.data.job_ids]);
    const other = await approvedItem('Different text.');
    expect((await publish(other, 'req-retry-0001')).body.code).toBe('request.idempotency_conflict');
    const j = await job(r.body.data.job_ids[0]);
    expect(j).toMatchObject({ status: 'queued', idempotency_key: `req-retry-0001:${ACCOUNT}`, created_by: PUBLISHER, attempts_made: 0, attempts: [], receipt: null });
    expect(await events('publishing.job.created', j.id)).toHaveLength(1);
    expect((await h.admin.query(`SELECT 1 FROM compliance.audit_events WHERE action = 'publishing.job.created' AND object_id = $1`, [j.id])).rowCount).toBe(1);
    await http().post(`/api/v1/publishing/jobs/${j.id}/cancel`).set(as(await reviewer())).send({ reason: 'Not this week' }).expect(200);
  });
});

describe('the worker (F-011, no duplicate publication)', () => {
  it('publishes once and records the platform\'s receipt; the item is published', async () => {
    const item = await approvedItem();
    const jobId = await queue(item, 'req-ok-000001');
    await runner().drain();
    const j = await job(jobId);
    expect(j).toMatchObject({ status: 'completed', attempts_made: 1, attempts: [{ attempt_no: 1, outcome: 'succeeded' }] });
    expect(j.receipt).toMatchObject({ external_post_id: expect.stringMatching(/^post-/), external_url: expect.stringMatching(/^https:\/\/social\.test\//), takedown_status: 'none' });
    expect(postsTo(j.idempotency_key)).toBe(1);
    const sent = platform.requests.find((x) => x.key === j.idempotency_key)!;
    expect(JSON.parse(sent.body).text).toBe('Bridge closed\n\nThe north bridge is closed on Saturday.');
    expect((await http().get(`/api/v1/content/${item.id}`).set(as(await author())).expect(200)).body.data.status).toBe('published');
    expect(await events('publishing.job.started', jobId)).toHaveLength(1);
    const done = await events('publishing.job.completed', jobId);
    expect(done[0]).toMatchObject({ actor_type: 'service', actor_id: 'publishing-worker', payload: { external_post_id: j.receipt.external_post_id } });
    const receipts = await http().get(`/api/v1/publishing/jobs/${jobId}/receipts`).set(as(await h.token('idp|auditor-a'))).expect(200);
    expect(receipts.body.data).toHaveLength(1);
    expect(h.logs.join('')).not.toContain('platform-token-1');
    expect((await runner().drain())).toBe(0);
    expect(postsTo(j.idempotency_key)).toBe(1);
  });
  it('a refusal the platform says may pass later is retried after a backoff', async () => {
    const item = await approvedItem();
    const jobId = await queue(item, 'req-503-000001');
    platform.next.push('503');
    await runner().drain();
    let j = await job(jobId);
    expect(j).toMatchObject({ status: 'queued', attempts_made: 1, last_error: 'publishing.platform_unavailable' });
    expect(new Date(j.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
    expect((await events('publishing.job.failed', jobId))[0].payload).toMatchObject({ outcome: 'failed', will_retry: true });
    await runner().drain();
    expect((await job(jobId)).attempts_made).toBe(1);
    await due(jobId);
    await runner().drain();
    j = await job(jobId);
    expect(j).toMatchObject({ status: 'completed', attempts_made: 2 });
    expect(postsTo(j.idempotency_key)).toBe(2);
  });
  it('a final refusal fails the job with the reason', async () => {
    const item = await approvedItem();
    const jobId = await queue(item, 'req-422-000001');
    platform.next.push('422');
    await runner().drain();
    expect(await job(jobId)).toMatchObject({ status: 'failed', last_error: 'publishing.content_rejected', attempts: [{ outcome: 'failed', retryable: false }] });
  });
  it('a post too long for the platform is never sent', async () => {
    const item = await approvedItem('x'.repeat(600));
    const jobId = await queue(item, 'req-long-00001');
    await runner().drain();
    const j = await job(jobId);
    expect(j).toMatchObject({ status: 'failed', last_error: 'publishing.content_too_long' });
    expect(postsTo(j.idempotency_key)).toBe(0);
  });
  it('an ambiguous answer is reconciled, never retried blindly: the post found is the receipt', async () => {
    const item = await approvedItem();
    const jobId = await queue(item, 'req-amb-000001');
    platform.next.push('timeout_after_publish');
    platform.lookupFails = true;
    await runner().drain();
    let j = await job(jobId);
    expect(j).toMatchObject({ status: 'ambiguous', attempts: [{ outcome: 'ambiguous', error_code: 'publishing.platform_error' }] });
    await due(jobId);
    await runner().drain();
    j = await job(jobId);
    expect(j).toMatchObject({ status: 'ambiguous', reconciliations: [{ result: 'unknown' }] });
    platform.lookupFails = false;
    await due(jobId);
    await runner().drain();
    j = await job(jobId);
    expect(j).toMatchObject({ status: 'completed', attempts_made: 1, reconciliations: [{ result: 'unknown' }, { result: 'found' }] });
    expect(j.receipt.external_post_id).toBe(platform.posts.get(j.idempotency_key)!.id);
    expect(postsTo(j.idempotency_key)).toBe(1);
  });
  it('an ambiguous attempt that made no post is retried only after the lookup says so', async () => {
    const item = await approvedItem();
    const jobId = await queue(item, 'req-amb-000002');
    platform.next.push('timeout_after_publish');
    await runner().drain();
    const key = (await job(jobId)).idempotency_key;
    platform.posts.delete(key);   // the platform dropped the post
    await due(jobId);
    await runner().drain();
    const j = await job(jobId);
    expect(j).toMatchObject({ status: 'completed', attempts_made: 2, reconciliations: [{ result: 'not_found' }] });
    expect(postsTo(key)).toBe(2);
  });
  it('an attempt cut short by a stopped worker is treated as ambiguous, then reconciled', async () => {
    const item = await approvedItem();
    const jobId = await queue(item, 'req-crash-00001');
    // A worker started the attempt and stopped before it recorded the result.
    await h.admin.query(`BEGIN; SET LOCAL ROLE thyron_worker;
      SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true), set_config('app.workspace_id', '${W_A1}', true);
      SELECT * FROM publishing.start_attempt('${jobId}'); COMMIT;`);
    await h.admin.query(`ALTER TABLE publishing.jobs DISABLE TRIGGER USER;
      UPDATE publishing.jobs SET updated_at = now() - interval '20 minutes', started_at = now() - interval '20 minutes' WHERE id = '${jobId}';
      ALTER TABLE publishing.jobs ENABLE TRIGGER USER;`);
    await runner().drain();
    expect((await job(jobId)).status).toBe('ambiguous');
    await due(jobId);
    await runner().drain();
    const j = await job(jobId);
    expect(j).toMatchObject({ status: 'completed', attempts_made: 2, reconciliations: [{ result: 'not_found' }],
      attempts: [{ outcome: 'ambiguous', error_code: 'publishing.worker_interrupted' }, { outcome: 'succeeded' }] });
    expect(postsTo(j.idempotency_key)).toBe(1);
  });
  it('a kill switch holds queued jobs; they publish once it is off', async () => {
    const item = await approvedItem();
    const jobId = await queue(item, 'req-held-00001');
    await h.admin.query(`UPDATE accounts.social_accounts SET publishing_suspended = true WHERE id = '${ACCOUNT}'`);
    await runner().drain();
    expect((await job(jobId)).status).toBe('queued');
    await h.admin.query(`UPDATE accounts.social_accounts SET publishing_suspended = false WHERE id = '${ACCOUNT}'`);
    await runner().drain();
    expect((await job(jobId)).status).toBe('completed');
  });
});

describe('cancelling and withdrawing', () => {
  it('only a queued job is cancelled, with a reason', async () => {
    const item = await approvedItem();
    const jobId = await queue(item, 'req-cancel-001', { schedule_at: new Date(Date.now() + 86400_000).toISOString() });
    expect((await http().post(`/api/v1/publishing/jobs/${jobId}/cancel`).set(as(await author())).send({ reason: 'No longer needed' })).status).toBe(403);
    await http().post(`/api/v1/publishing/jobs/${jobId}/cancel`).set(as(await publisher())).send({}).expect(400);
    const r = await http().post(`/api/v1/publishing/jobs/${jobId}/cancel`).set(as(await publisher())).send({ reason: 'No longer needed' }).expect(200);
    expect(r.body.data).toMatchObject({ status: 'cancelled', cancelled_by: PUBLISHER });
    const again = await http().post(`/api/v1/publishing/jobs/${jobId}/cancel`).set(as(await publisher())).send({ reason: 'No longer needed' });
    expect([again.status, again.body.code]).toEqual([409, 'publishing.not_cancellable']);
    await runner().drain();
    expect(postsTo(`req-cancel-001:${ACCOUNT}`)).toBe(0);
  });
  it('withdrawing a published item takes its post down', async () => {
    const item = await approvedItem();
    const jobId = await queue(item, 'req-takedown-1');
    await runner().drain();
    const postId = (await job(jobId)).receipt.external_post_id;
    await http().post(`/api/v1/content/${item.id}/withdrawal`).set(as(await reviewer()))
      .send({ reason: 'The closure was cancelled', public_notice: 'Withdrawn: the bridge stays open.' }).expect(201);
    expect((await job(jobId)).receipt.takedown_status).toBe('pending');
    await runner().drain();
    expect((await job(jobId)).receipt).toMatchObject({ takedown_status: 'removed', withdrawn_at: expect.any(String) });
    expect(platform.requests.some((x) => x.method === 'DELETE' && x.url === `/posts/${postId}`)).toBe(true);
    expect(await events('publishing.post.removed', jobId)).toHaveLength(1);
  });
});

describe('campaigns and isolation', () => {
  it('a campaign\'s attribution is published with the post', async () => {
    const c = await http().post('/api/v1/publishing/campaigns').set(as(await publisher()))
      .send({ workspace_id: W_A1, name: 'Road works', attribution_statement: 'Published by the Ministry of Information' }).expect(201);
    expect(c.body.data).toMatchObject({ name: 'Road works', created_by: PUBLISHER, paid_advertising: false });
    expect((await http().post('/api/v1/publishing/campaigns').set(as(await publisher()))
      .send({ workspace_id: W_A1, name: 'Paid', attribution_statement: 'By us', paid_advertising: true })).status).toBe(400);
    const item = await approvedItem();
    const jobId = await queue(item, 'req-campaign-1', { campaign_id: c.body.data.id });
    await runner().drain();
    const key = (await job(jobId)).idempotency_key;
    expect(JSON.parse(platform.requests.find((x) => x.key === key)!.body).text).toMatch(/\n\nPublished by the Ministry of Information$/);
    expect((await http().get('/api/v1/publishing/campaigns').set(as(await publisher())).expect(200)).body.data.length).toBeGreaterThanOrEqual(1);
  });
  it('another tenant sees no job', async () => {
    const t = await h.token('idp|b-user');
    const list = await http().get('/api/v1/publishing/jobs').set(as(t, W_B1));
    expect(list.status === 403 || (list.status === 200 && list.body.data.length === 0)).toBe(true);
    const any = (await h.admin.query('SELECT id FROM publishing.jobs LIMIT 1')).rows[0].id;
    expect([403, 404]).toContain((await http().get(`/api/v1/publishing/jobs/${any}`).set(as(t, W_B1))).status);
  });
});
