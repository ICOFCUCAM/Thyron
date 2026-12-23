// Runs the rehearsal against a local stack, with nothing of a real
// environment: a fresh PostgreSQL database (every migration, the shared test
// fixtures), core-api as a regional data plane with its workers and as the
// global control plane in two regions, nginx serving a web page as deployed
// (infra/web), the end-to-end suite's fake credential vault and social
// platform, and a form sign-in provider (test/form-idp.ts) for customers and
// one for staff, with TOTP secrets generated at start. Synthetic data only.
//
//   PGHOST=… PGPORT=… PGUSER=postgres node tools/rehearsal/test/local-stack.ts [--keep-db] [rehearsal options]
//
// Needs services/core-api/dist (npm run build -w @thyron/core-api), and for
// the web and load steps nginx/envsubst and k6 (REHEARSAL_K6); without them
// those checks report "not available". REHEARSAL_LOCAL_DB names the database
// (default thyron_rehearsal_local; it is dropped and recreated).
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAKE_PLATFORM_TOKEN, FAKE_VAULT_MOUNT, FAKE_VAULT_TOKEN, startFakes } from '../../../tests/e2e/support/fakes.ts';
import { main } from '../rehearsal.ts';
import { startFormIdp } from './form-idp.ts';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const DB = process.env.REHEARSAL_LOCAL_DB ?? 'thyron_rehearsal_local';
if (!/^thyron_[a-z0-9_]{1,40}$/.test(DB)) throw new Error('REHEARSAL_LOCAL_DB must start with thyron_');
const LOCAL_PASSWORD = 'rehearsal-local-only';
const LOGINS = { app: 'thyron_rh_app', worker: 'thyron_rh_worker' };
const STAFF_LOGIN = 'thyron_e2e_staff';
const W_A1 = 'a0000000-0000-0000-0000-00000000a001';
const DATA_REGION = 'rehearsal-region-1';
const OTHER_REGION = 'rehearsal-region-2';
const CP_REGIONS = ['rehearsal-cp-1', 'rehearsal-cp-2'];

const psql = (sql: string, db = DB) => execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', db], { input: sql, stdio: ['pipe', 'ignore', 'pipe'] });
const psqlFile = (file: string) => execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', DB, '-f', file], { stdio: ['ignore', 'ignore', 'pipe'] });

function url(login: string): string {
  const host = process.env.PGHOST ?? '127.0.0.1';
  const port = process.env.PGPORT ?? '5432';
  return host.startsWith('/') ? `postgres://${login}:${LOCAL_PASSWORD}@localhost:${port}/${DB}?host=${encodeURIComponent(host)}`
    : `postgres://${login}:${LOCAL_PASSWORD}@${host}:${port}/${DB}`;
}
async function freePort(): Promise<number> {
  return new Promise((res, rej) => { const s = createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); });
}
async function ready(u: string, child: ChildProcess, what: string) {
  const until = Date.now() + 30_000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`${what} exited ${child.exitCode}`);
    try { if ((await fetch(u)).ok) return; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${what} not ready at ${u}`);
}
const stop = (c: ChildProcess) => new Promise<void>((r) => { if (c.exitCode !== null || c.signalCode !== null) return r(); c.once('exit', () => r()); c.kill('SIGTERM'); });
const has = (cmd: string) => { try { execFileSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }); return true; } catch { return false; } };

async function run(): Promise<number> {
  const argv = process.argv.slice(2);
  const keep = argv.includes('--keep-db');
  const rehearsalArgs = argv.filter((a) => a !== '--keep-db');
  const cleanups: (() => Promise<void> | void)[] = [];
  const logDir = mkdtempSync(join(tmpdir(), 'thyron-rehearsal-local-'));
  try {
    // 1. Database, logins, fixtures; the Testland environment homed in this data plane's region, tenant B in another region.
    execFileSync(join(REPO, 'database/scripts/reset-db.sh'), [DB, '--fixtures'], { stdio: ['ignore', 'ignore', 'pipe'] });
    if (!keep) cleanups.push(() => { psql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${DB}' AND pid <> pg_backend_pid(); DROP DATABASE IF EXISTS "${DB}";`, 'postgres'); });
    psql(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${LOGINS.app}') THEN CREATE ROLE ${LOGINS.app} LOGIN PASSWORD '${LOCAL_PASSWORD}' IN ROLE thyron_app; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${LOGINS.worker}') THEN CREATE ROLE ${LOGINS.worker} LOGIN PASSWORD '${LOCAL_PASSWORD}' IN ROLE thyron_worker; END IF;
    END $$;`);
    psqlFile(join(REPO, 'tests/e2e/fixtures/e2e-extra.sql'));
    psqlFile(join(REPO, 'tests/e2e/fixtures/staff/staff.sql'));
    psql(`ALTER ROLE ${STAFF_LOGIN} PASSWORD '${LOCAL_PASSWORD}';
      BEGIN;
      -- Test fixture only: residency is fixed once an environment is active, so the triggers are bypassed here.
      SET LOCAL session_replication_role = replica;
      UPDATE national.environments SET data_region = '${DATA_REGION}', processing_regions = '{${DATA_REGION}}' WHERE id = 'e0000000-0000-0000-0000-000000000001';
      INSERT INTO national.environments (id, country_id, name, default_language, default_currency, status, data_region, processing_regions, ai_processing_regions)
      VALUES ('e0000000-0000-0000-0000-0000000000f2', 'c0000000-0000-0000-0000-000000000001', 'Rehearsal elsewhere', 'en', 'USD', 'active',
              '${OTHER_REGION}', '{${OTHER_REGION}}', '{${OTHER_REGION}}');
      UPDATE organisation.tenants SET national_environment_id = 'e0000000-0000-0000-0000-0000000000f2' WHERE id = 'b0000000-0000-0000-0000-000000000000';
      COMMIT;`);

    // 2. Fakes and sign-in providers.
    const fakes = await startFakes();
    cleanups.push(() => fakes.close());
    fakes.putSecret('accounts/a0000000-0000-0000-0000-00000000ac01/e2e', { access_token: FAKE_PLATFORM_TOKEN });
    const redirectUri = 'http://127.0.0.1:9/auth/callback';
    const customers = await startFormIdp({ audience: 'thyron-api', clientId: 'thyron-rehearsal', redirectUri, users: [
      { username: 'author', sub: 'idp|author', email: 'author@a.test' }, { username: 'reviewer', sub: 'idp|reviewer', amr: ['pwd', 'hwk'] },
      { username: 'publisher', sub: 'idp|publisher' }, { username: 'foreign', sub: 'idp|b-user' }] });
    cleanups.push(() => customers.close());
    const staffIdp = await startFormIdp({ audience: 'thyron-global-admin', clientId: 'thyron-rehearsal-staff', redirectUri, users: [{ username: 'operator', sub: 'staff|operator' }] });
    cleanups.push(() => staffIdp.close());

    // 3. core-api: the data plane (with workers) and the control plane in two regions.
    const main_ = join(REPO, 'services/core-api/dist/main.js');
    if (!existsSync(main_)) throw new Error('build core-api first: npm run build -w @thyron/core-api');
    const common = { PATH: process.env.PATH ?? '', NODE_ENV: 'test', LOG_LEVEL: 'warn', OIDC_ISSUER: customers.issuer, OIDC_JWKS_URI: customers.jwksUri,
      OIDC_AUDIENCE: 'thyron-api', OIDC_ALGORITHMS: 'RS256', REQUIRE_MFA: 'true', AI_PROVIDER: 'none', DATABASE_URL: url(LOGINS.app),
      PLATFORM_OIDC_ISSUER: staffIdp.issuer, PLATFORM_OIDC_JWKS_URI: staffIdp.jwksUri, PLATFORM_OIDC_AUDIENCE: 'thyron-global-admin', PLATFORM_DATABASE_URL: url(STAFF_LOGIN) };
    const start = async (name: string, env: Record<string, string>) => {
      const port = await freePort();
      const log = openSync(join(logDir, `${name}.log`), 'w');
      const child = spawn(process.execPath, [main_], { cwd: join(REPO, 'services/core-api'), env: { ...common, ...env, PORT: String(port) }, stdio: ['ignore', log, log] });
      closeSync(log);
      cleanups.push(() => stop(child));
      await ready(`http://127.0.0.1:${port}/health/ready`, child, name);
      return `http://127.0.0.1:${port}`;
    };
    const api = await start('data-plane', { THYRON_PLANE: 'data', THYRON_REGION: DATA_REGION, WORKER_DATABASE_URL: url(LOGINS.worker),
      CREDENTIAL_VAULT: 'kv', VAULT_ADDR: fakes.url, VAULT_TOKEN: FAKE_VAULT_TOKEN, VAULT_KV_MOUNT: FAKE_VAULT_MOUNT, PUBLISHING_INTERVAL_MS: '1000',
      CONNECTOR_FACEBOOK_AUTHORIZE_URL: `${fakes.url}/platform/authorize`, CONNECTOR_FACEBOOK_TOKEN_URL: `${fakes.url}/platform/token`,
      CONNECTOR_FACEBOOK_CLIENT_ID: 'thyron-rehearsal', CONNECTOR_FACEBOOK_CLIENT_SECRET: 'rehearsal-local-only',
      CONNECTOR_FACEBOOK_PUBLISH_URL: `${fakes.url}/platform/posts`, CONNECTOR_FACEBOOK_PUBLISH_URL_FIELD: 'url',
      CONNECTOR_FACEBOOK_LOOKUP_URL: `${fakes.url}/platform/posts?key={key}`, CONNECTOR_FACEBOOK_DELETE_URL: `${fakes.url}/platform/posts/{id}` });
    const controls: string[] = [];
    for (const r of CP_REGIONS) controls.push(await start(`control-plane-${r}`, { THYRON_PLANE: 'control', THYRON_REGION: r, CONTROL_PLANE_REGIONS: CP_REGIONS.join(',') }));

    // 4. A web page served by nginx as deployed (infra/web), when nginx is installed.
    const webUrls: string[] = [];
    if (has('nginx') && has('envsubst')) {
      const port = await freePort();
      const runtime = mkdtempSync(join(tmpdir(), 'thyron-rehearsal-web-'));
      chmodSync(runtime, 0o755);
      cleanups.push(() => rmSync(runtime, { recursive: true, force: true }));
      const log = openSync(join(logDir, 'web.log'), 'w');
      const web = spawn('sh', [join(REPO, 'infra/web/start.sh')], { stdio: ['ignore', log, log], env: { PATH: process.env.PATH ?? '', THYRON_RUNTIME_DIR: runtime,
        THYRON_WEB_ROOT: join(REPO, 'tests/e2e/fixtures/placeholder'), THYRON_WEB_TEMPLATES: join(REPO, 'infra/web'), THYRON_WEB_PORT: String(port),
        THYRON_API_BASE_URL: `${api}/api/v1`, THYRON_OIDC_ISSUER: customers.issuer, THYRON_OIDC_CLIENT_ID: 'thyron-rehearsal', THYRON_OIDC_AUDIENCE: 'thyron-api' } });
      closeSync(log);
      cleanups.push(() => new Promise<void>((r) => { if (web.exitCode !== null) return r(); web.once('exit', () => r()); web.kill('SIGQUIT'); }));
      await ready(`http://127.0.0.1:${port}/healthz`, web, 'nginx');
      webUrls.push(`http://127.0.0.1:${port}`);
    }

    // 5. Load tokens for the smoke load script.
    const loadDir = mkdtempSync(join(tmpdir(), 'thyron-rehearsal-load-'));
    cleanups.push(() => rmSync(loadDir, { recursive: true, force: true }));
    writeFileSync(join(loadDir, 'tokens.json'), JSON.stringify({ workspace_id: W_A1, tokens: [customers.token('idp|author'), customers.token('idp|reviewer')] }));

    // 6. The rehearsal, with the settings a real environment would give, as form sign-in (password and one-time code).
    const cred = (idp: typeof customers, user: string, role: string) => {
      const c = idp.credentials.get(user)!;
      return { [`REHEARSAL_${role}_USERNAME`]: user, [`REHEARSAL_${role}_PASSWORD`]: c.password, [`REHEARSAL_${role}_TOTP_SECRET`]: c.totpSecret };
    };
    const out = resolve(REPO, 'rehearsal-results', 'local-stack');
    mkdirSync(out, { recursive: true });
    const env: NodeJS.ProcessEnv = {
      REHEARSAL_ENVIRONMENT: 'local stack (synthetic)', REHEARSAL_ALLOW_HTTP: '1', REHEARSAL_API_URL: api, REHEARSAL_CONTROL_API_URLS: controls.join(','),
      REHEARSAL_WEB_URLS: webUrls.join(','), REHEARSAL_SIGN_IN: 'oidc-form',
      REHEARSAL_OIDC_ISSUER: customers.issuer, REHEARSAL_OIDC_CLIENT_ID: 'thyron-rehearsal', REHEARSAL_OIDC_REDIRECT_URI: redirectUri, REHEARSAL_OIDC_AUDIENCE: 'thyron-api',
      REHEARSAL_STAFF_OIDC_ISSUER: staffIdp.issuer, REHEARSAL_STAFF_OIDC_CLIENT_ID: 'thyron-rehearsal-staff', REHEARSAL_STAFF_OIDC_REDIRECT_URI: redirectUri,
      ...cred(customers, 'author', 'AUTHOR'), ...cred(customers, 'reviewer', 'REVIEWER'), ...cred(customers, 'publisher', 'PUBLISHER'),
      ...cred(customers, 'foreign', 'FOREIGN'), ...cred(staffIdp, 'operator', 'STAFF'),
      REHEARSAL_FOREIGN_HOME_REGION: OTHER_REGION,
      REHEARSAL_WORKSPACE_ID: W_A1, REHEARSAL_ORGANISATION_ID: 'a0000000-0000-0000-0000-0000000000a1', REHEARSAL_ACCOUNT_ID: 'a0000000-0000-0000-0000-00000000ac01',
      REHEARSAL_CONTENT_LANGUAGE: 'en', REHEARSAL_PUBLISH_TIMEOUT_SECONDS: '60',
      REHEARSAL_HOOK_BACKUP_RESTORE: 'tools/rehearsal/hooks/restore-check.sh',
      REHEARSAL_HOOKENV_RESTORE_SOURCE_DB: DB, REHEARSAL_HOOKENV_PGHOST: process.env.PGHOST ?? '', REHEARSAL_HOOKENV_PGPORT: process.env.PGPORT ?? '',
      REHEARSAL_HOOKENV_PGUSER: process.env.PGUSER ?? '', ...(process.env.PGPASSWORD ? { REHEARSAL_HOOKENV_PGPASSWORD: process.env.PGPASSWORD } : {}),
      REHEARSAL_K6: process.env.REHEARSAL_K6 ?? 'k6', REHEARSAL_LOAD_SCRIPT: 'tools/rehearsal/test/load-smoke.js', REHEARSAL_LOAD_TOKENS: join(loadDir, 'tokens.json'),
      REHEARSAL_LOAD_ARGS: '-e DURATION=10s -e RATE=10',
    };
    const code = await main(['--out', out, ...rehearsalArgs], env);
    process.stdout.write(`(service logs: ${logDir})\n`);
    return code;
  } finally {
    for (const c of cleanups.reverse()) { try { await c(); } catch (e) { process.stderr.write(`cleanup: ${(e as Error).message}\n`); } }
  }
}

run().then((c) => { process.exitCode = c; }, (e) => { process.stderr.write(`local stack: ${e instanceof Error ? e.stack : String(e)}\n`); process.exitCode = 1; });
