import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { createLogger, type Logger } from '@thyron/observability';
import { Pool } from 'pg';
import request from 'supertest';
import { ConnectorRegistry, OAuthConnector } from '../../services/core-api/src/accounts/connectors';
import type { MemoryVault } from '../../services/core-api/src/accounts/vault';
import { PublishingRunner } from '../../services/core-api/src/publishing/runner';
import { T_A, W_A1, type Harness } from '../../services/core-api/test/integration/harness';

/**
 * Shared pieces of the reliability tests: a fake social platform (the same
 * contract as the one in services/core-api/test/integration/publishing.test.ts,
 * with faults that can be injected), bulk fixtures, and independent
 * publishing workers, each a real PublishingRunner with its own connector,
 * sharing a thyron_worker pool as several worker processes would share a
 * database.
 */
export const ORG = 'a0000000-0000-0000-0000-0000000000a1';
export const PUBLISHER = '11111111-0000-0000-0000-0000000008b1';
/** The harness's worker login (services/core-api/test/integration/harness.ts); test-only credentials. */
const WORKER_LOGIN = { user: 'thyron_worker_it', password: 'integration-only' };
export const VALID_TOKEN = 'platform-token-1';

export type Mode =
  | 'publish'              // 201 with the post id
  | 'timeout_after_publish' // the post is made, the answer is 504
  | 'hang_after_publish'   // the post is made, the answer never comes (the socket is held until released)
  | 'slow_publish'         // the post is made, the answer comes after `slowMs`
  | '503' | '500' | '422';

interface PlatformRequest { method: string; path: string; worker: string | null; auth: string; key: string | null; body: string }

/** A fake platform. `next` is consumed first; then `mode` applies to every request. */
export class FakePlatform {
  readonly posts = new Map<string, { id: string; text: string }>();
  readonly requests: PlatformRequest[] = [];
  next: Mode[] = [];
  mode: Mode = 'publish';
  /** Answers for one idempotency key, before `next` and `mode`. */
  readonly byKey = new Map<string, Mode>();
  lookupFails = false;
  latencyMs = 0;
  slowMs = 0;
  validTokens = new Set([VALID_TOKEN]);
  private held: ServerResponse[] = [];
  private n = 0;
  private server: Server | null = null;
  base = '';

  constructor(private readonly name: string) {}

  async start() {
    this.server = createServer((req, res) => { void this.handle(req, res); });
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', r));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop() {
    this.release();
    this.server?.closeAllConnections();
    await new Promise((r) => this.server?.close(r));
  }

  /** Ends every held answer by closing its connection: the caller sees no answer. */
  release() {
    for (const res of this.held.splice(0)) res.destroy();
  }

  postsTo(key: string) { return this.requests.filter((r) => r.method === 'POST' && r.path === '/posts' && r.key === key).length; }
  get publishRequests() { return this.requests.filter((r) => r.method === 'POST' && r.path === '/posts'); }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    let body = '';
    for await (const c of req) body += c;
    const url = new URL(req.url ?? '/', 'http://fake');
    const key = (req.headers['idempotency-key'] as string | undefined) ?? null;
    this.requests.push({ method: req.method!, path: url.pathname, worker: url.searchParams.get('w'), auth: String(req.headers.authorization ?? ''), key, body });
    if (this.latencyMs > 0) await new Promise((r) => setTimeout(r, Math.random() * this.latencyMs));
    res.setHeader('content-type', 'application/json');
    const token = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!this.validTokens.has(token)) { res.statusCode = 401; res.end('{"error":"token expired"}'); return; }
    if (req.method === 'POST' && url.pathname === '/posts') {
      const mode = (key !== null ? this.byKey.get(key) : undefined) ?? this.next.shift() ?? this.mode;
      if (mode === '503') { res.statusCode = 503; res.end('{}'); return; }
      if (mode === '500') { res.statusCode = 500; res.end('{}'); return; }
      if (mode === '422') { res.statusCode = 422; res.end('{"error":"refused"}'); return; }
      const post = { id: `${this.name}-post-${++this.n}`, text: JSON.parse(body).text as string };
      this.posts.set(key!, post);
      if (mode === 'timeout_after_publish') { res.statusCode = 504; res.end('{}'); return; }
      if (mode === 'hang_after_publish') { this.held.push(res); return; }
      if (mode === 'slow_publish') await new Promise((r) => setTimeout(r, this.slowMs));
      res.statusCode = 201; res.end(JSON.stringify({ id: post.id, url: `https://${this.name}.test/p/${post.id}` }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/posts') {
      if (this.lookupFails) { res.statusCode = 500; res.end('{}'); return; }
      const p = this.posts.get(url.searchParams.get('key') ?? '');
      if (!p) { res.statusCode = 404; res.end('{}'); return; }
      res.end(JSON.stringify({ id: p.id }));
      return;
    }
    res.statusCode = 404; res.end('{}');
  }
}

/** The platform's connector, through the real OAuthConnector. `worker` tags each request with the worker that sent it. */
export function connector(platform: string, fake: FakePlatform, opts: { worker?: string; publishTimeoutMs?: number } = {}) {
  const w = opts.worker ? `w=${encodeURIComponent(opts.worker)}&` : '';
  return new OAuthConnector(platform, {
    authorizeUrl: `https://www.${platform}.test/dialog/oauth`, tokenUrl: `${fake.base}/token`, profileIdField: 'id', clientId: 'c', clientSecret: 's',
    defaultScopes: ['publish'], clientIdParam: 'client_id',
    publishing: { publishUrl: `${fake.base}/posts${w ? `?${w.slice(0, -1)}` : ''}`, textField: 'text', idField: 'id', urlField: 'url',
      lookupUrl: `${fake.base}/posts?${w}key={key}`, maxTextLength: 2000 },
  }, fetch, 10_000, opts.publishTimeoutMs ?? 30_000);
}

export function registry(entries: [string, OAuthConnector][]) {
  return new ConnectorRegistry(new Map(entries));
}

export function quietLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  return { lines, logger: createLogger({ service: 'reliability', level: 'warn', destination: new Writable({ write(c, _e, cb) { lines.push(c.toString()); cb(); } }) }) };
}

/** A pool for workers, connecting as the harness's thyron_worker login. */
export function workerPool(db: string, max: number) {
  return new Pool({ host: process.env.PGHOST, port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined, database: db, ...WORKER_LOGIN, max,
    application_name: 'thyron-reliability-worker' });
}

/** An independent publishing worker. */
export function worker(pool: Pool, connectors: ConnectorRegistry, vault: MemoryVault, logger: Logger) {
  return new PublishingRunner(pool, connectors, vault, { runOnRequest: false }, logger);
}

/** The publishing operator of tenant A's Communications workspace (as in publishing.test.ts) and the analytics module. */
export async function seedPublisher(h: Harness) {
  await h.admin.query(`
    INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES ('${PUBLISHER}', 'idp|publisher', 'publisher@a.test', 'Publisher A')
      ON CONFLICT DO NOTHING;
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES ('${T_A}', '${PUBLISHER}', '${W_A1}', 'publishing_operator')
      ON CONFLICT DO NOTHING;
    INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code) VALUES ('${T_A}', 'a0000000-0000-0000-0000-0000000e0001', 'analytics')
      ON CONFLICT DO NOTHING;`);
}

/**
 * `n` verified, connected accounts of one platform in tenant A's
 * Communications workspace, each with an active authorisation whose token
 * is in the vault. Returns their ids.
 */
export async function seedAccounts(h: Harness, vault: MemoryVault, platform: string, n: number, token = VALID_TOKEN, prefix = 'rel'): Promise<string[]> {
  const ids = (await h.admin.query(
    `INSERT INTO accounts.social_accounts (tenant_id, workspace_id, platform_id, external_account_id, account_name, account_type, public_identity,
                                           ownership_status, connection_status)
     SELECT $1, $2, p.id, $4 || '-' || p.code || '-' || g, 'Account ' || g, 'official_page', 'Account ' || g || ' (official)', 'verified', 'connected'
       FROM global.platforms p, generate_series(1, $3::int) g WHERE p.code = $5
     RETURNING id`, [T_A, W_A1, n, prefix, platform])).rows.map((r) => r.id as string);
  const refs: string[] = [];
  for (const id of ids) refs.push(await vault.put(`accounts/${id}/rel`, { access_token: token }));
  await h.admin.query(
    `INSERT INTO accounts.authorisations (tenant_id, workspace_id, account_id, token_reference, scopes)
     SELECT $1, $2, a, r, '{publish}' FROM unnest($3::uuid[], $4::text[]) AS x(a, r)`, [T_A, W_A1, ids, refs]);
  return ids;
}

export const http = (h: Harness) => request(h.app.getHttpServer());
export const as = (t: string, ws = W_A1) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': ws });

/** An item written by the author and approved by the reviewer, through the API. */
export async function approvedItem(h: Harness, body = 'The north bridge is closed on Saturday.') {
  const author = await h.token('idp|author');
  const reviewer = await h.token('idp|reviewer');
  const c = await http(h).post('/api/v1/content').set(as(author)).send({ workspace_id: W_A1, content_type: 'public_announcement',
    responsible_organisation_id: ORG, language: 'en', title: 'Bridge closed', body }).expect(201);
  const id = c.body.data.id as string;
  const versionId = c.body.data.version_id as string;
  await http(h).post(`/api/v1/content/${id}/review-requests`).set(as(author)).send({ version_id: versionId }).expect(201);
  const v = (await http(h).get(`/api/v1/content/${id}`).set(as(author)).expect(200)).body.data.current_version;
  const a = await http(h).post(`/api/v1/content/${id}/approvals`).set(as(reviewer))
    .send({ version_id: versionId, version_sha256: v.content_sha256, decision: 'approved' }).expect(201);
  return { id, versionId, approvalId: a.body.data.id as string };
}

/**
 * `n` approved items in one transaction, written by the author and approved
 * by the reviewer through the database's own rules (as database test 15 does),
 * for tests that need many items quickly.
 */
export async function approvedItems(h: Harness, n: number): Promise<{ versionId: string; approvalId: string }[]> {
  const ids = (k: number) => Array.from({ length: k }, () => randomUUID());
  const assets = ids(n); const versions = ids(n); const reviews = ids(n); const approvals = ids(n);
  const c = h.admin;
  await c.query('BEGIN');
  try {
    await c.query(`SELECT test.as_actor('thyron_app', $1, $2, '11111111-0000-0000-0000-000000000001')`, [T_A, W_A1]);
    await c.query(`INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id)
      SELECT a, $2, $3, 'public_announcement', $4 FROM unnest($1::uuid[]) a`, [assets, T_A, W_A1, ORG]);
    await c.query(`INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language)
      SELECT v, $3, $4, a, 1, 'Notice ' || o, 'Public notice number ' || o || '.', 'en' FROM unnest($1::uuid[], $2::uuid[]) WITH ORDINALITY AS x(v, a, o)`,
      [versions, assets, T_A, W_A1]);
    await c.query(`INSERT INTO editorial.review_requests (id, tenant_id, workspace_id, version_id)
      SELECT r, $3, $4, v FROM unnest($1::uuid[], $2::uuid[]) AS x(r, v)`, [reviews, versions, T_A, W_A1]);
    await c.query(`SELECT test.as_actor('thyron_app', $1, $2, '11111111-0000-0000-0000-000000000002')`, [T_A, W_A1]);
    await c.query(`INSERT INTO editorial.approvals (id, tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
      SELECT p, v.tenant_id, v.workspace_id, v.id, v.content_sha256, 'approved', r
        FROM unnest($1::uuid[], $2::uuid[], $3::uuid[]) AS x(p, vid, r) JOIN content.versions v ON v.id = x.vid`, [approvals, versions, reviews]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  }
  return versions.map((v, i) => ({ versionId: v, approvalId: approvals[i]! }));
}

export async function publish(h: Harness, item: { versionId: string; approvalId: string }, key: string, accountIds: string[], extra: Record<string, unknown> = {}) {
  return http(h).post('/api/v1/publishing/jobs').set(as(await h.token('idp|publisher'))).set('Idempotency-Key', key)
    .send({ content_version_id: item.versionId, account_ids: accountIds, approval_reference: item.approvalId, ...extra });
}

/** Queues and expects the 202 acknowledgement; returns the job ids. */
export async function queue(h: Harness, item: { versionId: string; approvalId: string }, key: string, accountIds: string[], extra: Record<string, unknown> = {}) {
  const r = await publish(h, item, key, accountIds, extra);
  expect([r.status, r.body.code]).toEqual([202, undefined]);
  return r.body.data.job_ids as string[];
}

export async function job(h: Harness, id: string) {
  return (await http(h).get(`/api/v1/publishing/jobs/${id}`).set(as(await h.token('idp|publisher'))).expect(200)).body.data;
}

/** Lets a job's backoff or reconciliation wait pass (as publishing.test.ts does). */
export async function due(h: Harness, jobId: string) {
  await h.admin.query(`BEGIN; SELECT set_config('thyron.publishing_job', '${jobId}', true);
    UPDATE publishing.jobs SET next_attempt_at = now() - interval '1 second' WHERE id = '${jobId}'; COMMIT;`);
}

/** Moves a started job's last change back, as if its worker had stopped `minutes` ago (the lease is 15 minutes, migration 0019). */
export async function ageStarted(h: Harness, jobId: string, minutes: number) {
  await h.admin.query(`ALTER TABLE publishing.jobs DISABLE TRIGGER USER;
    UPDATE publishing.jobs SET updated_at = now() - make_interval(mins => ${minutes}), started_at = now() - make_interval(mins => ${minutes}) WHERE id = '${jobId}';
    ALTER TABLE publishing.jobs ENABLE TRIGGER USER;`);
}

export async function outbox(h: Harness, type: string, aggregate: string) {
  return (await h.admin.query('SELECT id, payload FROM events.outbox WHERE event_type = $1 AND aggregate_id = $2 ORDER BY occurred_at, id',
    [type, aggregate])).rows as { id: string; payload: Record<string, unknown> }[];
}

export function percentile(values: number[], p: number) {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}

export async function waitFor(cond: () => Promise<boolean>, timeoutMs = 10_000, stepMs = 25) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error('condition not met in time');
}
