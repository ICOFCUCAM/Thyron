// Multi-country load-test seed for THYRON (M15; specification 20 §4.1,
// NFR-SC-06 and NFR-SC-07).
//
// Creates, in one database, C synthetic countries (default 50), each with an
// active national environment homed in the region of the data plane under
// test (--region, --deployment), and T tenants per country (default 10: 500
// tenants). Each tenant gets its own organisation, workspace, contract,
// licence (comms_ops), a reader (analyst), an author, a publishing operator,
// an editorial manager, A verified, connected accounts (default 20) and I
// approved items (default 5). One more country is homed in another region,
// with two tenants, so that the run also shows the data plane refusing them.
// Then it signs test tokens with a key of its own and serves its JWKS, as
// seed.ts does. Synthetic data only: never run it against a database that
// holds customer data.
//
// Runs with Node 22's type stripping (no build step):
//   node tests/load/multi-country-seed.ts seed [options]
//   node tests/load/multi-country-seed.ts idp  [options]   (seed.ts idp serves the same files)
//
// Connection: the libpq variables of a superuser. Options:
//   --database NAME      (default thyron_load_mc; --reset recreates it, only for thyron_load*)
//   --region CODE        the data plane's THYRON_REGION (default load-region-1)
//   --deployment CODE    its THYRON_DEPLOYMENT_CODE (default load-shared-1); registered here as active
//   --countries N (default 50, at most 60); --tenants N per country (default 10)
//   --accounts N per tenant (default 20); --items N per tenant (default 5)
//   --issuer URL (default http://127.0.0.1:9400/); --audience A (default thyron-api); --ttl-minutes N (default 180)
//   --out DIR            where jwks.json and tokens.json are written (default <tmp>/thyron-load-mc)
//   --port N             idp: port (default 9400); --host H idp: interface (default 127.0.0.1)
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import pg from 'pg';

const here = dirname(resolve(process.argv[1]!));
const LOCAL_APP_LOGIN = { user: 'thyron_load_app', password: 'load-local-only' };
const PREFIX = 'loadmc|';
const REGION = /^[a-z0-9][a-z0-9-]{1,40}$/;

function options(argv: string[]) {
  const o: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) o[a.slice(2)] = true; else { o[a.slice(2)] = v; i++; }
  }
  return o;
}
const str = (o: Record<string, string | boolean>, k: string, d: string) => (typeof o[k] === 'string' ? (o[k] as string) : d);
const int = (o: Record<string, string | boolean>, k: string, d: number, max = 100000) => {
  const n = Number(str(o, k, String(d)));
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`--${k} must be an integer from 1 to ${max}`);
  return n;
};

/** Synthetic two-letter codes: the ISO 3166 user-assigned ranges first (XA–XZ, QM–QZ), then YA–YT. No real country. */
function countryCodes(n: number) {
  const codes: string[] = [];
  for (const [p, from, to] of [['X', 'A', 'Z'], ['Q', 'M', 'Z'], ['Y', 'A', 'T']] as const) {
    for (let c = from.charCodeAt(0); c <= to.charCodeAt(0); c++) codes.push(p + String.fromCharCode(c));
  }
  if (n + 1 > codes.length) throw new Error(`at most ${codes.length - 1} countries`);
  return codes.slice(0, n + 1); // the last one is homed elsewhere
}

interface Tenant {
  country: string; tenant_id: string; workspace_id: string; organisation_id: string; licence_id: string;
  accounts: string[]; items: { version_id: string; approval_id: string }[];
  people: { role: string; sub: string; id: string }[];
}

async function seed(o: Record<string, string | boolean>) {
  const database = str(o, 'database', 'thyron_load_mc');
  const region = str(o, 'region', 'load-region-1');
  const deployment = str(o, 'deployment', 'load-shared-1');
  const nCountries = int(o, 'countries', 50, 60);
  const nTenants = int(o, 'tenants', 10, 100);
  const nAccounts = int(o, 'accounts', 20, 1000);
  const nItems = int(o, 'items', 5, 100);
  const out = str(o, 'out', join(tmpdir(), 'thyron-load-mc'));
  if (!/^[a-z0-9_]+$/.test(database)) throw new Error('--database must be a plain name');
  if (!REGION.test(region) || !REGION.test(deployment)) throw new Error('--region and --deployment must be codes');
  const elsewhere = `${region}-elsewhere`.slice(0, 41);

  if (o.reset) {
    if (!database.startsWith('thyron_load')) throw new Error('--reset recreates the database: only for a database named thyron_load*');
    execFileSync(join(here, '../../database/scripts/reset-db.sh'), [database, '--fixtures'], { stdio: ['ignore', 'ignore', 'inherit'] });
  }
  const c = new pg.Client({ database });
  await c.connect();
  const started = Date.now();
  try {
    if ((await c.query('SELECT 1 FROM identity.users WHERE external_identity_id LIKE $1 LIMIT 1', [`${PREFIX}%`])).rowCount) {
      throw new Error(`${database} is already seeded; use --reset`);
    }
    const codes = countryCodes(nCountries);
    const tenants: Tenant[] = [];
    const outside: Tenant[] = [];

    // The catalogue and the tenants, as the superuser, past the onboarding and configuration rules other tests cover
    // (an active deployment needs a released product version; a configuration change needs its reviews).
    await c.query('BEGIN');
    await c.query('SET LOCAL session_replication_role = replica');
    const dep = (await c.query(`INSERT INTO global.deployments (code, deployment_mode, region, status) VALUES ($1, 'shared_cloud', $2, 'active') RETURNING id`,
      [deployment, region])).rows[0].id as string;
    for (const [i, code] of codes.entries()) {
      const home = i < nCountries;
      const country = randomUUID(), env = randomUUID(), jur = randomUUID();
      await c.query(`INSERT INTO global.countries (id, iso_code, name, status) VALUES ($1, $2, $3, 'supported')`, [country, code, `Load country ${code}`]);
      // Language and currency are per country data; the load test does not depend on them.
      await c.query(`INSERT INTO national.environments (id, country_id, name, default_language, default_currency, status, data_region, deployment_id)
        VALUES ($1, $2, $3, 'en', 'XTS', 'active', $4, $5)`, [env, country, `Load country ${code} national`, home ? region : elsewhere, home ? dep : null]);
      await c.query(`INSERT INTO national.jurisdictions (id, environment_id, code, name, level) VALUES ($1, $2, $3, $4, 'national')`, [jur, env, code, `Load country ${code}`]);
      await c.query(`INSERT INTO national.jurisdiction_profiles (jurisdiction_id, profile_type, version, review_status, reviewed_by, reviewed_at, effective_from)
        VALUES ($1, 'data_protection', 1, 'approved', 'Load test', now(), current_date)`, [jur]);
      await c.query(`INSERT INTO national.service_availability (environment_id, module_code, status) SELECT $1, code, 'available' FROM global.service_modules`, [env]);
      for (let t = 1; t <= (home ? nTenants : 2); t++) {
        const x: Tenant = { country: code, tenant_id: randomUUID(), workspace_id: randomUUID(), organisation_id: randomUUID(), licence_id: randomUUID(),
          accounts: [], items: [], people: [] };
        const tag = `${code.toLowerCase()}-${String(t).padStart(3, '0')}`;
        for (const role of ['analyst', 'content_creator', 'publishing_operator', 'editorial_manager']) x.people.push({ role, sub: `${PREFIX}${tag}-${role}`, id: randomUUID() });
        const contract = randomUUID();
        await c.query(`INSERT INTO organisation.tenants (id, national_environment_id, tenant_type, edition, legal_name, status) VALUES ($1, $2, 'government', 'national', $3, 'active')`,
          [x.tenant_id, env, `Load tenant ${tag}`]);
        await c.query(`INSERT INTO organisation.organisations (id, tenant_id, organisation_type, legal_name, status) VALUES ($1, $2, 'ministry', $3, 'active')`,
          [x.organisation_id, x.tenant_id, `Load organisation ${tag}`]);
        await c.query(`INSERT INTO organisation.workspaces (id, tenant_id, organisation_id, name) VALUES ($1, $2, $3, 'Communications')`, [x.workspace_id, x.tenant_id, x.organisation_id]);
        await c.query(`INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, status, approval_authority, approved_by, signed_at, term_start, currency)
          VALUES ($1, $2, $3, 'master_services', 'active', 'commercial_and_legal', 'Load test', now(), current_date - 1, 'XTS')`, [contract, x.tenant_id, `LOAD-${tag}`]);
        await c.query(`INSERT INTO commercial.licences (id, tenant_id, contract_id, licence_model, edition, licensed_entity, term_months, term_start, term_end)
          VALUES ($1, $2, $3, 'subscription', 'national', $4, 12, current_date - 1, (current_date - 1 + interval '12 months')::date)`, [x.licence_id, x.tenant_id, contract, `Load tenant ${tag}`]);
        await c.query(`INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code) VALUES ($1, $2, 'comms_ops')`, [x.tenant_id, x.licence_id]);
        await c.query(`INSERT INTO identity.users (id, external_identity_id, email, display_name)
          SELECT id, sub, replace(sub, '|', '-') || '@load.test', 'Load ' || sub FROM unnest($1::uuid[], $2::text[]) AS x(id, sub)`,
          [x.people.map((p) => p.id), x.people.map((p) => p.sub)]);
        await c.query(`INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) SELECT $1, id, $2, role FROM unnest($3::uuid[], $4::text[]) AS x(id, role)`,
          [x.tenant_id, x.workspace_id, x.people.map((p) => p.id), x.people.map((p) => p.role)]);
        x.accounts = (await c.query(`INSERT INTO accounts.social_accounts (tenant_id, workspace_id, platform_id, external_account_id, account_name, account_type,
            public_identity, ownership_status, connection_status)
          SELECT $1, $2, p.id, $4 || '-' || g, 'Load account ' || g, 'official_page', 'Load account ' || g || ' (official)', 'verified', 'connected'
            FROM global.platforms p, generate_series(1, $3::int) g WHERE p.code = 'facebook' RETURNING id`, [x.tenant_id, x.workspace_id, nAccounts, `loadmc-${tag}`])).rows.map((r) => r.id as string);
        await c.query(`INSERT INTO accounts.authorisations (tenant_id, workspace_id, account_id, token_reference, scopes)
          SELECT $1, $2, a, 'vault://load/accounts/' || a, '{publish}' FROM unnest($3::uuid[]) a`, [x.tenant_id, x.workspace_id, x.accounts]);
        (home ? tenants : outside).push(x);
      }
    }
    await c.query('COMMIT');

    // Approved items per tenant, through the database's own rules (the author writes and asks for review; the editorial manager approves).
    for (const x of tenants) {
      const author = x.people.find((p) => p.role === 'content_creator')!;
      const reviewer = x.people.find((p) => p.role === 'editorial_manager')!;
      const asActor = async (actor: string) => {
        await c.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.workspace_id', $2, true), set_config('app.actor_id', $3, true),
          set_config('app.scope', '', true)`, [x.tenant_id, x.workspace_id, actor]);
        await c.query('SET LOCAL ROLE thyron_app');
      };
      const assets = Array.from({ length: nItems }, () => randomUUID());
      const versions = Array.from({ length: nItems }, () => randomUUID());
      const reviews = Array.from({ length: nItems }, () => randomUUID());
      const approvals = Array.from({ length: nItems }, () => randomUUID());
      await c.query('BEGIN');
      await asActor(author.id);
      await c.query(`INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id)
        SELECT a, $2, $3, 'public_announcement', $4 FROM unnest($1::uuid[]) a`, [assets, x.tenant_id, x.workspace_id, x.organisation_id]);
      await c.query(`INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language)
        SELECT v, $3, $4, a, 1, 'Load notice ' || o, 'Synthetic public notice number ' || o || ' for load testing.', 'en'
          FROM unnest($1::uuid[], $2::uuid[]) WITH ORDINALITY AS x(v, a, o)`, [versions, assets, x.tenant_id, x.workspace_id]);
      await c.query(`INSERT INTO editorial.review_requests (id, tenant_id, workspace_id, version_id) SELECT r, $3, $4, v FROM unnest($1::uuid[], $2::uuid[]) AS x(r, v)`,
        [reviews, versions, x.tenant_id, x.workspace_id]);
      await asActor(reviewer.id);
      await c.query(`INSERT INTO editorial.approvals (id, tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
        SELECT p, v.tenant_id, v.workspace_id, v.id, v.content_sha256, 'approved', r
          FROM unnest($1::uuid[], $2::uuid[], $3::uuid[]) AS x(p, vid, r) JOIN content.versions v ON v.id = x.vid`, [approvals, versions, reviews]);
      await c.query('COMMIT');
      x.items = versions.map((v, i) => ({ version_id: v, approval_id: approvals[i]! }));
    }

    if (o.reset) {
      await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${LOCAL_APP_LOGIN.user}') THEN
        CREATE ROLE ${LOCAL_APP_LOGIN.user} LOGIN PASSWORD '${LOCAL_APP_LOGIN.password}' IN ROLE thyron_app; END IF; END $$`);
    }

    const issuer = str(o, 'issuer', 'http://127.0.0.1:9400/');
    const audience = str(o, 'audience', 'thyron-api');
    const ttl = int(o, 'ttl-minutes', 180, 1440);
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const sign = (sub: string) => new SignJWT({ amr: ['pwd', 'otp'] }).setProtectedHeader({ alg: 'RS256', kid: 'load-1' }).setSubject(sub)
      .setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime(`${ttl}m`).sign(privateKey);
    const entry = async (x: Tenant) => ({
      country: x.country, tenant_id: x.tenant_id, workspace_id: x.workspace_id, organisation_id: x.organisation_id, accounts: x.accounts, items: x.items,
      tokens: {
        reader: await sign(x.people.find((p) => p.role === 'analyst')!.sub),
        author: await sign(x.people.find((p) => p.role === 'content_creator')!.sub),
        publisher: await sign(x.people.find((p) => p.role === 'publishing_operator')!.sub),
        // M17: the editorial manager, the second person of a review (the rehearsal's publishing step).
        reviewer: await sign(x.people.find((p) => p.role === 'editorial_manager')!.sub),
      },
    });
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'jwks.json'), JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), kid: 'load-1', alg: 'RS256', use: 'sig' }] }));
    writeFileSync(join(out, 'tokens.json'), JSON.stringify({
      database, region, deployment, elsewhere, issuer, audience,
      tenants: await Promise.all(tenants.map(entry)), outside: await Promise.all(outside.map(entry)),
    }));
    const n = tenants.length;
    process.stdout.write(`seeded ${database} in ${((Date.now() - started) / 1000).toFixed(1)} s: ${nCountries} countries in ${region} (deployment ${deployment}), ` +
      `${n} tenants, ${n * nAccounts} accounts, ${n * nItems} approved items; 1 country in ${elsewhere} with ${outside.length} tenants\n` +
      `wrote ${join(out, 'tokens.json')} and ${join(out, 'jwks.json')}\n`);
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await c.end();
  }
}

function idp(o: Record<string, string | boolean>) {
  const out = str(o, 'out', join(tmpdir(), 'thyron-load-mc'));
  const port = int(o, 'port', 9400, 65535);
  // M17: another interface only for a private network of test containers (infra/efficiency).
  const host = str(o, 'host', '127.0.0.1');
  const jwks = readFileSync(join(out, 'jwks.json'), 'utf8');
  createServer((req, res) => {
    if (req.url === '/jwks') { res.setHeader('content-type', 'application/json'); res.end(jwks); return; }
    res.statusCode = 404; res.end();
  }).listen(port, host, () => process.stdout.write(`JWKS on http://${host}:${port}/jwks\n`));
}

const [cmd, ...rest] = process.argv.slice(2);
const o = options(rest);
if (cmd === 'seed') {
  seed(o).catch((e: unknown) => { process.stderr.write(`seed failed: ${e instanceof Error ? e.message : String(e)}\n`); process.exit(1); });
} else if (cmd === 'idp') {
  idp(o);
} else {
  process.stderr.write('usage: node tests/load/multi-country-seed.ts seed|idp [options] (see the header of this file)\n');
  process.exit(2);
}
