import { createHash, randomBytes } from 'node:crypto';
import { ApiProblem } from '../http/problem';

/**
 * Platform connectors (specification 04 §6–7). Each platform has its own
 * connector, configured from its official developer registration; nothing is
 * scraped and no platform rule is bypassed. M5 implements the account half of
 * the interface (authorisation, refresh, profile, health, disconnection); M8
 * adds publishing, the lookup that reconciles an ambiguous attempt, and taking
 * a post down. Metrics follow with analytics (M9).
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

/** What the platform said to a publication request (specification 04 §8.1). */
export type PublishOutcome =
  | { outcome: 'published'; externalId: string; url?: string }
  /** Refused, nothing published. `retryable` only when the platform says the same request may succeed later. */
  | { outcome: 'failed'; code: string; detail: string; retryable: boolean; retryAfterSeconds?: number }
  /** The request may or may not have been published: never retried without a lookup. */
  | { outcome: 'ambiguous'; code: string; detail: string };
export type LookupResult = { result: 'found'; externalId: string; url?: string } | { result: 'not_found' } | { result: 'unknown'; detail: string };
export type TakedownResult = { result: 'removed' | 'unsupported' | 'failed'; detail?: string };
export interface PublishRequest { text: string; idempotencyKey: string }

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
  /** Null when no publishing endpoint is configured for the platform. */
  readonly publishing: { maxTextLength: number | null; lookup: boolean; takedown: boolean } | null;
  publishContent(accessToken: string, r: PublishRequest): Promise<PublishOutcome>;
  /** Looks for a publication made with this idempotency key. */
  findPublication(accessToken: string, idempotencyKey: string): Promise<LookupResult>;
  deletePublication(accessToken: string, externalId: string): Promise<TakedownResult>;
}

/** Publishing endpoints, from the platform's official API (templates take {key} and {id}). */
export interface PublishingConfig {
  publishUrl: string;
  textField: string;
  idField: string;
  urlField?: string;
  lookupUrl?: string;
  deleteUrl?: string;
  maxTextLength?: number;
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
  publishing?: PublishingConfig;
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
              private readonly fetchImpl: typeof fetch = fetch, private readonly timeoutMs = 10_000, private readonly publishTimeoutMs = 30_000) {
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

  get publishing() {
    const p = this.cfg.publishing;
    return p ? { maxTextLength: p.maxTextLength ?? null, lookup: !!p.lookupUrl, takedown: !!p.deleteUrl } : null;
  }

  private async call(url: string, init: { method: string; accessToken: string; body?: unknown; idempotencyKey?: string }): Promise<Response> {
    return this.fetchImpl(url, {
      method: init.method, redirect: 'error', signal: AbortSignal.timeout(this.publishTimeoutMs),
      headers: { Authorization: `Bearer ${init.accessToken}`, Accept: 'application/json',
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(init.idempotencyKey ? { 'Idempotency-Key': init.idempotencyKey } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  }

  /**
   * Publishes once. The request carries the job's idempotency key. A failure
   * is retryable only when the platform says so (429, 503); a timeout or an
   * answer that does not show what happened (408, 500, 502, 504, or a success
   * without a post id) is ambiguous.
   */
  async publishContent(accessToken: string, r: PublishRequest): Promise<PublishOutcome> {
    const p = this.cfg.publishing;
    if (!p) return { outcome: 'failed', code: 'publishing.not_supported', detail: `No publishing endpoint is configured for ${this.platform}`, retryable: false };
    let res: Response;
    try {
      res = await this.call(p.publishUrl, { method: 'POST', accessToken, body: { [p.textField]: r.text }, idempotencyKey: r.idempotencyKey });
    } catch {
      return { outcome: 'ambiguous', code: 'publishing.no_answer', detail: 'The platform did not answer; the post may have been made' };
    }
    if (res.ok) {
      const b = await res.json().catch(() => null);
      const id = pick(b, p.idField);
      if (typeof id !== 'string' && typeof id !== 'number') {
        return { outcome: 'ambiguous', code: 'publishing.no_post_id', detail: `HTTP ${res.status} without a post id` };
      }
      const url = p.urlField ? pick(b, p.urlField) : undefined;
      return { outcome: 'published', externalId: String(id).slice(0, 300), url: typeof url === 'string' && /^https:\/\//.test(url) ? url.slice(0, 2000) : undefined };
    }
    if (res.status === 429 || res.status === 503) {
      const after = Number(res.headers.get('retry-after'));
      return { outcome: 'failed', code: res.status === 429 ? 'publishing.rate_limited' : 'publishing.platform_unavailable', detail: `HTTP ${res.status}`,
        retryable: true, ...(Number.isFinite(after) && after > 0 ? { retryAfterSeconds: Math.min(Math.round(after), 86400) } : {}) };
    }
    if ([408, 500, 502, 504].includes(res.status)) return { outcome: 'ambiguous', code: 'publishing.platform_error', detail: `HTTP ${res.status}` };
    if (res.status === 401 || res.status === 403) {
      return { outcome: 'failed', code: 'publishing.authorisation_invalid', detail: `The platform refused the token (HTTP ${res.status})`, retryable: false };
    }
    return { outcome: 'failed', code: 'publishing.content_rejected', detail: `The platform refused the post (HTTP ${res.status})`, retryable: false };
  }

  async findPublication(accessToken: string, idempotencyKey: string): Promise<LookupResult> {
    const p = this.cfg.publishing;
    if (!p?.lookupUrl) return { result: 'unknown', detail: `No lookup endpoint is configured for ${this.platform}` };
    let res: Response;
    try {
      res = await this.call(p.lookupUrl.replace('{key}', encodeURIComponent(idempotencyKey)), { method: 'GET', accessToken });
    } catch {
      return { result: 'unknown', detail: 'The platform did not answer' };
    }
    if (res.status === 404) return { result: 'not_found' };
    if (!res.ok) return { result: 'unknown', detail: `HTTP ${res.status}` };
    const b = await res.json().catch(() => null);
    const id = pick(b, p.idField);
    if (typeof id !== 'string' && typeof id !== 'number') return { result: 'unknown', detail: 'The answer had no post id' };
    const url = p.urlField ? pick(b, p.urlField) : undefined;
    return { result: 'found', externalId: String(id).slice(0, 300), url: typeof url === 'string' && /^https:\/\//.test(url) ? url.slice(0, 2000) : undefined };
  }

  async deletePublication(accessToken: string, externalId: string): Promise<TakedownResult> {
    const p = this.cfg.publishing;
    if (!p?.deleteUrl) return { result: 'unsupported', detail: `${this.platform} has no takedown endpoint configured` };
    try {
      const res = await this.call(p.deleteUrl.replace('{id}', encodeURIComponent(externalId)), { method: 'DELETE', accessToken });
      if (res.ok || res.status === 404) return { result: 'removed' };
      return { result: 'failed', detail: `HTTP ${res.status}` };
    } catch {
      return { result: 'failed', detail: 'The platform did not answer' };
    }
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
  'SCOPES', 'CLIENT_ID_PARAM', 'PUBLISH_URL', 'PUBLISH_TEXT_FIELD', 'PUBLISH_ID_FIELD', 'PUBLISH_URL_FIELD', 'LOOKUP_URL', 'DELETE_URL', 'MAX_TEXT_LENGTH'] as const;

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
    for (const u of ['AUTHORIZE_URL', 'TOKEN_URL', 'REVOKE_URL', 'PROFILE_URL', 'PUBLISH_URL', 'LOOKUP_URL', 'DELETE_URL'] as const) {
      const v = c[u];
      if (v === undefined) continue;
      let parsed: URL;
      try { parsed = new URL(v.replace('{key}', 'k').replace('{id}', 'i')); } catch { throw new Error(`invalid configuration: CONNECTOR_${p.toUpperCase()}_${u}: must be a URL`); }
      if (production && parsed.protocol !== 'https:') throw new Error(`invalid configuration: CONNECTOR_${p.toUpperCase()}_${u}: must use https in production`);
    }
    out.set(p, new OAuthConnector(p, {
      authorizeUrl: c.AUTHORIZE_URL!, tokenUrl: c.TOKEN_URL!, revokeUrl: c.REVOKE_URL, profileUrl: c.PROFILE_URL,
      profileIdField: c.PROFILE_ID_FIELD ?? 'id', profileNameField: c.PROFILE_NAME_FIELD,
      clientId: c.CLIENT_ID!, clientSecret: c.CLIENT_SECRET!, defaultScopes: (c.SCOPES ?? '').split(/[ ,]+/).filter(Boolean),
      clientIdParam: c.CLIENT_ID_PARAM ?? 'client_id',
      publishing: publishingConfig(p, c),
    }, fetchImpl));
  }
  return new ConnectorRegistry(out);
}

function publishingConfig(p: string, c: Partial<Record<(typeof FIELDS)[number], string>>): PublishingConfig | undefined {
  const name = (f: string) => `CONNECTOR_${p.toUpperCase()}_${f}`;
  if (!c.PUBLISH_URL) {
    for (const f of ['LOOKUP_URL', 'DELETE_URL', 'PUBLISH_TEXT_FIELD', 'PUBLISH_ID_FIELD', 'PUBLISH_URL_FIELD', 'MAX_TEXT_LENGTH'] as const) {
      if (c[f]) throw new Error(`invalid configuration: ${name(f)}: needs ${name('PUBLISH_URL')}`);
    }
    return undefined;
  }
  if (c.LOOKUP_URL && !c.LOOKUP_URL.includes('{key}')) throw new Error(`invalid configuration: ${name('LOOKUP_URL')}: must contain {key}`);
  if (c.DELETE_URL && !c.DELETE_URL.includes('{id}')) throw new Error(`invalid configuration: ${name('DELETE_URL')}: must contain {id}`);
  let max: number | undefined;
  if (c.MAX_TEXT_LENGTH) {
    max = Number(c.MAX_TEXT_LENGTH);
    if (!Number.isInteger(max) || max < 1 || max > 1_000_000) throw new Error(`invalid configuration: ${name('MAX_TEXT_LENGTH')}: must be a whole number from 1`);
  }
  return { publishUrl: c.PUBLISH_URL, textField: c.PUBLISH_TEXT_FIELD ?? 'text', idField: c.PUBLISH_ID_FIELD ?? 'id', urlField: c.PUBLISH_URL_FIELD,
    lookupUrl: c.LOOKUP_URL, deleteUrl: c.DELETE_URL, maxTextLength: max };
}
