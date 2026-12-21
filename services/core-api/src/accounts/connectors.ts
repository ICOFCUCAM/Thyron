import { createHash, randomBytes } from 'node:crypto';
import { ApiProblem } from '../http/problem';

/**
 * Platform connectors (specification 04 §6–7). Each platform has its own
 * connector, configured from its official developer registration; nothing is
 * scraped and no platform rule is bypassed. M5 implements the account half of
 * the interface (authorisation, refresh, profile, health, disconnection);
 * publishing and metrics are added with the publishing engine (M8).
 */
export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  /** Seconds from now, if the platform says. */
  expiresIn?: number;
  /** Scopes the platform actually granted. */
  scopes: string[];
}

export interface AccountProfile { externalAccountId: string; name?: string }

export type HealthResult = { status: 'healthy' | 'permission_lost' | 'unreachable'; detail: string; profile?: AccountProfile };

export interface SocialConnector {
  readonly platform: string;
  readonly defaultScopes: string[];
  authorisationUrl(a: { state: string; codeChallenge: string; redirectUri: string; scopes: string[] }): string;
  exchangeCode(a: { code: string; codeVerifier: string; redirectUri: string; requestedScopes: string[] }): Promise<TokenSet>;
  refreshAuthorisation(refreshToken: string): Promise<TokenSet>;
  /** Null when the platform has no profile endpoint configured. */
  getAccountProfile(accessToken: string): Promise<AccountProfile | null>;
  checkHealth(accessToken: string): Promise<HealthResult>;
  /** Revokes the token at the platform. Returns false when the platform has no revocation endpoint or refused. */
  disconnect(token: string): Promise<boolean>;
}

export interface OAuthConnectorConfig {
  authorizeUrl: string;
  tokenUrl: string;
  revokeUrl?: string;
  profileUrl?: string;
  /** Field of the profile response holding the platform's account id (dot path). */
  profileIdField: string;
  profileNameField?: string;
  clientId: string;
  clientSecret: string;
  defaultScopes: string[];
  /** Name of the client id parameter (TikTok uses client_key). */
  clientIdParam: string;
}

export const CONNECTORS = Symbol('CONNECTORS');

export class ConnectorRegistry {
  constructor(private readonly connectors: Map<string, SocialConnector>) {}
  get(platform: string): SocialConnector {
    const c = this.connectors.get(platform);
    if (!c) throw new ApiProblem(409, 'accounts.connector_not_configured', `No connector is configured for ${platform}`,
      'THYRON must register with the platform\'s official developer programme before accounts on it can be connected.');
    return c;
  }
  configured(): string[] { return [...this.connectors.keys()].sort(); }
}

/** PKCE (RFC 7636) S256: the verifier stays on the server, in the vault. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

const platformRefused = (what: string) => new ApiProblem(502, 'accounts.platform_refused', `The platform refused the ${what}`,
  'Check the account\'s permissions at the platform and try again.');
const platformUnreachable = () => new ApiProblem(504, 'accounts.platform_unreachable', 'The platform did not answer in time', 'Try again later.');

function pick(o: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o);
}

/**
 * OAuth 2.0 authorisation-code flow with PKCE, the client authenticated with
 * its secret at the token endpoint. Endpoints, scopes and credentials come
 * from configuration (THYRON's registration with each platform), never from
 * a request.
 */
export class OAuthConnector implements SocialConnector {
  readonly defaultScopes: string[];
  constructor(readonly platform: string, private readonly cfg: OAuthConnectorConfig,
              private readonly fetchImpl: typeof fetch = fetch, private readonly timeoutMs = 10_000) {
    this.defaultScopes = cfg.defaultScopes;
  }

  authorisationUrl(a: { state: string; codeChallenge: string; redirectUri: string; scopes: string[] }) {
    const u = new URL(this.cfg.authorizeUrl);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set(this.cfg.clientIdParam, this.cfg.clientId);
    u.searchParams.set('redirect_uri', a.redirectUri);
    u.searchParams.set('scope', a.scopes.join(' '));
    u.searchParams.set('state', a.state);
    u.searchParams.set('code_challenge', a.codeChallenge);
    u.searchParams.set('code_challenge_method', 'S256');
    return u.toString();
  }

  private async post(url: string, form: Record<string, string>): Promise<Response> {
    try {
      return await this.fetchImpl(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json',
          Authorization: `Basic ${Buffer.from(`${encodeURIComponent(this.cfg.clientId)}:${encodeURIComponent(this.cfg.clientSecret)}`).toString('base64')}` },
        body: new URLSearchParams(form).toString(),
      });
    } catch {
      throw platformUnreachable();
    }
  }

  private async tokens(r: Response, requested: string[]): Promise<TokenSet> {
    if (!r.ok) throw platformRefused('authorisation');
    const b = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (typeof b.access_token !== 'string' || b.access_token.length === 0) throw platformRefused('authorisation');
    const scope = typeof b.scope === 'string' ? b.scope.split(/[ ,]+/).filter(Boolean) : requested;
    return {
      accessToken: b.access_token,
      refreshToken: typeof b.refresh_token === 'string' ? b.refresh_token : undefined,
      expiresIn: typeof b.expires_in === 'number' && b.expires_in > 0 ? b.expires_in : undefined,
      scopes: scope,
    };
  }

  async exchangeCode(a: { code: string; codeVerifier: string; redirectUri: string; requestedScopes: string[] }) {
    const r = await this.post(this.cfg.tokenUrl, { grant_type: 'authorization_code', code: a.code, redirect_uri: a.redirectUri,
      code_verifier: a.codeVerifier, [this.cfg.clientIdParam]: this.cfg.clientId });
    return this.tokens(r, a.requestedScopes);
  }

  async refreshAuthorisation(refreshToken: string) {
    const r = await this.post(this.cfg.tokenUrl, { grant_type: 'refresh_token', refresh_token: refreshToken, [this.cfg.clientIdParam]: this.cfg.clientId });
    return this.tokens(r, this.defaultScopes);
  }

  private async profile(accessToken: string): Promise<{ status: number; profile?: AccountProfile }> {
    let r: Response;
    try {
      r = await this.fetchImpl(this.cfg.profileUrl!, { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs) });
    } catch {
      return { status: 0 };
    }
    if (!r.ok) return { status: r.status };
    const b = await r.json().catch(() => null);
    const id = pick(b, this.cfg.profileIdField);
    const name = this.cfg.profileNameField ? pick(b, this.cfg.profileNameField) : undefined;
    if (typeof id !== 'string' && typeof id !== 'number') return { status: 502 };
    return { status: 200, profile: { externalAccountId: String(id).slice(0, 200), name: typeof name === 'string' ? name.slice(0, 200) : undefined } };
  }

  async getAccountProfile(accessToken: string) {
    if (!this.cfg.profileUrl) return null;
    const p = await this.profile(accessToken);
    if (p.status === 0) throw platformUnreachable();
    if (!p.profile) throw platformRefused('profile request');
    return p.profile;
  }

  async checkHealth(accessToken: string): Promise<HealthResult> {
    if (!this.cfg.profileUrl) return { status: 'healthy', detail: 'No profile endpoint configured; the token is held and unexpired' };
    const p = await this.profile(accessToken);
    if (p.profile) return { status: 'healthy', detail: 'Profile read', profile: p.profile };
    if (p.status === 401 || p.status === 403) return { status: 'permission_lost', detail: `The platform refused the token (HTTP ${p.status})` };
    return { status: 'unreachable', detail: p.status === 0 ? 'The platform did not answer' : `The platform answered HTTP ${p.status}` };
  }

  async disconnect(token: string) {
    if (!this.cfg.revokeUrl) return false;
    try {
      const r = await this.post(this.cfg.revokeUrl, { token, [this.cfg.clientIdParam]: this.cfg.clientId });
      return r.ok;
    } catch {
      return false;
    }
  }
}

const FIELDS = ['AUTHORIZE_URL', 'TOKEN_URL', 'REVOKE_URL', 'PROFILE_URL', 'PROFILE_ID_FIELD', 'PROFILE_NAME_FIELD', 'CLIENT_ID', 'CLIENT_SECRET',
  'SCOPES', 'CLIENT_ID_PARAM'] as const;

/**
 * Reads connector settings from CONNECTOR_<PLATFORM>_<FIELD> variables, for
 * example CONNECTOR_LINKEDIN_TOKEN_URL. A platform is configured only when
 * its authorisation and token endpoints, client id and client secret are all
 * set. Errors name the setting, never a value.
 */
export function connectorsFromEnv(env: NodeJS.ProcessEnv, production: boolean, fetchImpl: typeof fetch = fetch): ConnectorRegistry {
  const byPlatform = new Map<string, Partial<Record<(typeof FIELDS)[number], string>>>();
  for (const [k, v] of Object.entries(env)) {
    const m = /^CONNECTOR_([A-Z][A-Z0-9]{0,30})_([A-Z_]+)$/.exec(k);
    if (!m || v === undefined || v === '') continue;
    const field = m[2] as (typeof FIELDS)[number];
    if (!FIELDS.includes(field)) throw new Error(`invalid configuration: ${k}: unknown connector setting`);
    const p = m[1]!.toLowerCase();
    byPlatform.set(p, { ...byPlatform.get(p), [field]: v });
  }
  const out = new Map<string, SocialConnector>();
  for (const [p, c] of byPlatform) {
    for (const req of ['AUTHORIZE_URL', 'TOKEN_URL', 'CLIENT_ID', 'CLIENT_SECRET'] as const) {
      if (!c[req]) throw new Error(`invalid configuration: CONNECTOR_${p.toUpperCase()}_${req}: required for the ${p} connector`);
    }
    for (const u of ['AUTHORIZE_URL', 'TOKEN_URL', 'REVOKE_URL', 'PROFILE_URL'] as const) {
      const v = c[u];
      if (v === undefined) continue;
      let parsed: URL;
      try { parsed = new URL(v); } catch { throw new Error(`invalid configuration: CONNECTOR_${p.toUpperCase()}_${u}: must be a URL`); }
      if (production && parsed.protocol !== 'https:') throw new Error(`invalid configuration: CONNECTOR_${p.toUpperCase()}_${u}: must use https in production`);
    }
    out.set(p, new OAuthConnector(p, {
      authorizeUrl: c.AUTHORIZE_URL!, tokenUrl: c.TOKEN_URL!, revokeUrl: c.REVOKE_URL, profileUrl: c.PROFILE_URL,
      profileIdField: c.PROFILE_ID_FIELD ?? 'id', profileNameField: c.PROFILE_NAME_FIELD,
      clientId: c.CLIENT_ID!, clientSecret: c.CLIENT_SECRET!, defaultScopes: (c.SCOPES ?? '').split(/[ ,]+/).filter(Boolean),
      clientIdParam: c.CLIENT_ID_PARAM ?? 'client_id',
    }, fetchImpl));
  }
  return new ConnectorRegistry(out);
}
