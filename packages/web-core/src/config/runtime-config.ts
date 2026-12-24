/**
 * The runtime configuration of a THYRON web application. It is served next
 * to the application (for example `/runtime-config.json`) by the deployment,
 * so one build runs for any country, customer and identity provider: nothing
 * of the kind is compiled in.
 */
export interface RuntimeConfig {
  /** OIDC issuer of the identity provider (customer or THYRON staff). */
  issuer: string;
  /** OIDC client id of this application (a public client). */
  clientId: string;
  /** Audience of the API access token, if the identity provider needs one in the request. */
  audience?: string;
  /** The API base URL, ending in `/api/v1`. */
  apiBaseUrl: string;
  /** Where the identity provider returns after sign-in. Defaults to `<origin>/auth/callback`. */
  redirectUri?: string;
  /** Where the identity provider returns after sign-out. Defaults to the origin. */
  postLogoutRedirectUri?: string;
  /** Scopes; `openid` is always included. */
  scopes?: string[];
  /** `acr_values` asked for at sign-in, when the identity provider expresses multi-factor sign-in that way. */
  mfaAcrValues?: string;
  /**
   * Whether this application sends its anonymous page-speed beacon (M22,
   * specification 20 §15.2). Off unless the national environment switched
   * it on (THYRON_RUM_ENABLED of the web image).
   */
  rum?: boolean;
}

export class RuntimeConfigError extends Error {
  override readonly name = 'RuntimeConfigError';
  constructor(readonly problems: string[]) {
    super(`Runtime configuration is not valid: ${problems.join('; ')}`);
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Whether a URL is plain http on this machine (development and tests only; see parseRuntimeConfig). */
export function isLoopbackHttp(u: URL): boolean {
  return u.protocol === 'http:' && LOOPBACK.has(u.hostname);
}

function checkUrl(name: string, v: unknown, problems: string[]): string | undefined {
  if (typeof v !== 'string' || v.length === 0) {
    problems.push(`${name} is required`);
    return undefined;
  }
  let u: URL;
  try { u = new URL(v); } catch { problems.push(`${name} is not a URL`); return undefined; }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) problems.push(`${name} must use https (http only on a loopback host)`);
  if (u.username || u.password) problems.push(`${name} must not carry credentials`);
  return v;
}

/** Checks a parsed configuration object and returns it typed, or throws listing every problem. */
export function parseRuntimeConfig(input: unknown): RuntimeConfig {
  const problems: string[] = [];
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const issuer = checkUrl('issuer', o.issuer, problems);
  const apiBaseUrl = checkUrl('apiBaseUrl', o.apiBaseUrl, problems);
  if (typeof o.clientId !== 'string' || o.clientId.length === 0) problems.push('clientId is required');
  for (const k of ['redirectUri', 'postLogoutRedirectUri'] as const) if (o[k] !== undefined) checkUrl(k, o[k], problems);
  if (o.audience !== undefined && typeof o.audience !== 'string') problems.push('audience must be a string');
  if (o.mfaAcrValues !== undefined && typeof o.mfaAcrValues !== 'string') problems.push('mfaAcrValues must be a string');
  if (o.rum !== undefined && typeof o.rum !== 'boolean') problems.push('rum must be true or false');
  if (o.scopes !== undefined && !(Array.isArray(o.scopes) && o.scopes.every((s) => typeof s === 'string' && /^[\x21\x23-\x5B\x5D-\x7E]+$/.test(s)))) {
    problems.push('scopes must be a list of scope tokens');
  }
  for (const k of Object.keys(o)) {
    if (/secret|password|private/i.test(k)) problems.push(`${k} must not be in a browser configuration (public client)`);
  }
  if (problems.length) throw new RuntimeConfigError(problems);
  const cfg: RuntimeConfig = { issuer: issuer!, clientId: o.clientId as string, apiBaseUrl: apiBaseUrl! };
  if (typeof o.audience === 'string') cfg.audience = o.audience;
  if (typeof o.redirectUri === 'string') cfg.redirectUri = o.redirectUri;
  if (typeof o.postLogoutRedirectUri === 'string') cfg.postLogoutRedirectUri = o.postLogoutRedirectUri;
  if (Array.isArray(o.scopes)) cfg.scopes = o.scopes as string[];
  if (typeof o.mfaAcrValues === 'string') cfg.mfaAcrValues = o.mfaAcrValues;
  if (o.rum === true) cfg.rum = true;
  return cfg;
}

/** Where the deployment serves the runtime configuration, next to the application. */
export const RUNTIME_CONFIG_PATH = '/config.json';

/** Loads and checks the runtime configuration served with the application. */
export async function loadRuntimeConfig(url: string = RUNTIME_CONFIG_PATH, fetchImpl: typeof fetch = (...a) => globalThis.fetch(...a)): Promise<RuntimeConfig> {
  const res = await fetchImpl(url, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
  if (!res.ok) throw new RuntimeConfigError([`${url} answered ${res.status}`]);
  return parseRuntimeConfig(await res.json());
}
