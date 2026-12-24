import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { createLogger } from '@thyron/observability';
import type { EmailAdapter } from '../../src/notifications/notifications';
import type { AppDeps } from '../../src/app.module';
import { exportJWK, generateKeyPair, SignJWT, type KeyLike } from 'jose';
import { Client, Pool } from 'pg';
import { createApp } from '../../src/app';
import { staffVerifierConfig, TokenVerifier } from '../../src/auth/token-verifier';
import { loadConfig } from '../../src/config/config';
import { ConnectorRegistry } from '../../src/accounts/connectors';
import { MemoryVault, type CredentialVault } from '../../src/accounts/vault';
import type { LlmProvider, ProviderChain } from '../../src/ai/gateway';
import type { AiChainResolver } from '../../src/ai/chain-resolver';

/**
 * Integration harness: a fresh database with every migration and the shared
 * fixtures, a login role that is a member of thyron_app (as in production),
 * a local identity provider serving a JWKS, and the real Nest application.
 * Connection settings come from the libpq variables (PGHOST, PGPORT, PGUSER,
 * PGPASSWORD) of a superuser, as for database/tests/run.sh.
 */
export const DB = process.env.THYRON_API_TEST_DB ?? 'thyron_api_test';
export const T_A = 'a0000000-0000-0000-0000-000000000000';
export const T_B = 'b0000000-0000-0000-0000-000000000000';
export const W_A1 = 'a0000000-0000-0000-0000-00000000a001';
export const W_A2 = 'a0000000-0000-0000-0000-00000000a002';
export const W_B1 = 'b0000000-0000-0000-0000-00000000b001';
export const T_P = 'c4000000-0000-0000-0000-000000000000';

const LOGIN_ROLE = 'thyron_api_it';
export const LOGIN_PASSWORD = 'integration-only';
const STAFF_LOGIN_ROLE = 'thyron_staff_it';
export const WORKER_LOGIN_ROLE = 'thyron_worker_it';
const PARTNER_EXPIRY_LOGIN_ROLE = 'thyron_partner_expiry_it';
const COMMERCIAL_LIFECYCLE_LOGIN_ROLE = 'thyron_commercial_lifecycle_it';
export const RELAY_LOGIN_ROLE = 'thyron_relay_it';

const EXTRA_FIXTURES = `
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-0000000000a0', 'idp|owner-a',   'owner@a.test',   'Owner A'),
  ('11111111-0000-0000-0000-0000000000a9', 'idp|auditor-a', 'auditor@a.test', 'Auditor A'),
  ('44444444-0000-0000-0000-000000000001', 'idp|multi',     'multi@ab.test',  'Multi-tenant user');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('${T_A}', '11111111-0000-0000-0000-0000000000a0', NULL, 'tenant_owner'),
  ('${T_A}', '11111111-0000-0000-0000-0000000000a9', NULL, 'auditor'),
  ('${T_A}', '44444444-0000-0000-0000-000000000001', '${W_A1}', 'analyst'),
  ('${T_B}', '44444444-0000-0000-0000-000000000001', '${W_B1}', 'content_creator');
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${LOGIN_ROLE}') THEN
    CREATE ROLE ${LOGIN_ROLE} LOGIN PASSWORD '${LOGIN_PASSWORD}' IN ROLE thyron_app;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${WORKER_LOGIN_ROLE}') THEN
    CREATE ROLE ${WORKER_LOGIN_ROLE} LOGIN PASSWORD '${LOGIN_PASSWORD}' IN ROLE thyron_worker;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${PARTNER_EXPIRY_LOGIN_ROLE}') THEN
    CREATE ROLE ${PARTNER_EXPIRY_LOGIN_ROLE} LOGIN PASSWORD '${LOGIN_PASSWORD}' IN ROLE thyron_partner_expiry;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${COMMERCIAL_LIFECYCLE_LOGIN_ROLE}') THEN
    CREATE ROLE ${COMMERCIAL_LIFECYCLE_LOGIN_ROLE} LOGIN PASSWORD '${LOGIN_PASSWORD}' IN ROLE thyron_commercial_lifecycle;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${RELAY_LOGIN_ROLE}') THEN
    CREATE ROLE ${RELAY_LOGIN_ROLE} LOGIN PASSWORD '${LOGIN_PASSWORD}' IN ROLE thyron_relay;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${STAFF_LOGIN_ROLE}') THEN
    CREATE ROLE ${STAFF_LOGIN_ROLE} LOGIN NOINHERIT PASSWORD '${LOGIN_PASSWORD}';
  END IF;
END $$;
-- As in production: no privileges of its own; each transaction takes one of the two roles (SET LOCAL ROLE).
ALTER ROLE ${STAFF_LOGIN_ROLE} NOINHERIT;
GRANT thyron_platform_admin, thyron_national_admin, thyron_commercial_admin TO ${STAFF_LOGIN_ROLE} WITH INHERIT FALSE, SET TRUE;
GRANT thyron_partner_portal TO ${STAFF_LOGIN_ROLE} WITH INHERIT FALSE, SET TRUE;
-- THYRON staff (global control plane, M2) and a vetted political organisation for the add-on switch.
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000000001', 'staff|admin',    'Staff Admin',    'human',   'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000000002', 'staff|operator', 'Staff Operator', 'human',   'platform_operator',    'active'),
  ('99999999-0000-0000-0000-000000000003', 'staff|reporter', 'Reporter eu-1',  'service', 'deployment_reporter',  'active'),
  ('99999999-0000-0000-0000-000000000004', 'staff|former',   'Former Staff',   'human',   'platform_super_admin', 'revoked');
INSERT INTO organisation.tenants (id, national_environment_id, tenant_type, edition, legal_name, status, vetting_level, vetted_by, vetted_at) VALUES
  ('${T_P}', 'e0000000-0000-0000-0000-000000000001', 'political_organisation', 'institutional', 'Party P', 'onboarding', 'enhanced', 'Compliance and legal', now());
`;

export interface Harness {
  app: Awaited<ReturnType<typeof createApp>>;
  logs: string[];
  issued: string[];
  admin: Client;
  token(sub: string, extra?: Record<string, unknown>, opts?: { expiresAt?: number; amr?: string[] }): Promise<string>;
  /** A token from THYRON's own (staff) identity provider. */
  staffToken(sub: string, opts?: { amr?: string[] | null; claims?: Record<string, unknown> }): Promise<string>;
  close(): Promise<void>;
}

export interface HarnessOptions {
  staff?: boolean;
  /** Extra configuration (for example OAUTH_REDIRECT_URIS). */
  env?: Record<string, string>;
  vault?: CredentialVault;
  connectors?: ConnectorRegistry;
  /** An LLM provider: starts the AI worker with its own thyron_worker login. */
  llm?: LlmProvider | ProviderChain | AiChainResolver;
  /** Gives the workers their thyron_worker login without an LLM provider (the publishing worker, M8). */
  worker?: boolean;
  /** Gives the partner-expiry check its own thyron_partner_expiry login (the control plane's, M16). */
  partnerExpiry?: boolean;
  /** Gives the contract-lifecycle check its own thyron_commercial_lifecycle login (the control plane's, M18). */
  commercialLifecycle?: boolean;
  /** Gives the outbox relay its own thyron_relay login (M18). */
  relay?: boolean;
  /** A notification e-mail adapter (M18). */
  emailAdapter?: EmailAdapter;
  /** Further dependencies (M21: identity broker, push sender, webhook transport, partner verifier). */
  deps?: Partial<AppDeps>;
}

export async function startHarness(opts: HarnessOptions = {}): Promise<Harness> {
  execFileSync(join(__dirname, '../../../../database/scripts/reset-db.sh'), [DB, '--fixtures'], { stdio: 'pipe' });
  const admin = new Client({ database: DB });
  await admin.connect();
  await admin.query(EXTRA_FIXTURES);

  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'it-1', alg: 'RS256', use: 'sig' };
  const staffKeys = await generateKeyPair('RS256');
  const staffJwk = { ...(await exportJWK(staffKeys.publicKey)), kid: 'staff-1', alg: 'RS256', use: 'sig' };
  const idp: Server = createServer((req, res) => {
    if (req.url === '/jwks') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ keys: [jwk] })); return; }
    if (req.url === '/staff/jwks') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ keys: [staffJwk] })); return; }
    res.statusCode = 404; res.end();
  });
  await new Promise<void>((r) => idp.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;

  const config = loadConfig({
    NODE_ENV: 'test', DATABASE_URL: 'postgres://placeholder/thyron', OIDC_ISSUER: `${base}/`, OIDC_AUDIENCE: 'thyron-api',
    OIDC_JWKS_URI: `${base}/jwks`, OIDC_ALGORITHMS: 'RS256', LOG_LEVEL: 'info', REQUIRE_MFA: 'true',
    ...(opts.staff ? { PLATFORM_OIDC_ISSUER: `${base}/staff/`, PLATFORM_OIDC_AUDIENCE: 'thyron-global-admin',
      PLATFORM_OIDC_JWKS_URI: `${base}/staff/jwks`, PLATFORM_DATABASE_URL: 'postgres://placeholder/thyron' } : {}),
    ...opts.env,
  });
  const logs: string[] = [];
  const logger = createLogger({ service: 'core-api', level: 'info', destination: new Writable({ write(c, _e, cb) { logs.push(c.toString()); cb(); } }) });
  const pool = new Pool({ host: process.env.PGHOST, port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
    database: DB, user: LOGIN_ROLE, password: LOGIN_PASSWORD, max: 5 });
  const staffPool = opts.staff ? new Pool({ host: process.env.PGHOST, port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
    database: DB, user: STAFF_LOGIN_ROLE, password: LOGIN_PASSWORD, max: 3 }) : null;
  const workerPool = opts.llm || opts.worker ? new Pool({ host: process.env.PGHOST, port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
    database: DB, user: WORKER_LOGIN_ROLE, password: LOGIN_PASSWORD, max: 3 }) : null;
  const partnerExpiryPool = opts.partnerExpiry ? new Pool({ host: process.env.PGHOST, port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
    database: DB, user: PARTNER_EXPIRY_LOGIN_ROLE, password: LOGIN_PASSWORD, max: 1 }) : null;
  const commercialLifecyclePool = opts.commercialLifecycle ? new Pool({ host: process.env.PGHOST, port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
    database: DB, user: COMMERCIAL_LIFECYCLE_LOGIN_ROLE, password: LOGIN_PASSWORD, max: 1 }) : null;
  const relayPool = opts.relay ? new Pool({ host: process.env.PGHOST, port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
    database: DB, user: RELAY_LOGIN_ROLE, password: LOGIN_PASSWORD, max: 2 }) : null;
  const app = await createApp({ config, logger, pool, verifier: new TokenVerifier(config), workerPool, partnerExpiryPool, commercialLifecyclePool, relayPool,
    emailAdapter: opts.emailAdapter ?? null, llm: opts.llm ?? null,
    staffPool, staffVerifier: opts.staff ? new TokenVerifier(staffVerifierConfig(config)) : null,
    vault: opts.vault ?? new MemoryVault(), connectors: opts.connectors ?? new ConnectorRegistry(new Map()), ...opts.deps });
  await app.init();

  const issued: string[] = [];
  return {
    app, logs, issued, admin,
    async token(sub, extra = {}, opts = {}) {
      const jwt = new SignJWT({ amr: opts.amr ?? ['pwd', 'otp'], auth_time: Math.floor(Date.now() / 1000), ...extra })
        .setProtectedHeader({ alg: 'RS256', kid: 'it-1' }).setSubject(sub).setIssuer(`${base}/`).setAudience('thyron-api')
        .setIssuedAt(opts.expiresAt ? opts.expiresAt - 600 : undefined)
        .setExpirationTime(opts.expiresAt ?? '5m');
      const t = await jwt.sign(privateKey as KeyLike);
      issued.push(t);
      return t;
    },
    async staffToken(sub, o = {}) {
      const claims = { ...(o.amr === null ? {} : { amr: o.amr ?? ['pwd', 'hwk'] }), ...o.claims };
      const t = await new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'staff-1' }).setSubject(sub)
        .setIssuer(`${base}/staff/`).setAudience('thyron-global-admin').setIssuedAt().setExpirationTime('5m')
        .sign(staffKeys.privateKey as KeyLike);
      issued.push(t);
      return t;
    },
    async close() {
      await app.close();
      await admin.end();
      await new Promise((r) => idp.close(r));
    },
  };
}
