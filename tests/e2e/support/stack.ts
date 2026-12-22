import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { chmodSync, closeSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startStaffSide, staffEnabled } from './staff';
import { startStaticServer } from './static-server';

/**
 * The end-to-end stack: a fresh PostgreSQL database with every migration and
 * the shared test fixtures, the development sign-in provider, core-api (the
 * built service, as deployed) and a static server for the app under test.
 * Every server listens on 127.0.0.1 only.
 *
 * Environment:
 *   PGHOST, PGPORT, PGUSER, PGPASSWORD  a PostgreSQL 16 superuser (as for database/scripts/reset-db.sh)
 *   THYRON_E2E_DB         database to create (default thyron_e2e; must start with thyron_e2e)
 *   THYRON_E2E_KEEP_DB=1  keep the database after the run
 *   THYRON_E2E_APP_DIR    built app to serve (default tests/e2e/fixtures/placeholder)
 *   THYRON_E2E_WEB_SERVER nginx (infra/web, as deployed) or node (a mirror of it); default nginx when installed
 *   THYRON_E2E_STAFF=1    also run the global control plane, and sign the app in at a staff provider (support/staff.ts)
 */
export const REPO = resolve(__dirname, '../../..');
export const CLIENT_ID = 'thyron-e2e';
export const AUDIENCE = 'thyron-api';
const APP_LOGIN = { user: 'thyron_e2e_app', password: 'e2e-local-only' };

export interface StackInfo {
  appUrl: string;
  apiUrl: string;
  issuer: string;
  database: string;
  webServer: 'nginx' | 'node';
  logDir: string;
}

export interface Stack extends StackInfo {
  close(): Promise<void>;
}

function databaseName(): string {
  const db = process.env.THYRON_E2E_DB ?? 'thyron_e2e';
  if (!/^thyron_e2e[a-z0-9_]{0,40}$/.test(db)) throw new Error('THYRON_E2E_DB must start with thyron_e2e (the suite drops and recreates it)');
  return db;
}

function psql(database: string, sql: string) {
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', database], { input: sql, stdio: ['pipe', 'ignore', 'pipe'] });
}

async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });
}

function databaseUrl(database: string): string {
  const host = process.env.PGHOST ?? '127.0.0.1';
  const port = process.env.PGPORT ?? '5432';
  const auth = `${APP_LOGIN.user}:${APP_LOGIN.password}`;
  // A socket directory goes in the query string (node-postgres reads ?host=).
  return host.startsWith('/')
    ? `postgres://${auth}@localhost:${port}/${database}?host=${encodeURIComponent(host)}`
    : `postgres://${auth}@${host}:${port}/${database}`;
}

async function waitFor(url: string, child: ChildProcess, what: string, timeoutMs = 30_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`${what} exited with code ${child.exitCode} (see the log in test-results/e2e-logs)`);
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${what} did not become ready at ${url}`);
}

function stopChild(child: ChildProcess | null, signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((res) => {
    const t = setTimeout(() => { child.kill('SIGKILL'); }, 10_000);
    child.once('exit', () => { clearTimeout(t); res(); });
    child.kill(signal);
  });
}

function haveNginx(): boolean {
  try {
    execFileSync('sh', ['-c', 'command -v nginx && command -v envsubst'], { stdio: 'ignore' });
    return true;
  } catch { return false; }
}

export async function startStack(): Promise<Stack> {
  const database = databaseName();
  const logDir = join(REPO, 'tests/e2e/test-results/e2e-logs');
  mkdirSync(logDir, { recursive: true });
  const cleanups: (() => Promise<void> | void)[] = [];
  const close = async () => {
    for (const c of cleanups.reverse()) {
      try { await c(); } catch (e) { process.stderr.write(`e2e teardown: ${e instanceof Error ? e.message : String(e)}\n`); }
    }
  };

  try {
    // 1. Database: every migration, the shared fixtures, and a login that is a member of thyron_app (as in production).
    execFileSync(join(REPO, 'database/scripts/reset-db.sh'), [database, '--fixtures'], { stdio: ['ignore', 'ignore', 'pipe'] });
    cleanups.push(() => {
      if (process.env.THYRON_E2E_KEEP_DB === '1') return;
      psql('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${database}' AND pid <> pg_backend_pid();
        DROP DATABASE IF EXISTS "${database}";`);
    });
    psql(database, `DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_LOGIN.user}') THEN
        CREATE ROLE ${APP_LOGIN.user} LOGIN PASSWORD '${APP_LOGIN.password}' IN ROLE thyron_app;
      END IF;
    END $$;`);

    const appPort = await freePort();
    const appOrigin = `http://127.0.0.1:${appPort}`;

    // 2. Development sign-in provider, in this process, with the app's callback registered.
    const devIdp = await import(pathToFileURL(join(REPO, 'tools/dev-idp/src/idp.mjs')).href);
    const users = JSON.parse(readFileSync(join(REPO, 'tools/dev-idp/users.json'), 'utf8')).users;
    const idp = await devIdp.startDevIdp({
      users, audience: AUDIENCE, env: { ...process.env, THYRON_DEV_IDP: '1' },
      clients: [{ client_id: CLIENT_ID, redirect_uris: [`${appOrigin}/auth/callback`], post_logout_redirect_uris: [`${appOrigin}/`] }],
    });
    cleanups.push(() => idp.close());
    const staff = staffEnabled() ? await startStaffSide({ repo: REPO, database, appOrigin }) : null;
    if (staff) cleanups.push(() => staff.close());

    // 3. core-api, built (dist), with only the settings it needs (never this process's whole environment).
    const main = join(REPO, 'services/core-api/dist/main.js');
    if (!existsSync(main)) execFileSync('npm', ['run', 'build', '-w', '@thyron/core-api'], { cwd: REPO, stdio: 'inherit' });
    const apiPort = await freePort();
    const apiUrl = `http://127.0.0.1:${apiPort}`;
    const apiLog = createWriteStream(join(logDir, 'core-api.log'));
    const api = spawn(process.execPath, [main], {
      cwd: join(REPO, 'services/core-api'),
      env: {
        PATH: process.env.PATH ?? '', NODE_ENV: 'test', PORT: String(apiPort), LOG_LEVEL: 'warn',
        DATABASE_URL: databaseUrl(database), OIDC_ISSUER: idp.issuer, OIDC_JWKS_URI: idp.jwksUri, OIDC_AUDIENCE: AUDIENCE,
        OIDC_ALGORITHMS: 'RS256', REQUIRE_MFA: 'true', CREDENTIAL_VAULT: 'memory', AI_PROVIDER: 'none',
        WEB_ALLOWED_ORIGINS: appOrigin, ...staff?.apiEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    api.stdout!.pipe(apiLog);
    api.stderr!.pipe(apiLog);
    cleanups.push(() => stopChild(api));
    await waitFor(`${apiUrl}/health/ready`, api, 'core-api');

    // 4. The app under test, with its per-deployment runtime configuration.
    const root = resolve(process.env.THYRON_E2E_APP_DIR ?? join(REPO, 'tests/e2e/fixtures/placeholder'));
    if (!existsSync(join(root, 'index.html'))) throw new Error(`no index.html in ${root}`);
    const config = { apiBaseUrl: `${apiUrl}/api/v1`, issuer: idp.issuer, clientId: CLIENT_ID, audience: AUDIENCE, ...staff?.appConfig };
    const choice = process.env.THYRON_E2E_WEB_SERVER ?? (haveNginx() ? 'nginx' : 'node');
    let webServer: 'nginx' | 'node';
    if (choice === 'nginx') {
      webServer = 'nginx';
      const runtime = mkdtempSync(join(tmpdir(), 'thyron-e2e-web-'));
      chmodSync(runtime, 0o755);
      cleanups.push(() => rmSync(runtime, { recursive: true, force: true }));
      // nginx writes its logs to /dev/stdout, which must be a file or pipe (not the socket Node uses for 'pipe').
      const webLog = openSync(join(logDir, 'web.log'), 'w');
      const web = spawn('sh', [join(REPO, 'infra/web/start.sh')], {
        env: {
          PATH: process.env.PATH ?? '', THYRON_RUNTIME_DIR: runtime, THYRON_WEB_ROOT: root, THYRON_WEB_TEMPLATES: join(REPO, 'infra/web'),
          THYRON_WEB_PORT: String(appPort), THYRON_API_BASE_URL: config.apiBaseUrl, THYRON_OIDC_ISSUER: config.issuer,
          THYRON_OIDC_CLIENT_ID: config.clientId, THYRON_OIDC_AUDIENCE: config.audience,
        },
        stdio: ['ignore', webLog, webLog],
      });
      closeSync(webLog);
      cleanups.push(() => stopChild(web, 'SIGQUIT'));
      await waitFor(`${appOrigin}/healthz`, web, 'the web server (nginx)');
    } else if (choice === 'node') {
      webServer = 'node';
      const web = await startStaticServer({ root, port: appPort, config, connectOrigins: [apiUrl, config.issuer] });
      cleanups.push(() => web.close());
    } else {
      throw new Error('THYRON_E2E_WEB_SERVER must be nginx or node');
    }

    return { appUrl: appOrigin, apiUrl, issuer: config.issuer, database, webServer, logDir, close };
  } catch (e) {
    await close();
    throw e;
  }
}
