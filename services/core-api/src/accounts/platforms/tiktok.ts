import {
  matchRecent, OAuthConnector, pick,
  type LookupHint, type LookupResult, type OAuthConnectorConfig, type PublishingCapabilities, type PublishOutcome, type PublishRequest, type TakedownResult,
} from '../connector-core';
import { ok, retryAfter, send, sleep, type Answer } from './http';

/**
 * TikTok through the Content Posting API, Direct Post (profile
 * tiktok-content-posting). The OAuth half is the generic one (client_key,
 * a comma-separated scope list, the key and secret in the form body). What
 * the generic connector cannot express: the creator's privacy options read
 * before each post, an init call that has TikTok fetch the media from
 * THYRON's verified address, the status polled until the post is complete,
 * and errors reported as error.code inside a 2xx or 4xx answer.
 *
 * Until THYRON's app passes TikTok's audit, only private (SELF_ONLY) posts
 * are possible; the visibility is a setting and is checked against what the
 * creator is offered.
 */
export interface TikTokOptions { visibility: string; pollIntervalMs: number; maxPolls: number; allowHttpMedia: boolean }

const errCode = (a: Answer) => (pick(a.body, 'error.code') as string | undefined) ?? undefined;
const RATE = new Set(['rate_limit_exceeded', 'spam_risk_too_many_posts', 'spam_risk_user_banned_from_posting', 'reached_active_user_cap']);
const AUTH = new Set(['access_token_invalid', 'scope_not_authorized', 'scope_permission_missed', 'token_not_authorized_for_specified_endpoint']);

export class TikTokConnector extends OAuthConnector {
  private readonly base: string;
  constructor(platform: string, cfg: OAuthConnectorConfig, private readonly opts: TikTokOptions,
              fetchImpl: typeof fetch = fetch, timeoutMs = 10_000, publishTimeoutMs = 30_000) {
    super(platform, cfg, fetchImpl, timeoutMs, publishTimeoutMs);
    this.base = (cfg.publishing?.publishUrl ?? cfg.tokenUrl).replace(/\/v2\/.*$/, '');
  }

  override get publishing(): PublishingCapabilities | null {
    const p = this.cfg.publishing;
    return p ? { maxTextLength: p.maxTextLength ?? null, lookup: !!p.recentLookup, takedown: false, requiresMedia: true } : null;
  }

  private refusal(a: Answer | null, mayHavePosted: boolean): PublishOutcome {
    if (!a) return mayHavePosted ? { outcome: 'ambiguous', code: 'publishing.no_answer', detail: 'The platform did not answer; the post may have been made' }
      : { outcome: 'failed', code: 'publishing.platform_unavailable', detail: 'The platform did not answer', retryable: true };
    const code = errCode(a);
    if (a.status === 429 || (code && RATE.has(code))) {
      return { outcome: 'failed', code: 'publishing.rate_limited', detail: `The platform limits posting (${code ?? a.status})`, retryable: true,
        retryAfterSeconds: retryAfter(a.headers) ?? (code === 'spam_risk_too_many_posts' || code === 'reached_active_user_cap' ? 86400 : 60) };
    }
    if (a.status === 401 || (code && AUTH.has(code))) return { outcome: 'failed', code: 'publishing.authorisation_invalid', detail: `The platform refused the token (${code ?? a.status})`, retryable: false };
    if (a.status >= 500 || a.status === 408) {
      return mayHavePosted ? { outcome: 'ambiguous', code: 'publishing.platform_error', detail: `HTTP ${a.status}` }
        : { outcome: 'failed', code: 'publishing.platform_unavailable', detail: `HTTP ${a.status}`, retryable: true };
    }
    // For example unaudited_client_can_only_post_to_private_accounts, url_ownership_unverified, privacy_level_option_mismatch.
    return { outcome: 'failed', code: 'publishing.content_rejected', detail: `The platform refused the post (${code ?? `HTTP ${a.status}`})`, retryable: false };
  }

  private api(path: string, token: string, json: unknown, timeoutMs = this.timeoutMs) {
    return send(this.fetchImpl, `${this.base}${path}`, { method: 'POST', token, json, timeoutMs });
  }

  override async publishContent(token: string, r: PublishRequest): Promise<PublishOutcome> {
    const p = this.cfg.publishing;
    if (!p) return { outcome: 'failed', code: 'publishing.not_supported', detail: `No publishing endpoint is configured for ${this.platform}`, retryable: false };
    const media = r.media ?? [];
    const videos = media.filter((m) => m.kind === 'video');
    const images = media.filter((m) => m.kind === 'image');
    if (media.length === 0 || (videos.length > 0 && media.length !== 1) || images.length > 35) {
      return { outcome: 'failed', code: 'publishing.media_required', detail: 'TikTok publishes one video, or up to 35 photos, per post', retryable: false };
    }
    if (media.some((m) => !/^https:\/\//.test(m.url) && !(this.opts.allowHttpMedia && /^http:\/\//.test(m.url)))) {
      return { outcome: 'failed', code: 'publishing.media_unavailable', detail: 'TikTok fetches media only from verified https addresses', retryable: false };
    }
    // The creator's options, read before every post (TikTok's content sharing guidelines).
    const info = await this.api('/v2/post/publish/creator_info/query/', token, {});
    if (!ok(info) || (errCode(info) && errCode(info) !== 'ok')) return this.refusal(info, false);
    const options = pick(info.body, 'data.privacy_level_options');
    if (Array.isArray(options) && !options.includes(this.opts.visibility)) {
      return { outcome: 'failed', code: 'publishing.content_rejected', detail: `The creator cannot post with visibility ${this.opts.visibility}`, retryable: false };
    }
    const init = videos.length === 1
      ? await this.api('/v2/post/publish/video/init/', token, {
        post_info: { title: r.text, privacy_level: this.opts.visibility, disable_comment: false, disable_duet: false, disable_stitch: false },
        source_info: { source: 'PULL_FROM_URL', video_url: videos[0]!.url } }, this.publishTimeoutMs)
      : await this.api('/v2/post/publish/content/init/', token, {
        post_info: { title: (r.title ?? '').slice(0, 90), description: r.text, privacy_level: this.opts.visibility },
        source_info: { source: 'PULL_FROM_URL', photo_images: images.map((m) => m.url), photo_cover_index: 0 },
        post_mode: 'DIRECT_POST', media_type: 'PHOTO' }, this.publishTimeoutMs);
    // TikTok may have accepted a post it did not confirm.
    if (!ok(init) || (errCode(init) && errCode(init) !== 'ok')) return this.refusal(init, true);
    const publishId = pick(init.body, 'data.publish_id');
    if (typeof publishId !== 'string' || !publishId) return { outcome: 'ambiguous', code: 'publishing.no_post_id', detail: `HTTP ${init.status} without a publish id` };
    for (let i = 0; i < this.opts.maxPolls; i++) {
      const s = await this.api('/v2/post/publish/status/fetch/', token, { publish_id: publishId });
      const status = ok(s) ? pick(s.body, 'data.status') : undefined;
      if (status === 'PUBLISH_COMPLETE') {
        const ids = pick(s!.body, 'data.publicaly_available_post_id');
        const postId = Array.isArray(ids) && ids.length ? String(ids[0]) : null;
        return { outcome: 'published', externalId: (postId ?? publishId).slice(0, 300) };
      }
      if (status === 'FAILED') {
        return { outcome: 'failed', code: 'publishing.content_rejected', detail: `The platform could not publish (${String(pick(s!.body, 'data.fail_reason') ?? 'no reason')})`, retryable: false };
      }
      await sleep(this.opts.pollIntervalMs);
    }
    // Accepted and still processing: TikTok's publish id is the receipt; the post completes at the platform.
    return { outcome: 'published', externalId: publishId.slice(0, 300) };
  }

  /**
   * Looks among the creator's videos for the text. A post can still be
   * processing when the lookup runs, so a post not found is reported as
   * unknown, never as "no post": it is not posted again without a person.
   */
  override async findPublication(token: string, _key: string, hint?: LookupHint): Promise<LookupResult> {
    const l = this.cfg.publishing?.recentLookup;
    if (!l || !hint?.text || !hint.since) return { result: 'unknown', detail: 'No text or time to match the post against' };
    const a = await send(this.fetchImpl, l.url, { method: 'POST', token, json: { max_count: 20 }, timeoutMs: this.timeoutMs });
    if (!ok(a)) return { result: 'unknown', detail: a ? `HTTP ${a.status}` : 'The platform did not answer' };
    const list = pick(a.body, l.listField);
    if (!Array.isArray(list)) return { result: 'unknown', detail: 'The answer had no list of videos' };
    const id = matchRecent(list.map((x) => ({ id: pick(x, l.idField), text: pick(x, l.textField), time: l.timeField ? pick(x, l.timeField) : undefined })), hint);
    return id ? { result: 'found', externalId: id } : { result: 'unknown', detail: 'Not among the creator\'s videos (it may still be processing)' };
  }

  override async deletePublication(): Promise<TakedownResult> {
    return { result: 'unsupported', detail: 'The TikTok API does not delete posts; remove the post in the TikTok app' };
  }
}
