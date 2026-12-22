import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The staff side of the stack (THYRON_E2E_STAFF=1), for the staff console
 * (apps/global-admin). core-api runs its global control plane only with all
 * four PLATFORM_* settings (ADR-0025): a second development sign-in provider
 * stands in for THYRON's own staff identity provider (its own issuer and the
 * audience thyron-global-admin), and a separate staff database login
 * (tests/e2e/fixtures/staff/staff.sql) is used for staff transactions. The
 * app under test then signs in at the staff provider.
 */
export const STAFF_CLIENT_ID = 'thyron-e2e-global-admin';
export const STAFF_AUDIENCE = 'thyron-global-admin';
const STAFF_LOGIN = { user: 'thyron_e2e_staff', password: 'e2e-local-only' };

export function staffEnabled(): boolean {
  return process.env.THYRON_E2E_STAFF === '1';
}

export interface StaffSide {
  /** Extra settings for core-api. */
  apiEnv: Record<string, string>;
  /** The app's runtime configuration: the staff provider instead of the customer one. */
  appConfig: { issuer: string; clientId: string; audience: string };
  issuer: string;
  close(): Promise<void>;
}

function loginUrl(database: string, login: { user: string; password: string }): string {
  const host = process.env.PGHOST ?? '127.0.0.1';
  const port = process.env.PGPORT ?? '5432';
  const auth = `${login.user}:${login.password}`;
  return host.startsWith('/')
    ? `postgres://${auth}@localhost:${port}/${database}?host=${encodeURIComponent(host)}`
    : `postgres://${auth}@${host}:${port}/${database}`;
}

/** Loads the staff fixtures and starts the staff sign-in provider, with the app's callback registered. */
export async function startStaffSide(opts: { repo: string; database: string; appOrigin: string }): Promise<StaffSide> {
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', opts.database, '-f', join(opts.repo, 'tests/e2e/fixtures/staff/staff.sql')],
    { stdio: ['ignore', 'ignore', 'pipe'] });
  const devIdp = await import(pathToFileURL(join(opts.repo, 'tools/dev-idp/src/idp.mjs')).href);
  const users = JSON.parse(readFileSync(join(opts.repo, 'tools/dev-idp/staff-users.json'), 'utf8')).users;
  const idp = await devIdp.startDevIdp({
    users, audience: STAFF_AUDIENCE, env: { ...process.env, THYRON_DEV_IDP: '1' },
    clients: [{ client_id: STAFF_CLIENT_ID, redirect_uris: [`${opts.appOrigin}/auth/callback`], post_logout_redirect_uris: [`${opts.appOrigin}/`] }],
  });
  return {
    apiEnv: {
      PLATFORM_OIDC_ISSUER: idp.issuer, PLATFORM_OIDC_JWKS_URI: idp.jwksUri, PLATFORM_OIDC_AUDIENCE: STAFF_AUDIENCE,
      PLATFORM_DATABASE_URL: loginUrl(opts.database, STAFF_LOGIN),
    },
    appConfig: { issuer: idp.issuer, clientId: STAFF_CLIENT_ID, audience: STAFF_AUDIENCE },
    issuer: idp.issuer,
    close: () => idp.close(),
  };
}
