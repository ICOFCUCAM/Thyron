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
/** A media file to publish, at an https address the platform (or the adapter) can fetch. */
export interface MediaItem { kind: 'image' | 'video'; url: string; mimeType?: string; sizeBytes?: number }
export interface PublishRequest {
  text: string;
  idempotencyKey: string;
  /** The platform's id of the account (page, organisation, channel); adapters that address the account in the URL need it. */
  externalAccountId?: string | null;
  /** The version's title, for platforms with a separate title field (video platforms). */
  title?: string | null;
  /** Media to publish with the text. Platforms that publish only media refuse a request without it. */
  media?: MediaItem[];
}
/** What a lookup may use when the platform has no lookup by idempotency key: the account, the exact text and the earliest time. */
export interface LookupHint {
  externalAccountId?: string | null;
  text?: string;
  title?: string | null;
  since?: Date;
  /** Post ids already recorded as other jobs' receipts: never matched again. */
  excludeIds?: string[];
}
/** The account the call is about, when the platform needs it (a page, an organisation). */
export interface AccountContext { externalAccountId?: string | null }

/**
 * A reply, mention or comment addressed to the institution's own official
 * account (M21 social inbox). Only what the platform's official API returns
 * for the account itself: no search, no monitoring of other people.
 */
export interface Interaction { id: string; kind: 'reply' | 'mention' | 'comment'; text: string; authorHandle: string | null; inReplyTo: string | null; receivedAt: Date }
export type InteractionsResult = { result: 'ok'; items: Interaction[] } | { result: 'unsupported' } | { result: 'failed'; detail: string };

export interface SocialConnector {
  readonly platform: string;
  readonly defaultScopes: string[];
  authorisationUrl(a: { state: string; codeChallenge: string; redirectUri: string; scopes: string[] }): string;
  exchangeCode(a: { code: string; codeVerifier: string; redirectUri: string; requestedScopes: string[] }): Promise<TokenSet>;
  refreshAuthorisation(refreshToken: string): Promise<TokenSet>;
  /** Null when the platform has no profile endpoint configured. */
  getAccountProfile(accessToken: string, ctx?: AccountContext): Promise<AccountProfile | null>;
  checkHealth(accessToken: string, ctx?: AccountContext): Promise<HealthResult>;
  /** Revokes the token at the platform. Returns false when the platform has no revocation endpoint or refused. */
  disconnect(token: string): Promise<boolean>;
  /** Null when no publishing endpoint is configured for the platform. */
  readonly publishing: PublishingCapabilities | null;
  publishContent(accessToken: string, r: PublishRequest): Promise<PublishOutcome>;
  /** Looks for a publication made with this idempotency key (or, where the platform has no such lookup, matching the hint). */
  findPublication(accessToken: string, idempotencyKey: string, hint?: LookupHint): Promise<LookupResult>;
  deletePublication(accessToken: string, externalId: string, ctx?: AccountContext): Promise<TakedownResult>;
  /** Replies and mentions of the account since a time, where the profile configures the platform's endpoint for them (M21). */
  listInteractions?(accessToken: string, since: Date, ctx?: AccountContext): Promise<InteractionsResult>;
}

export interface PublishingCapabilities {
  maxTextLength: number | null;
  lookup: boolean;
  takedown: boolean;
  /** The platform publishes only media (video or images): a text-only request is refused before any call. */
  requiresMedia?: boolean;
}

/**
 * Finding a post without a lookup by idempotency key: the account's recent
 * posts (template with {account}, and {since} in Unix seconds or {since_iso}), matched on the
 * exact text, made no earlier than the job.
 */
export interface RecentPostsLookup { url: string; listField: string; idField: string; textField: string; timeField?: string }

/** Publishing endpoints, from the platform's official API (templates take {key}, {id} and {account}). */
export interface PublishingConfig {
  publishUrl: string;
  textField: string;
  idField: string;
  urlField?: string;
  /** Builds the post's address when the answer has none (template with {id} and {account}). */
  postUrlTemplate?: string;
  lookupUrl?: string;
  recentLookup?: RecentPostsLookup;
  deleteUrl?: string;
  maxTextLength?: number;
  /** Replies and mentions of the account (template with {account}, {since} or {since_iso}), for the social inbox (M21). */
  interactions?: InteractionsLookup;
}

export interface InteractionsLookup {
  url: string; listField: string; idField: string; textField: string; timeField: string;
  authorField?: string; replyToField?: string; kind: Interaction['kind'];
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
  /** How the client authenticates at the token endpoint: HTTP Basic (default) or the id and secret in the form body. */
  clientAuth?: 'basic' | 'body';
  /** Separator of the scope list in the consent address (default a space; some platforms use a comma). */
  scopeSeparator?: string;
  /** Fixed extra parameters of the consent address (for example access_type=offline). */
  authorizeParams?: Record<string, string>;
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

export const platformRefused = (what: string) => new ApiProblem(502, 'accounts.platform_refused', `The platform refused the ${what}`,
  'Check the account\'s permissions at the platform and try again.');
export const platformUnreachable = () => new ApiProblem(504, 'accounts.platform_unreachable', 'The platform did not answer in time', 'Try again later.');

export function pick(o: unknown, path: string): unknown {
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
  constructor(readonly platform: string, protected readonly cfg: OAuthConnectorConfig,
              protected readonly fetchImpl: typeof fetch = fetch, protected readonly timeoutMs = 10_000, protected readonly publishTimeoutMs = 30_000) {
    this.defaultScopes = cfg.defaultScopes;
  }

  authorisationUrl(a: { state: string; codeChallenge: string; redirectUri: string; scopes: string[] }) {
    const u = new URL(this.cfg.authorizeUrl);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set(this.cfg.clientIdParam, this.cfg.clientId);
    u.searchParams.set('redirect_uri', a.redirectUri);
    u.searchParams.set('scope', a.scopes.join(this.cfg.scopeSeparator ?? ' '));
    u.searchParams.set('state', a.state);
    u.searchParams.set('code_challenge', a.codeChallenge);
    u.searchParams.set('code_challenge_method', 'S256');
    for (const [k, v] of Object.entries(this.cfg.authorizeParams ?? {})) u.searchParams.set(k, v);
    return u.toString();
  }

  /** A form POST to the platform's OAuth endpoints, the client authenticated as configured. */
  protected async post(url: string, form: Record<string, string>): Promise<Response> {
    const body = this.cfg.clientAuth === 'body' ? { ...form, [this.cfg.clientIdParam]: this.cfg.clientId, client_secret: this.cfg.clientSecret } : form;
    try {
      return await this.fetchImpl(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json',
          ...(this.cfg.clientAuth === 'body' ? {} : {
            Authorization: `Basic ${Buffer.from(`${encodeURIComponent(this.cfg.clientId)}:${encodeURIComponent(this.cfg.clientSecret)}`).toString('base64')}` }) },
        body: new URLSearchParams(body).toString(),
      });
    } catch {
      throw platformUnreachable();
    }
  }

  protected async tokens(r: Response, requested: string[]): Promise<TokenSet> {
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

  protected async profile(accessToken: string): Promise<{ status: number; profile?: AccountProfile }> {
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

  get publishing(): PublishingCapabilities | null {
    const p = this.cfg.publishing;
    return p ? { maxTextLength: p.maxTextLength ?? null, lookup: !!p.lookupUrl || !!p.recentLookup, takedown: !!p.deleteUrl } : null;
  }

  protected async call(url: string, init: { method: string; accessToken: string; body?: unknown; idempotencyKey?: string }): Promise<Response> {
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
    const publishUrl = fillAccount(p.publishUrl, r.externalAccountId);
    if (publishUrl === null) return { outcome: 'failed', code: 'publishing.account_id_missing', detail: `The account's ${this.platform} id is not known; reconnect it`, retryable: false };
    let res: Response;
    try {
      res = await this.call(publishUrl, { method: 'POST', accessToken, body: { [p.textField]: r.text }, idempotencyKey: r.idempotencyKey });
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
      return { outcome: 'published', externalId: String(id).slice(0, 300),
        url: httpsUrl(url) ?? (p.postUrlTemplate ? postUrl(p.postUrlTemplate, String(id), r.externalAccountId) : undefined) };
    }
    if (res.status === 429 || res.status === 503) {
      // Retry-After in seconds, or (X) x-rate-limit-reset as the Unix time the window reopens.
      let after = Number(res.headers.get('retry-after'));
      const reset = Number(res.headers.get('x-rate-limit-reset'));
      if (!(Number.isFinite(after) && after > 0) && Number.isFinite(reset) && reset > 0) after = reset - Date.now() / 1000;
      return { outcome: 'failed', code: res.status === 429 ? 'publishing.rate_limited' : 'publishing.platform_unavailable', detail: `HTTP ${res.status}`,
        retryable: true, ...(Number.isFinite(after) && after > 0 ? { retryAfterSeconds: Math.min(Math.max(1, Math.round(after)), 86400) } : {}) };
    }
    if ([408, 500, 502, 504].includes(res.status)) return { outcome: 'ambiguous', code: 'publishing.platform_error', detail: `HTTP ${res.status}` };
    if (res.status === 401 || res.status === 403) {
      return { outcome: 'failed', code: 'publishing.authorisation_invalid', detail: `The platform refused the token (HTTP ${res.status})`, retryable: false };
    }
    return { outcome: 'failed', code: 'publishing.content_rejected', detail: `The platform refused the post (HTTP ${res.status})`, retryable: false };
  }

  async findPublication(accessToken: string, idempotencyKey: string, hint?: LookupHint): Promise<LookupResult> {
    const p = this.cfg.publishing;
    if (!p?.lookupUrl && p?.recentLookup) return this.findRecent(accessToken, p.recentLookup, hint, p.postUrlTemplate);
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

  /**
   * Reconciles without a lookup by key: reads the account's recent posts and
   * finds the one with exactly this text, made no earlier than the job and
   * not already another job's receipt. Without the text or the account, the
   * outcome stays unknown (never guessed).
   */
  protected async findRecent(accessToken: string, l: RecentPostsLookup, hint: LookupHint | undefined, urlTemplate?: string): Promise<LookupResult> {
    if (!hint?.text || !hint.since) return { result: 'unknown', detail: 'No text or time to match the post against' };
    const url = fillAccount(l.url, hint.externalAccountId);
    if (url === null) return { result: 'unknown', detail: `The account's ${this.platform} id is not known` };
    let res: Response;
    try {
      res = await this.call(fillSince(url, hint.since), { method: 'GET', accessToken });
    } catch {
      return { result: 'unknown', detail: 'The platform did not answer' };
    }
    if (!res.ok) return { result: 'unknown', detail: `HTTP ${res.status}` };
    const list = pick(await res.json().catch(() => null), l.listField);
    if (!Array.isArray(list)) return { result: 'unknown', detail: 'The answer had no list of posts' };
    const match = matchRecent(list.map((x) => ({ id: pick(x, l.idField), text: pick(x, l.textField), time: l.timeField ? pick(x, l.timeField) : undefined })), hint);
    if (!match) return { result: 'not_found' };
    return { result: 'found', externalId: match, url: urlTemplate ? postUrl(urlTemplate, match, hint.externalAccountId) : undefined };
  }

  async deletePublication(accessToken: string, externalId: string, ctx?: AccountContext): Promise<TakedownResult> {
    const p = this.cfg.publishing;
    if (!p?.deleteUrl) return { result: 'unsupported', detail: `${this.platform} has no takedown endpoint configured` };
    const url = fillAccount(p.deleteUrl, ctx?.externalAccountId);
    if (url === null) return { result: 'failed', detail: `The account's ${this.platform} id is not known` };
    try {
      const res = await this.call(url.replace('{id}', encodeURIComponent(externalId)), { method: 'DELETE', accessToken });
      if (res.ok || res.status === 404) return { result: 'removed' };
      return { result: 'failed', detail: `HTTP ${res.status}` };
    } catch {
      return { result: 'failed', detail: 'The platform did not answer' };
    }
  }

  async listInteractions(accessToken: string, since: Date, ctx?: AccountContext): Promise<InteractionsResult> {
    const l = this.cfg.publishing?.interactions;
    if (!l) return { result: 'unsupported' };
    const url = fillAccount(l.url, ctx?.externalAccountId);
    if (url === null) return { result: 'failed', detail: `The account's ${this.platform} id is not known` };
    let res: Response;
    try {
      res = await this.call(fillSince(url, since), { method: 'GET', accessToken });
    } catch {
      return { result: 'failed', detail: 'The platform did not answer' };
    }
    if (!res.ok) return { result: 'failed', detail: `HTTP ${res.status}` };
    const list = pick(await res.json().catch(() => null), l.listField);
    if (list === undefined || list === null) return { result: 'ok', items: [] };
    if (!Array.isArray(list)) return { result: 'failed', detail: 'The answer had no list' };
    const items: Interaction[] = [];
    for (const x of list.slice(0, 200)) {
      const id = pick(x, l.idField);
      const text = pick(x, l.textField);
      const time = Date.parse(String(pick(x, l.timeField)));
      if ((typeof id !== 'string' && typeof id !== 'number') || typeof text !== 'string' || !Number.isFinite(time)) continue;
      const author = l.authorField ? pick(x, l.authorField) : null;
      const reply = l.replyToField ? pick(x, l.replyToField) : null;
      items.push({ id: String(id).slice(0, 300), kind: l.kind, text: text.slice(0, 10000), receivedAt: new Date(time),
        authorHandle: typeof author === 'string' || typeof author === 'number' ? String(author).slice(0, 200) : null,
        inReplyTo: typeof reply === 'string' || typeof reply === 'number' ? String(reply).slice(0, 300) : null });
    }
    return { result: 'ok', items };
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

/** An https address from an answer, or undefined. */
export function httpsUrl(v: unknown): string | undefined {
  return typeof v === 'string' && /^https:\/\//.test(v) ? v.slice(0, 2000) : undefined;
}

/** Fills {since} (Unix seconds) and {since_iso} (RFC 3339). */
export function fillSince(template: string, since: Date): string {
  return template.split('{since}').join(String(Math.floor(since.getTime() / 1000)))
    .split('{since_iso}').join(encodeURIComponent(since.toISOString().replace(/\.\d{3}Z$/, 'Z')));
}

/** Fills {account}; null when the template needs it and it is not known. */
export function fillAccount(template: string, account: string | null | undefined): string | null {
  if (!template.includes('{account}')) return template;
  return account ? template.split('{account}').join(encodeURIComponent(account)) : null;
}

export function postUrl(template: string, id: string, account: string | null | undefined): string | undefined {
  const u = template.split('{id}').join(encodeURIComponent(id));
  const filled = fillAccount(u, account);
  return filled ? httpsUrl(filled) : undefined;
}

/**
 * The newest post with exactly the text, made no earlier than `since` (when
 * the platform says when), that is not another job's receipt. Times are ISO
 * strings or Unix seconds or milliseconds.
 */
export function matchRecent(items: { id: unknown; text: unknown; time?: unknown }[], hint: LookupHint): string | null {
  const since = hint.since ? hint.since.getTime() : 0;
  const exclude = new Set(hint.excludeIds ?? []);
  for (const it of items) {
    if ((typeof it.id !== 'string' && typeof it.id !== 'number') || it.text !== hint.text || exclude.has(String(it.id))) continue;
    if (it.time !== undefined && since) {
      const t = typeof it.time === 'number' ? (it.time < 1e12 ? it.time * 1000 : it.time) : Date.parse(String(it.time));
      if (!Number.isFinite(t) || t < since) continue;
    }
    return String(it.id).slice(0, 300);
  }
  return null;
}

