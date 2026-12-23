import { ApiProblem } from '../../http/problem';
import {
  matchRecent, OAuthConnector, platformRefused, platformUnreachable, postUrl,
  type AccountContext, type AccountProfile, type HealthResult, type LookupHint, type LookupResult, type OAuthConnectorConfig,
  type PublishingCapabilities, type PublishOutcome, type PublishRequest, type TakedownResult,
} from '../connector-core';
import { ok, retryAfter, send, type Answer } from './http';

/**
 * LinkedIn organisation pages through the Community Management API
 * (profile linkedin-community-management). The OAuth half is the generic
 * one (client id and secret in the form body). What the generic connector
 * cannot express: the versioned REST headers, the post body with its author
 * URN and distribution, reserved characters escaped in the commentary, the
 * post id returned in a header, and finding the organisation among those the
 * person administers.
 */
const RESERVED = /[\\|{}@[\]()<>#*_~]/g;

/** LinkedIn's "little text format": reserved characters are escaped so the text is published as written. */
export function escapeCommentary(text: string): string {
  return text.replace(RESERVED, (c) => `\\${c}`);
}

/** An organisation URN from a URN or a bare numeric id. */
export function organisationUrn(id: string): string {
  return /^\d+$/.test(id) ? `urn:li:organization:${id}` : id;
}

export class LinkedInConnector extends OAuthConnector {
  constructor(platform: string, cfg: OAuthConnectorConfig, private readonly version: string,
              fetchImpl: typeof fetch = fetch, timeoutMs = 10_000, publishTimeoutMs = 30_000) {
    super(platform, cfg, fetchImpl, timeoutMs, publishTimeoutMs);
  }

  private headers() { return { 'LinkedIn-Version': this.version, 'X-Restli-Protocol-Version': '2.0.0' }; }

  override get publishing(): PublishingCapabilities | null {
    const p = this.cfg.publishing;
    return p ? { maxTextLength: p.maxTextLength ?? null, lookup: !!p.recentLookup, takedown: !!p.deleteUrl } : null;
  }

  /** The organisations the person administers (approved administrator role). */
  private async organisations(token: string): Promise<{ answer: Answer | null; urns: string[] }> {
    const a = await send(this.fetchImpl, this.cfg.profileUrl!, { method: 'GET', token, headers: this.headers(), timeoutMs: this.timeoutMs });
    const urns = ok(a) ? (((a.body as { elements?: unknown[] })?.elements ?? []) as { organization?: unknown }[])
      .map((e) => e.organization).filter((x): x is string => typeof x === 'string') : [];
    return { answer: a, urns };
  }

  override async getAccountProfile(token: string, ctx?: AccountContext): Promise<AccountProfile | null> {
    const { answer, urns } = await this.organisations(token);
    if (!answer) throw platformUnreachable();
    if (!ok(answer)) throw platformRefused('profile request');
    if (ctx?.externalAccountId) {
      const want = organisationUrn(ctx.externalAccountId);
      // The registered organisation, if the person administers it; otherwise another one, which the caller refuses as a mismatch.
      const found = urns.find((u) => u === want) ?? urns[0];
      if (!found) throw platformRefused('profile request (the person administers no organisation page)');
      return { externalAccountId: found === want ? ctx.externalAccountId : found };
    }
    if (urns.length !== 1) {
      throw new ApiProblem(409, 'accounts.platform_account_unspecified', `The person administers ${urns.length} organisation pages`,
        'Register the account with its organisation id (external_account_id) and connect again.');
    }
    return { externalAccountId: urns[0]! };
  }

  override async checkHealth(token: string, ctx?: AccountContext): Promise<HealthResult> {
    const { answer, urns } = await this.organisations(token);
    if (!answer) return { status: 'unreachable', detail: 'The platform did not answer' };
    if (answer.status === 401 || answer.status === 403) return { status: 'permission_lost', detail: `The platform refused the token (HTTP ${answer.status})` };
    if (!ok(answer)) return { status: 'unreachable', detail: `The platform answered HTTP ${answer.status}` };
    if (ctx?.externalAccountId && !urns.includes(organisationUrn(ctx.externalAccountId))) {
      return { status: 'permission_lost', detail: 'The person is no longer an administrator of the organisation page' };
    }
    return { status: 'healthy', detail: 'Organisation roles read', profile: ctx?.externalAccountId ? { externalAccountId: ctx.externalAccountId } : undefined };
  }

  override async publishContent(token: string, r: PublishRequest): Promise<PublishOutcome> {
    const p = this.cfg.publishing;
    if (!p) return { outcome: 'failed', code: 'publishing.not_supported', detail: `No publishing endpoint is configured for ${this.platform}`, retryable: false };
    if (r.media?.length) return { outcome: 'failed', code: 'publishing.media_unsupported', detail: 'LinkedIn images and videos are not built yet', retryable: false };
    if (!r.externalAccountId) return { outcome: 'failed', code: 'publishing.account_id_missing', detail: 'The organisation id is not known; reconnect the account', retryable: false };
    const commentary = escapeCommentary(r.text);
    if (p.maxTextLength && commentary.length > p.maxTextLength) {
      return { outcome: 'failed', code: 'publishing.content_too_long', detail: `${commentary.length} characters once escaped; ${this.platform} takes ${p.maxTextLength}`, retryable: false };
    }
    const a = await send(this.fetchImpl, p.publishUrl, { method: 'POST', token, headers: this.headers(), timeoutMs: this.publishTimeoutMs, json: {
      author: organisationUrn(r.externalAccountId), commentary, visibility: 'PUBLIC',
      distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false,
    } });
    if (!a) return { outcome: 'ambiguous', code: 'publishing.no_answer', detail: 'The platform did not answer; the post may have been made' };
    if (ok(a)) {
      const id = a.headers.get('x-restli-id') ?? (a.body as { id?: unknown } | null)?.id;
      if (typeof id !== 'string' || !id) return { outcome: 'ambiguous', code: 'publishing.no_post_id', detail: `HTTP ${a.status} without a post id` };
      return { outcome: 'published', externalId: id.slice(0, 300), url: p.postUrlTemplate ? postUrl(p.postUrlTemplate, id, r.externalAccountId) : undefined };
    }
    if (a.status === 429 || a.status === 503) {
      const after = retryAfter(a.headers);
      return { outcome: 'failed', code: a.status === 429 ? 'publishing.rate_limited' : 'publishing.platform_unavailable', detail: `HTTP ${a.status}`, retryable: true,
        ...(after ? { retryAfterSeconds: after } : {}) };
    }
    if ([408, 500, 502, 504].includes(a.status)) return { outcome: 'ambiguous', code: 'publishing.platform_error', detail: `HTTP ${a.status}` };
    if (a.status === 401 || a.status === 403) return { outcome: 'failed', code: 'publishing.authorisation_invalid', detail: `The platform refused the token (HTTP ${a.status})`, retryable: false };
    return { outcome: 'failed', code: 'publishing.content_rejected', detail: `The platform refused the post (HTTP ${a.status})`, retryable: false };
  }

  override async findPublication(token: string, _key: string, hint?: LookupHint): Promise<LookupResult> {
    const l = this.cfg.publishing?.recentLookup;
    if (!l || !hint?.text || !hint.since || !hint.externalAccountId) return { result: 'unknown', detail: 'No text, time or organisation to match the post against' };
    const a = await send(this.fetchImpl, l.url.split('{account}').join(encodeURIComponent(organisationUrn(hint.externalAccountId))),
      { method: 'GET', token, headers: this.headers(), timeoutMs: this.timeoutMs });
    if (!a) return { result: 'unknown', detail: 'The platform did not answer' };
    if (!ok(a)) return { result: 'unknown', detail: `HTTP ${a.status}` };
    const list = (a.body as { elements?: unknown })?.elements;
    if (!Array.isArray(list)) return { result: 'unknown', detail: 'The answer had no list of posts' };
    const id = matchRecent(list.map((x: Record<string, unknown>) => ({ id: x[l.idField], text: x[l.textField], time: l.timeField ? x[l.timeField] : undefined })),
      { ...hint, text: escapeCommentary(hint.text) });
    if (!id) return { result: 'not_found' };
    const tpl = this.cfg.publishing?.postUrlTemplate;
    return { result: 'found', externalId: id, url: tpl ? postUrl(tpl, id, hint.externalAccountId) : undefined };
  }

  override async deletePublication(token: string, externalId: string): Promise<TakedownResult> {
    const p = this.cfg.publishing;
    if (!p?.deleteUrl) return { result: 'unsupported', detail: `${this.platform} has no takedown endpoint configured` };
    const a = await send(this.fetchImpl, p.deleteUrl.split('{id}').join(encodeURIComponent(externalId)), { method: 'DELETE', token, headers: this.headers(), timeoutMs: this.publishTimeoutMs });
    if (ok(a) || a?.status === 404) return { result: 'removed' };
    return { result: 'failed', detail: a ? `HTTP ${a.status}` : 'The platform did not answer' };
  }
}
