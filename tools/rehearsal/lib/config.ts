// The rehearsal's settings, from the environment only: addresses,
// synthetic users' credentials and hooks belong to the environment being
// rehearsed and never to the repository.

export const ROLES = ['author', 'reviewer', 'publisher', 'staff', 'foreign'] as const;
export type Role = typeof ROLES[number];

export interface OidcSettings { issuer: string; clientId: string; redirectUri: string; audience?: string }

export interface Config {
  environment: string;
  /** The data plane API's origin (https://api.example); routes are under /api/v1, health under /health. */
  apiUrl: string;
  /** Each region's control-plane API origin. */
  controlApiUrls: string[];
  /** The web applications' origins. */
  webUrls: string[];
  allowHttp: boolean;
  signIn: 'token' | 'oidc-form';
  customerOidc: OidcSettings | null;
  staffOidc: OidcSettings | null;
  /** Per role: a token (sign-in "token"), or user name, password and TOTP secret (sign-in "oidc-form"). */
  /** A control-plane route the staff user may read (default: the deployments list). */
  staffProbe: string;
  users: Partial<Record<Role, { token?: string; username?: string; password?: string; totpSecret?: string }>>;
  /** The foreign user's home region, as the data plane must name it (Thyron-Home-Region). */
  foreignHomeRegion: string | null;
  publishing: {
    workspaceId: string | null; organisationId: string | null; accountId: string | null; language: string | null;
    contentType: string;
    /** published: wait for the receipt (a platform simulator or a test account answers); queued: the environment has none. */
    expect: 'published' | 'queued';
    timeoutSeconds: number;
  };
  hooks: { backupRestore: string | null; controlPlaneFailover: string | null; exitDeletion: string | null; timeoutSeconds: number };
  load: { k6: string; script: string; tokens: string | null; baseUrl: string | null; args: string[] };
}

export class ConfigError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function list(v: string | undefined): string[] {
  return (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
}

function origin(name: string, v: string, allowHttp: boolean): string {
  let u: URL;
  try { u = new URL(v); } catch { throw new ConfigError(`${name} is not a URL`); }
  if (u.username || u.password) throw new ConfigError(`${name} must not carry credentials`);
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) throw new ConfigError(`${name} must use https (REHEARSAL_ALLOW_HTTP=1 for a local stack only)`);
  if (u.pathname !== '/' || u.search) throw new ConfigError(`${name} must be an origin (scheme, host and port), not ${u.pathname}`);
  return u.origin;
}

function oidc(env: NodeJS.ProcessEnv, prefix: string, allowHttp: boolean): OidcSettings | null {
  const issuer = env[`${prefix}_ISSUER`];
  if (!issuer) return null;
  const u = new URL(issuer);
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) throw new ConfigError(`${prefix}_ISSUER must use https`);
  const clientId = env[`${prefix}_CLIENT_ID`];
  const redirectUri = env[`${prefix}_REDIRECT_URI`];
  if (!clientId || !redirectUri) throw new ConfigError(`${prefix}_CLIENT_ID and ${prefix}_REDIRECT_URI are required with ${prefix}_ISSUER`);
  return { issuer, clientId, redirectUri, audience: env[`${prefix}_AUDIENCE`] || undefined };
}

function staffProbe(v: string | undefined): string {
  const p = v ?? '/api/v1/global/deployments?limit=1';
  if (!/^\/api\/v1\/global\/[A-Za-z0-9/_?=&.-]+$/.test(p)) throw new ConfigError('REHEARSAL_STAFF_PROBE must be a path under /api/v1/global/');
  return p;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const allowHttp = env.REHEARSAL_ALLOW_HTTP === '1';
  if (!env.REHEARSAL_API_URL) throw new ConfigError('REHEARSAL_API_URL is required: the data plane API of the environment');
  const signIn = (env.REHEARSAL_SIGN_IN ?? 'token') as Config['signIn'];
  if (signIn !== 'token' && signIn !== 'oidc-form') throw new ConfigError('REHEARSAL_SIGN_IN must be token or oidc-form');
  const users: Config['users'] = {};
  for (const r of ROLES) {
    const k = `REHEARSAL_${r.toUpperCase()}`;
    const u = { token: env[`${k}_TOKEN`] || undefined, username: env[`${k}_USERNAME`] || undefined, password: env[`${k}_PASSWORD`] || undefined,
      totpSecret: env[`${k}_TOTP_SECRET`] || undefined };
    if (u.token || u.username) users[r] = u;
  }
  const expect = (env.REHEARSAL_PUBLISH_EXPECT ?? 'published') as 'published' | 'queued';
  if (expect !== 'published' && expect !== 'queued') throw new ConfigError('REHEARSAL_PUBLISH_EXPECT must be published or queued');
  const ids = { workspaceId: env.REHEARSAL_WORKSPACE_ID ?? null, organisationId: env.REHEARSAL_ORGANISATION_ID ?? null, accountId: env.REHEARSAL_ACCOUNT_ID ?? null };
  for (const [k, v] of Object.entries(ids)) if (v !== null && !UUID.test(v)) throw new ConfigError(`${k} must be a UUID`);
  const lang = env.REHEARSAL_CONTENT_LANGUAGE ?? null;
  if (lang !== null && !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(lang)) throw new ConfigError('REHEARSAL_CONTENT_LANGUAGE must be a language tag');
  const num = (name: string, def: number, max: number) => {
    const v = env[name];
    if (v === undefined) return def;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > max) throw new ConfigError(`${name} must be a whole number from 1 to ${max}`);
    return n;
  };
  const region = env.REHEARSAL_FOREIGN_HOME_REGION ?? null;
  if (region !== null && !/^[a-z0-9][a-z0-9-]{1,40}$/.test(region)) throw new ConfigError('REHEARSAL_FOREIGN_HOME_REGION must be a region code');
  return {
    environment: env.REHEARSAL_ENVIRONMENT || 'unnamed environment',
    apiUrl: origin('REHEARSAL_API_URL', env.REHEARSAL_API_URL, allowHttp),
    controlApiUrls: list(env.REHEARSAL_CONTROL_API_URLS).map((u, i) => origin(`REHEARSAL_CONTROL_API_URLS[${i}]`, u, allowHttp)),
    webUrls: list(env.REHEARSAL_WEB_URLS).map((u, i) => origin(`REHEARSAL_WEB_URLS[${i}]`, u, allowHttp)),
    allowHttp,
    signIn,
    customerOidc: oidc(env, 'REHEARSAL_OIDC', allowHttp),
    staffOidc: oidc(env, 'REHEARSAL_STAFF_OIDC', allowHttp),
    users,
    staffProbe: staffProbe(env.REHEARSAL_STAFF_PROBE),
    foreignHomeRegion: region,
    publishing: { ...ids, language: lang, contentType: env.REHEARSAL_CONTENT_TYPE ?? 'public_announcement', expect,
      timeoutSeconds: num('REHEARSAL_PUBLISH_TIMEOUT_SECONDS', 180, 3600) },
    hooks: { backupRestore: env.REHEARSAL_HOOK_BACKUP_RESTORE || null, controlPlaneFailover: env.REHEARSAL_HOOK_CONTROL_PLANE_FAILOVER || null,
      exitDeletion: env.REHEARSAL_HOOK_EXIT_DELETION || null, timeoutSeconds: num('REHEARSAL_HOOK_TIMEOUT_SECONDS', 7200, 86400) },
    load: { k6: env.REHEARSAL_K6 || 'k6', script: env.REHEARSAL_LOAD_SCRIPT || 'tests/load/multi-country.js', tokens: env.REHEARSAL_LOAD_TOKENS || null,
      baseUrl: env.REHEARSAL_LOAD_BASE_URL ? origin('REHEARSAL_LOAD_BASE_URL', env.REHEARSAL_LOAD_BASE_URL, allowHttp) : null,
      args: (env.REHEARSAL_LOAD_ARGS ?? '').split(/\s+/).filter(Boolean) },
  };
}

/** Every secret value in the settings, for the report's redaction. */
export function secretsOf(c: Config): string[] {
  return Object.values(c.users).flatMap((u) => [u?.token, u?.password, u?.totpSecret]).filter((v): v is string => typeof v === 'string');
}
