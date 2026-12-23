// Load-test seed for THYRON (M11; specification 13 §5, specification 20 §4.1).
//
// Creates, in one workspace: 1,000 verified, connected official accounts,
// 100 dashboard users (analyst), 10 authors, 10 publishing operators, one
// editorial manager, approved content items for publishing bursts, and 30
// days of platform metrics per account and per item; and, for a local
// stack, a publication history of the items and test tokens signed with a
// key of its own, whose JWKS it serves. Synthetic data only: never run it
// against a database that holds customer data.
//
// Runs with Node 22's type stripping (no build step):
//   node tests/load/seed.ts seed [options]     seed the database
//   node tests/load/seed.ts idp  [options]     serve the JWKS of the seed's key (local stack)
//
// Connection: the libpq variables (PGHOST, PGPORT, PGUSER, PGPASSWORD) of a
// superuser, as for database/scripts/reset-db.sh. Options:
//   --database NAME       database to seed (default thyron_load)
//   --reset               recreate it with every migration and the test fixtures first
//                         (only for a database whose name starts with thyron_load)
//   --workspace UUID      workspace to seed (default: the fixtures' Communications workspace)
//   --accounts N          accounts (default 1000); --dashboard-users N (default 100); --items N (default 200)
//   --subject-prefix P    prefix of the users' identity-provider subjects (default load|)
//   --no-tokens           do not sign tokens (an environment: tokens come from its identity provider)
//   --issuer URL          issuer of the signed tokens (default http://127.0.0.1:9400/)
//   --audience A          audience (default thyron-api); --ttl-minutes N (default 180)
//   --out DIR             where jwks.json and tokens.json are written (default <tmp>/thyron-load)
//   --port N              idp: port to serve the JWKS on (default 9400)
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import pg from 'pg';

/** This script's folder (run as `node tests/load/seed.ts …`). */
const here = dirname(resolve(process.argv[1]!));
const FIXTURE_TENANT = 'a0000000-0000-0000-0000-000000000000';
const FIXTURE_WORKSPACE = 'a0000000-0000-0000-0000-00000000a001';
const FIXTURE_LICENCE = 'a0000000-0000-0000-0000-0000000e0001';
/** A login for a local core-api, member of thyron_app as in production. Local development value only. */
const PUBLISHED_PER_ITEM = 10;
const LOCAL_APP_LOGIN = { user: 'thyron_load_app', password: 'load-local-only' };

function options(argv: string[]) {
  const o: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) o[k] = true; else { o[k] = v; i++; }
  }
  return o;
}
const str = (o: Record<string, string | boolean>, k: string, d: string) => (typeof o[k] === 'string' ? (o[k] as string) : d);
const int = (o: Record<string, string | boolean>, k: string, d: number) => {
  const n = Number(str(o, k, String(d)));
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${k} must be a positive integer`);
  return n;
};
const pad = (n: number) => String(n).padStart(4, '0');

async function seed(o: Record<string, string | boolean>) {
  const database = str(o, 'database', 'thyron_load');
  const out = str(o, 'out', join(tmpdir(), 'thyron-load'));
  const prefix = str(o, 'subject-prefix', 'load|');
  const nAccounts = int(o, 'accounts', 1000);
  const nDashboard = int(o, 'dashboard-users', 100);
  const nItems = int(o, 'items', 200);
  const workspace = str(o, 'workspace', FIXTURE_WORKSPACE);
  if (!/^[a-z0-9_]+$/.test(database)) throw new Error('--database must be a plain name');

  if (o.reset) {
    if (!database.startsWith('thyron_load')) throw new Error('--reset recreates the database: only for a database named thyron_load*');
    execFileSync(join(here, '../../database/scripts/reset-db.sh'), [database, '--fixtures'], { stdio: ['ignore', 'ignore', 'inherit'] });
  }
  const c = new pg.Client({ database });
  await c.connect();
  try {
    const ws = (await c.query('SELECT w.id, w.tenant_id, w.organisation_id FROM organisation.workspaces w WHERE w.id = $1', [workspace])).rows[0];
    if (!ws) throw new Error(`no workspace ${workspace} in ${database}`);
    const tenant = ws.tenant_id as string;
    if ((await c.query('SELECT 1 FROM identity.users WHERE external_identity_id LIKE $1 LIMIT 1', [`${prefix}%`])).rowCount) {
      throw new Error(`${database} is already seeded for ${prefix}; use --reset (local) or another --subject-prefix`);
    }
    if (o.reset) {
      // The fixtures license comms_ops but not analytics.
      await c.query(`INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code) VALUES ($1, $2, 'analytics') ON CONFLICT DO NOTHING`,
        [FIXTURE_TENANT, FIXTURE_LICENCE]);
    }
    await c.query('BEGIN');
    const modules = (await c.query(`SELECT set_config('app.tenant_id', $2, true), security.module_enabled_in('comms_ops', $1) AS comms,
      security.module_enabled_in('analytics', $1) AS analytics`, [workspace, tenant])).rows[0];
    if (!modules.comms || !modules.analytics) throw new Error('the workspace needs the comms_ops and analytics modules');

    // People.
    const people: { role: string; sub: string; id: string }[] = [];
    const add = (role: string, n: number, tag: string) => { for (let i = 1; i <= n; i++) people.push({ role, sub: `${prefix}${tag}-${pad(i)}`, id: randomUUID() }); };
    add('analyst', nDashboard, 'dashboard');
    add('content_creator', 10, 'author');
    add('publishing_operator', 10, 'publisher');
    add('editorial_manager', 1, 'reviewer');
    await c.query(`INSERT INTO identity.users (id, external_identity_id, email, display_name)
      SELECT id, sub, replace(replace(sub, '|', '-'), ':', '-') || '@load.test', 'Load ' || sub FROM unnest($1::uuid[], $2::text[]) AS x(id, sub)`,
      [people.map((p) => p.id), people.map((p) => p.sub)]);
    await c.query(`INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code)
      SELECT $1, id, $2, role FROM unnest($3::uuid[], $4::text[]) AS x(id, role)`, [tenant, workspace, people.map((p) => p.id), people.map((p) => p.role)]);

    // 1,000 verified, connected official accounts with an authorisation each (the token references point at nothing:
    // no worker publishes in a load run; see README).
    const accounts = (await c.query(`INSERT INTO accounts.social_accounts (tenant_id, workspace_id, platform_id, external_account_id, account_name, account_type,
        public_identity, ownership_status, connection_status)
      SELECT $1, $2, p.id, $4 || 'account-' || g, 'Load account ' || g, 'official_page', 'Load account ' || g || ' (official)', 'verified', 'connected'
        FROM global.platforms p, generate_series(1, $3::int) g WHERE p.code = 'facebook' RETURNING id`,
      [tenant, workspace, nAccounts, prefix.replace(/[^A-Za-z0-9]+/g, '-')])).rows.map((r) => r.id as string);
    await c.query(`INSERT INTO accounts.authorisations (tenant_id, workspace_id, account_id, token_reference, scopes)
      SELECT $1, $2, a, 'vault://load/accounts/' || a, '{publish}' FROM unnest($3::uuid[]) a`, [tenant, workspace, accounts]);

    // Approved items, through the database's own rules (author writes and asks for review; the editorial manager approves).
    const author = people.find((p) => p.role === 'content_creator')!;
    const reviewer = people.find((p) => p.role === 'editorial_manager')!;
    const asActor = async (actor: string) => {
      await c.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.workspace_id', $2, true), set_config('app.actor_id', $3, true),
        set_config('app.scope', '', true)`, [tenant, workspace, actor]);
      await c.query('SET LOCAL ROLE thyron_app');
    };
    const assets = Array.from({ length: nItems }, () => randomUUID());
    const versions = Array.from({ length: nItems }, () => randomUUID());
    const reviews = Array.from({ length: nItems }, () => randomUUID());
    const approvals = Array.from({ length: nItems }, () => randomUUID());
    await asActor(author.id);
    await c.query(`INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id)
      SELECT a, $2, $3, 'public_announcement', $4 FROM unnest($1::uuid[]) a`, [assets, tenant, workspace, ws.organisation_id]);
    await c.query(`INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language)
      SELECT v, $3, $4, a, 1, 'Load notice ' || o, 'Synthetic public notice number ' || o || ' for load testing.', 'en'
        FROM unnest($1::uuid[], $2::uuid[]) WITH ORDINALITY AS x(v, a, o)`, [versions, assets, tenant, workspace]);
    await c.query(`INSERT INTO editorial.review_requests (id, tenant_id, workspace_id, version_id)
      SELECT r, $3, $4, v FROM unnest($1::uuid[], $2::uuid[]) AS x(r, v)`, [reviews, versions, tenant, workspace]);
    await asActor(reviewer.id);
    await c.query(`INSERT INTO editorial.approvals (id, tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
      SELECT p, v.tenant_id, v.workspace_id, v.id, v.content_sha256, 'approved', r
        FROM unnest($1::uuid[], $2::uuid[], $3::uuid[]) AS x(p, vid, r) JOIN content.versions v ON v.id = x.vid`, [approvals, versions, reviews]);
    await c.query('RESET ROLE');

    // 30 days of daily impressions and engagements per account (written as the analytics collectors would).
    await c.query(`INSERT INTO analytics.metrics (tenant_id, workspace_id, metric_code, dimension, value, measured_at)
      SELECT $1, $2, m, jsonb_build_object('account_id', a), (random() * 5000)::int, date_trunc('day', now()) - make_interval(days => d)
        FROM unnest($3::uuid[]) a, generate_series(0, 29) d, unnest(ARRAY['impressions', 'engagements']) m`, [tenant, workspace, accounts]);
    // And per content item.
    await c.query(`INSERT INTO analytics.metrics (tenant_id, workspace_id, metric_code, dimension, value, measured_at)
      SELECT $1, $2, m, jsonb_build_object('asset_id', a), (random() * 5000)::int, date_trunc('day', now()) - make_interval(days => d)
        FROM unnest($3::uuid[]) a, generate_series(0, 29) d, unnest(ARRAY['impressions', 'engagements']) m`, [tenant, workspace, assets]);
    let published = 0;
    if (o.reset) {
      // Local only: a publication history for the analytics counts, each item published to PUBLISHED_PER_ITEM accounts within the
      // period. Written past the tables' own rules (only the publishing worker may complete a job or write a receipt), so never in
      // an environment.
      await c.query('SET LOCAL session_replication_role = replica');
      published = (await c.query(`WITH j AS (
          INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, status, created_by, created_at, started_at, finished_at)
          SELECT $1, $2, x.v, ($5::uuid[])[(1 + (x.o * ${PUBLISHED_PER_ITEM} + k) % cardinality($5::uuid[]))::int], x.p, 'load-history-' || x.o || '-' || k, 'completed', $6,
                 t, t, t
            FROM unnest($3::uuid[], $4::uuid[]) WITH ORDINALITY AS x(v, p, o), generate_series(0, ${PUBLISHED_PER_ITEM - 1}) k,
                 LATERAL (SELECT now() - make_interval(hours => ((x.o * 7 + k * 13) % 696)::int)) AS tt(t)
          RETURNING id, created_at)
        INSERT INTO publishing.receipts (tenant_id, workspace_id, job_id, external_post_id, published_at)
        SELECT $1, $2, id, 'load-history-' || id, created_at FROM j`,
        [tenant, workspace, versions, approvals, accounts, people.find((p) => p.role === 'publishing_operator')!.id])).rowCount ?? 0;
      await c.query('SET LOCAL session_replication_role = origin');
    }
    await c.query('COMMIT');
    // Statistics as a database in steady state has them (autovacuum would gather them later).
    await c.query('ANALYZE analytics.metrics, publishing.jobs, publishing.receipts, accounts.social_accounts, content.assets, content.versions');

    if (o.reset) {
      await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${LOCAL_APP_LOGIN.user}') THEN
        CREATE ROLE ${LOCAL_APP_LOGIN.user} LOGIN PASSWORD '${LOCAL_APP_LOGIN.password}' IN ROLE thyron_app; END IF; END $$`);
    }

    mkdirSync(out, { recursive: true });
    const data: Record<string, unknown> = {
      database, tenant_id: tenant, workspace_id: workspace, organisation_id: ws.organisation_id, accounts, items: versions.map((v, i) => ({ version_id: v, approval_id: approvals[i] })),
      subjects: Object.fromEntries(['analyst', 'content_creator', 'publishing_operator', 'editorial_manager'].map((r) => [r, people.filter((p) => p.role === r).map((p) => p.sub)])),
    };
    if (!o['no-tokens']) {
      const issuer = str(o, 'issuer', 'http://127.0.0.1:9400/');
      const audience = str(o, 'audience', 'thyron-api');
      const ttl = int(o, 'ttl-minutes', 180);
      const { publicKey, privateKey } = await generateKeyPair('RS256');
      writeFileSync(join(out, 'jwks.json'), JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), kid: 'load-1', alg: 'RS256', use: 'sig' }] }));
      const sign = (sub: string) => new SignJWT({ amr: ['pwd', 'otp'] }).setProtectedHeader({ alg: 'RS256', kid: 'load-1' }).setSubject(sub)
        .setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime(`${ttl}m`).sign(privateKey);
      const tokens: Record<string, string[]> = {};
      for (const [role, key] of [['analyst', 'dashboard'], ['content_creator', 'authors'], ['publishing_operator', 'publishers'], ['editorial_manager', 'reviewers']] as const) {
        tokens[key] = await Promise.all(people.filter((p) => p.role === role).map((p) => sign(p.sub)));
      }
      data.tokens = tokens;
      data.issuer = issuer;
      data.audience = audience;
    }
    writeFileSync(join(out, 'tokens.json'), JSON.stringify(data));
    process.stdout.write(`seeded ${database}: ${accounts.length} accounts, ${people.length} users (${nDashboard} dashboard), ${nItems} approved items, ` +
      `${(accounts.length + nItems) * 60} metric rows, ${published} past publications\nwrote ${join(out, 'tokens.json')}${o['no-tokens'] ? ' (no tokens)' : ` and ${join(out, 'jwks.json')}`}\n`);
    if (o.reset) {
      process.stdout.write(`local core-api: DATABASE_URL=postgres://${LOCAL_APP_LOGIN.user}:${LOCAL_APP_LOGIN.password}@<host>:<port>/${database}\n`);
    }
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await c.end();
  }
}

function idp(o: Record<string, string | boolean>) {
  const out = str(o, 'out', join(tmpdir(), 'thyron-load'));
  const port = int(o, 'port', 9400);
  const jwks = readFileSync(join(out, 'jwks.json'), 'utf8');
  createServer((req, res) => {
    if (req.url === '/jwks') { res.setHeader('content-type', 'application/json'); res.end(jwks); return; }
    res.statusCode = 404; res.end();
  }).listen(port, '127.0.0.1', () => process.stdout.write(`JWKS on http://127.0.0.1:${port}/jwks\n`));
}

const [cmd, ...rest] = process.argv.slice(2);
const o = options(rest);
if (cmd === 'seed') {
  seed(o).catch((e: unknown) => { process.stderr.write(`seed failed: ${e instanceof Error ? e.message : String(e)}\n`); process.exit(1); });
} else if (cmd === 'idp') {
  idp(o);
} else {
  process.stderr.write('usage: node tests/load/seed.ts seed|idp [options] (see the header of this file)\n');
  process.exit(2);
}
