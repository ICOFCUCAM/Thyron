import { ApiProblem } from '../../http/problem';
import {
  fillSince, matchRecent, OAuthConnector, platformRefused, platformUnreachable, postUrl,
  type AccountContext, type AccountProfile, type HealthResult, type LookupHint, type LookupResult, type OAuthConnectorConfig,
  type PublishingCapabilities, type PublishOutcome, type PublishRequest, type TakedownResult, type TokenSet,
} from '../connector-core';
import { ok, send, sleep, type Answer } from './http';

/**
 * Meta Graph API adapters: Facebook Pages and Instagram professional
 * accounts (profiles meta-facebook-pages and meta-instagram). What the
 * generic connector cannot express:
 *
 * - the code is exchanged at a GET endpoint and the short-lived user token
 *   at once for a long-lived one; the scopes granted are read from
 *   /me/permissions, since the token answer does not list them;
 * - posts are made with the page's own token, read for each call with the
 *   user token (so revoking the user's consent stops publishing at once);
 * - errors come as {error: {code}} and throttling as error codes;
 * - Instagram publishes in two steps (a media container, then media_publish)
 *   and only with media.
 *
 * Endpoints come from the profile; nothing here names a host.
 */
interface MetaError { code?: number; message?: string; is_transient?: boolean; error_subcode?: number }
const errorOf = (a: Answer): MetaError => ((a.body as { error?: MetaError } | null)?.error ?? {});
const THROTTLED = new Set([4, 17, 32, 613, 80001, 80004]);
const TOKEN_INVALID = new Set([102, 190]);
const PERMISSION = (c?: number) => c === 10 || (c !== undefined && c >= 200 && c <= 299);
const NOT_FOUND = new Set([100, 803]);

/** Minutes until a throttled page or app may call again (X-Business-Use-Case-Usage, X-Page-Usage, X-App-Usage). */
export function metaRegain(h: Headers): number | undefined {
  for (const name of ['x-business-use-case-usage', 'x-page-usage', 'x-app-usage']) {
    const v = h.get(name);
    if (!v) continue;
    try {
      const parsed = JSON.parse(v) as unknown;
      const entries = Array.isArray(parsed) ? parsed : typeof parsed === 'object' && parsed ? Object.values(parsed).flat() : [];
      const items = (Array.isArray(entries) ? entries : [entries]) as { estimated_time_to_regain_access?: number }[];
      const m = Math.max(0, ...items.map((x) => (typeof x?.estimated_time_to_regain_access === 'number' ? x.estimated_time_to_regain_access : 0)));
      if (m > 0) return Math.min(m * 60, 86400);
    } catch { /* a header we cannot read says nothing */ }
  }
  return undefined;
}

/** What a refusal from the Graph API means for a publication that may have been made (`mayHavePosted`). */
export function metaOutcome(a: Answer | null, mayHavePosted: boolean): PublishOutcome {
  if (!a) return mayHavePosted ? { outcome: 'ambiguous', code: 'publishing.no_answer', detail: 'The platform did not answer; the post may have been made' }
    : { outcome: 'failed', code: 'publishing.platform_unavailable', detail: 'The platform did not answer', retryable: true };
  const e = errorOf(a);
  if (a.status === 429 || (e.code !== undefined && THROTTLED.has(e.code))) {
    const after = metaRegain(a.headers);
    return { outcome: 'failed', code: 'publishing.rate_limited', detail: `Throttled by the platform (code ${e.code ?? a.status})`, retryable: true,
      ...(after ? { retryAfterSeconds: after } : {}) };
  }
  if (a.status === 401 || (e.code !== undefined && (TOKEN_INVALID.has(e.code) || PERMISSION(e.code)))) {
    return { outcome: 'failed', code: 'publishing.authorisation_invalid', detail: `The platform refused the token (code ${e.code ?? a.status})`, retryable: false };
  }
  if (a.status >= 500 || a.status === 408 || e.code === 1 || e.code === 2 || e.is_transient) {
    return mayHavePosted ? { outcome: 'ambiguous', code: 'publishing.platform_error', detail: `HTTP ${a.status} (code ${e.code ?? 'none'})` }
      : { outcome: 'failed', code: 'publishing.platform_unavailable', detail: `HTTP ${a.status}`, retryable: true };
  }
  return { outcome: 'failed', code: 'publishing.content_rejected', detail: `The platform refused the post (HTTP ${a.status}, code ${e.code ?? 'none'})`, retryable: false };
}

abstract class MetaConnector extends OAuthConnector {
  /** The Graph API base, with its version: the token endpoint without /oauth/access_token. */
  protected readonly graph: string;
  constructor(platform: string, cfg: OAuthConnectorConfig, fetchImpl: typeof fetch = fetch, timeoutMs = 10_000, publishTimeoutMs = 30_000) {
    super(platform, cfg, fetchImpl, timeoutMs, publishTimeoutMs);
    this.graph = cfg.tokenUrl.replace(/\/oauth\/access_token$/, '');
  }

  protected get(url: string, token: string, timeoutMs = this.timeoutMs) { return send(this.fetchImpl, url, { method: 'GET', token, timeoutMs }); }

  override async exchangeCode(a: { code: string; codeVerifier: string; redirectUri: string; requestedScopes: string[] }): Promise<TokenSet> {
    const u = new URL(this.cfg.tokenUrl);
    for (const [k, v] of Object.entries({ client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret, redirect_uri: a.redirectUri,
      code: a.code, code_verifier: a.codeVerifier })) u.searchParams.set(k, v);
    const short = await send(this.fetchImpl, u.toString(), { method: 'GET', timeoutMs: this.timeoutMs });
    if (!short) throw platformUnreachable();
    const st = (short.body as { access_token?: unknown } | null)?.access_token;
    if (!ok(short) || typeof st !== 'string' || !st) throw platformRefused('authorisation');
    // The short-lived user token is exchanged at once for a long-lived one (server-side, with the secret).
    const l = new URL(this.cfg.tokenUrl);
    for (const [k, v] of Object.entries({ grant_type: 'fb_exchange_token', client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret,
      fb_exchange_token: st })) l.searchParams.set(k, v);
    const long = await send(this.fetchImpl, l.toString(), { method: 'GET', timeoutMs: this.timeoutMs });
    if (!long) throw platformUnreachable();
    const lb = long.body as { access_token?: unknown; expires_in?: unknown } | null;
    if (!ok(long) || typeof lb?.access_token !== 'string' || !lb.access_token) throw platformRefused('authorisation');
    const perms = await this.get(`${this.graph}/me/permissions`, lb.access_token);
    const granted = ok(perms) && Array.isArray((perms.body as { data?: unknown })?.data)
      ? ((perms.body as { data: { permission?: string; status?: string }[] }).data).filter((x) => x.status === 'granted' && typeof x.permission === 'string').map((x) => x.permission!)
      : a.requestedScopes;
    return { accessToken: lb.access_token, expiresIn: typeof lb.expires_in === 'number' && lb.expires_in > 0 ? lb.expires_in : undefined,
      scopes: a.requestedScopes.filter((s) => granted.includes(s)) };
  }

  /** Meta issues no refresh tokens: an account is reconnected before its long-lived token expires. */
  override async refreshAuthorisation(): Promise<TokenSet> {
    throw platformRefused('refresh (the platform issues no refresh tokens; reconnect the account)');
  }

  override async disconnect(userToken: string) {
    const a = await send(this.fetchImpl, `${this.graph}/me/permissions`, { method: 'DELETE', token: userToken, timeoutMs: this.timeoutMs });
    return ok(a);
  }

  /** The id of the only page (or Instagram account) the person manages, when the account was registered without one. */
  protected async onlyAccount(userToken: string, field: 'id' | 'instagram_business_account'): Promise<string> {
    const a = await this.get(`${this.graph}/me/accounts?fields=id,name,instagram_business_account{id,username}&limit=100`, userToken);
    if (!a) throw platformUnreachable();
    if (!ok(a)) throw platformRefused('profile request');
    const ids = (((a.body as { data?: unknown[] })?.data ?? []) as Record<string, unknown>[])
      .map((x) => (field === 'id' ? x.id : (x.instagram_business_account as { id?: unknown } | undefined)?.id))
      .filter((x): x is string => typeof x === 'string');
    if (ids.length !== 1) {
      throw new ApiProblem(409, 'accounts.platform_account_unspecified', `The person manages ${ids.length} matching accounts at ${this.platform}`,
        'Register the account with its platform id (external_account_id) and connect again.');
    }
    return ids[0]!;
  }

  protected healthOf(a: Answer | null): HealthResult | null {
    if (!a) return { status: 'unreachable', detail: 'The platform did not answer' };
    if (ok(a)) return null;
    const e = errorOf(a);
    if (a.status === 401 || a.status === 403 || (e.code !== undefined && (TOKEN_INVALID.has(e.code) || PERMISSION(e.code)))) {
      return { status: 'permission_lost', detail: `The platform refused the token (code ${e.code ?? a.status})` };
    }
    return { status: 'unreachable', detail: `The platform answered HTTP ${a.status}` };
  }

  protected async recent(token: string, hint: LookupHint | undefined, notFoundIsFinal = true): Promise<LookupResult> {
    const l = this.cfg.publishing?.recentLookup;
    if (!l || !hint?.text || !hint.since || !hint.externalAccountId) return { result: 'unknown', detail: 'No text, time or account to match the post against' };
    const a = await this.get(fillSince(l.url.split('{account}').join(encodeURIComponent(hint.externalAccountId)), hint.since), token);
    if (!a) return { result: 'unknown', detail: 'The platform did not answer' };
    if (!ok(a)) return { result: 'unknown', detail: `HTTP ${a.status}` };
    const list = (a.body as { data?: unknown })?.data;
    if (!Array.isArray(list)) return { result: 'unknown', detail: 'The answer had no list of posts' };
    const id = matchRecent(list.map((x: Record<string, unknown>) => ({ id: x[l.idField], text: x[l.textField], time: l.timeField ? x[l.timeField] : undefined })), hint);
    if (!id) return notFoundIsFinal ? { result: 'not_found' } : { result: 'unknown', detail: 'Not among the newest posts' };
    const tpl = this.cfg.publishing?.postUrlTemplate;
    return { result: 'found', externalId: id, url: tpl ? postUrl(tpl, id, hint.externalAccountId) : undefined };
  }
}

/** Facebook Pages (profile meta-facebook-pages). */
export class MetaPagesConnector extends MetaConnector {
  override get publishing(): PublishingCapabilities | null {
    return this.cfg.publishing ? { maxTextLength: this.cfg.publishing.maxTextLength ?? null, lookup: true, takedown: true } : null;
  }

  /** The page, read with the user token: its id, name and the page token (present only if the person may act for the page). */
  private async page(userToken: string, pageId: string): Promise<Answer | null> {
    return this.get(`${this.graph}/${encodeURIComponent(pageId)}?fields=id,name,access_token`, userToken);
  }

  override async getAccountProfile(userToken: string, ctx?: AccountContext): Promise<AccountProfile | null> {
    const pageId = ctx?.externalAccountId ?? await this.onlyAccount(userToken, 'id');
    const a = await this.page(userToken, pageId);
    if (!a) throw platformUnreachable();
    const b = a.body as { id?: unknown; name?: unknown; access_token?: unknown } | null;
    if (!ok(a) || typeof b?.id !== 'string' || typeof b.access_token !== 'string') throw platformRefused('profile request');
    return { externalAccountId: b.id.slice(0, 200), name: typeof b.name === 'string' ? b.name.slice(0, 200) : undefined };
  }

  override async checkHealth(userToken: string, ctx?: AccountContext): Promise<HealthResult> {
    if (!ctx?.externalAccountId) return { status: 'permission_lost', detail: 'The account has no page id; reconnect it' };
    const a = await this.page(userToken, ctx.externalAccountId);
    const bad = this.healthOf(a);
    if (bad) return bad;
    const b = a!.body as { id?: unknown; name?: unknown; access_token?: unknown };
    if (typeof b.access_token !== 'string') return { status: 'permission_lost', detail: 'The person no longer manages the page with the permissions granted' };
    return { status: 'healthy', detail: 'Page read', profile: { externalAccountId: String(b.id), name: typeof b.name === 'string' ? b.name : undefined } };
  }

  /** The page token, or a failure that made no post. */
  private async pageToken(userToken: string, pageId: string): Promise<string | PublishOutcome> {
    const a = await this.page(userToken, pageId);
    if (!ok(a)) return metaOutcome(a, false);
    const t = (a.body as { access_token?: unknown } | null)?.access_token;
    return typeof t === 'string' && t ? t
      : { outcome: 'failed', code: 'publishing.authorisation_invalid', detail: 'The person no longer manages the page with the permissions granted', retryable: false };
  }

  override async publishContent(userToken: string, r: PublishRequest): Promise<PublishOutcome> {
    const p = this.cfg.publishing;
    if (!p) return { outcome: 'failed', code: 'publishing.not_supported', detail: `No publishing endpoint is configured for ${this.platform}`, retryable: false };
    if (!r.externalAccountId) return { outcome: 'failed', code: 'publishing.account_id_missing', detail: 'The page id is not known; reconnect the account', retryable: false };
    if (r.media?.length) return { outcome: 'failed', code: 'publishing.media_unsupported', detail: 'Page photos and videos are not built yet', retryable: false };
    const pt = await this.pageToken(userToken, r.externalAccountId);
    if (typeof pt !== 'string') return pt;
    const a = await send(this.fetchImpl, p.publishUrl.split('{account}').join(encodeURIComponent(r.externalAccountId)),
      { method: 'POST', token: pt, form: { [p.textField]: r.text }, timeoutMs: this.publishTimeoutMs });
    if (!ok(a)) return metaOutcome(a, true);
    const id = (a.body as { id?: unknown } | null)?.id;
    if (typeof id !== 'string' && typeof id !== 'number') return { outcome: 'ambiguous', code: 'publishing.no_post_id', detail: `HTTP ${a.status} without a post id` };
    return { outcome: 'published', externalId: String(id).slice(0, 300), url: p.postUrlTemplate ? postUrl(p.postUrlTemplate, String(id), r.externalAccountId) : undefined };
  }

  override async findPublication(userToken: string, _key: string, hint?: LookupHint): Promise<LookupResult> {
    if (!hint?.externalAccountId) return { result: 'unknown', detail: 'The page id is not known' };
    const pt = await this.pageToken(userToken, hint.externalAccountId);
    if (typeof pt !== 'string') return { result: 'unknown', detail: pt.outcome === 'failed' ? pt.detail : 'The page could not be read' };
    return this.recent(pt, hint);
  }

  override async deletePublication(userToken: string, externalId: string, ctx?: AccountContext): Promise<TakedownResult> {
    const p = this.cfg.publishing;
    if (!p?.deleteUrl) return { result: 'unsupported', detail: `${this.platform} has no takedown endpoint configured` };
    if (!ctx?.externalAccountId) return { result: 'failed', detail: 'The page id is not known' };
    const pt = await this.pageToken(userToken, ctx.externalAccountId);
    if (typeof pt !== 'string') return { result: 'failed', detail: pt.outcome === 'failed' ? pt.detail : 'The page could not be read' };
    const a = await send(this.fetchImpl, p.deleteUrl.split('{id}').join(encodeURIComponent(externalId)), { method: 'DELETE', token: pt, timeoutMs: this.publishTimeoutMs });
    if (ok(a) || a?.status === 404 || (a && NOT_FOUND.has(errorOf(a).code ?? -1))) return { result: 'removed' };
    return { result: 'failed', detail: a ? `HTTP ${a.status}` : 'The platform did not answer' };
  }
}

/** Instagram professional accounts through the Graph API (profile meta-instagram). */
export class MetaInstagramConnector extends MetaConnector {
  constructor(platform: string, cfg: OAuthConnectorConfig, private readonly opts: { pollIntervalMs: number; maxPolls: number },
              fetchImpl: typeof fetch = fetch, timeoutMs = 10_000, publishTimeoutMs = 30_000) {
    super(platform, cfg, fetchImpl, timeoutMs, publishTimeoutMs);
  }

  override get publishing(): PublishingCapabilities | null {
    return this.cfg.publishing ? { maxTextLength: this.cfg.publishing.maxTextLength ?? null, lookup: true, takedown: false, requiresMedia: true } : null;
  }

  override async getAccountProfile(userToken: string, ctx?: AccountContext): Promise<AccountProfile | null> {
    const id = ctx?.externalAccountId ?? await this.onlyAccount(userToken, 'instagram_business_account');
    const a = await this.get(`${this.graph}/${encodeURIComponent(id)}?fields=id,username`, userToken);
    if (!a) throw platformUnreachable();
    const b = a.body as { id?: unknown; username?: unknown } | null;
    if (!ok(a) || typeof b?.id !== 'string') throw platformRefused('profile request');
    return { externalAccountId: b.id.slice(0, 200), name: typeof b.username === 'string' ? b.username.slice(0, 200) : undefined };
  }

  override async checkHealth(userToken: string, ctx?: AccountContext): Promise<HealthResult> {
    if (!ctx?.externalAccountId) return { status: 'permission_lost', detail: 'The account has no Instagram id; reconnect it' };
    const a = await this.get(`${this.graph}/${encodeURIComponent(ctx.externalAccountId)}?fields=id,username`, userToken);
    const bad = this.healthOf(a);
    if (bad) return bad;
    const b = a!.body as { id?: unknown; username?: unknown };
    return { status: 'healthy', detail: 'Account read', profile: { externalAccountId: String(b.id), name: typeof b.username === 'string' ? b.username : undefined } };
  }

  override async publishContent(token: string, r: PublishRequest): Promise<PublishOutcome> {
    const p = this.cfg.publishing;
    if (!p) return { outcome: 'failed', code: 'publishing.not_supported', detail: `No publishing endpoint is configured for ${this.platform}`, retryable: false };
    if (!r.media?.length) return { outcome: 'failed', code: 'publishing.media_required', detail: 'Instagram publishes only images or videos', retryable: false };
    if (r.media.length > 1) return { outcome: 'failed', code: 'publishing.media_unsupported', detail: 'Carousels are not built yet: one image or video per post', retryable: false };
    if (!r.externalAccountId) return { outcome: 'failed', code: 'publishing.account_id_missing', detail: 'The Instagram id is not known; reconnect the account', retryable: false };
    const ig = `${this.graph}/${encodeURIComponent(r.externalAccountId)}`;
    // The platform's own limit of published posts per 24 hours.
    const limit = await this.get(`${ig}/content_publishing_limit?fields=quota_usage,config`, token);
    if (ok(limit)) {
      const d = ((limit.body as { data?: { quota_usage?: number; config?: { quota_total?: number; quota_duration?: number } }[] })?.data ?? [])[0];
      if (d && typeof d.quota_usage === 'number' && typeof d.config?.quota_total === 'number' && d.quota_usage >= d.config.quota_total) {
        return { outcome: 'failed', code: 'publishing.rate_limited', detail: `The account has used its ${d.config.quota_total} posts for this period`, retryable: true, retryAfterSeconds: 3600 };
      }
    } else if (limit && !ok(limit)) {
      const o = metaOutcome(limit, false);
      if (o.outcome === 'failed' && o.code === 'publishing.authorisation_invalid') return o;
    }
    // Step 1: the media container. No post exists until step 2, so any failure here is a plain one.
    const m = r.media[0]!;
    const form: Record<string, string> = m.kind === 'video' ? { media_type: 'REELS', video_url: m.url, [p.textField]: r.text } : { image_url: m.url, [p.textField]: r.text };
    const c = await send(this.fetchImpl, p.publishUrl.split('{account}').join(encodeURIComponent(r.externalAccountId)), { method: 'POST', token, form, timeoutMs: this.publishTimeoutMs });
    if (!ok(c)) return metaOutcome(c, false);
    const container = (c.body as { id?: unknown } | null)?.id;
    if (typeof container !== 'string' && typeof container !== 'number') return { outcome: 'failed', code: 'publishing.platform_unavailable', detail: 'No media container id', retryable: true };
    // A container is processed before it can be published (videos take a while; images are usually ready).
    for (let i = 0; ; i++) {
      const s = await this.get(`${this.graph}/${encodeURIComponent(String(container))}?fields=status_code`, token);
      const code = ok(s) ? (s.body as { status_code?: string } | null)?.status_code : undefined;
      if (code === 'FINISHED' || (code === undefined && m.kind === 'image' && ok(s))) break;
      if (code === 'ERROR' || code === 'EXPIRED') return { outcome: 'failed', code: 'publishing.media_rejected', detail: `The platform could not process the media (${code})`, retryable: false };
      if (i + 1 >= this.opts.maxPolls) return { outcome: 'failed', code: 'publishing.media_processing', detail: 'The media was still being processed', retryable: true, retryAfterSeconds: 300 };
      await sleep(this.opts.pollIntervalMs);
    }
    // Step 2: publishing the container. From here an unclear answer may mean a post was made.
    const pub = await send(this.fetchImpl, `${ig}/media_publish`, { method: 'POST', token, form: { creation_id: String(container) }, timeoutMs: this.publishTimeoutMs });
    if (!ok(pub)) return metaOutcome(pub, true);
    const id = (pub.body as { id?: unknown } | null)?.id;
    if (typeof id !== 'string' && typeof id !== 'number') return { outcome: 'ambiguous', code: 'publishing.no_post_id', detail: `HTTP ${pub.status} without a media id` };
    const link = await this.get(`${this.graph}/${encodeURIComponent(String(id))}?fields=permalink`, token);
    const permalink = ok(link) ? (link.body as { permalink?: unknown } | null)?.permalink : undefined;
    return { outcome: 'published', externalId: String(id).slice(0, 300), url: typeof permalink === 'string' && /^https:\/\//.test(permalink) ? permalink.slice(0, 2000) : undefined };
  }

  override async findPublication(token: string, _key: string, hint?: LookupHint): Promise<LookupResult> {
    return this.recent(token, hint);
  }

  override async deletePublication(): Promise<TakedownResult> {
    return { result: 'unsupported', detail: 'The Instagram API does not delete published media; remove the post in the Instagram app' };
  }
}
