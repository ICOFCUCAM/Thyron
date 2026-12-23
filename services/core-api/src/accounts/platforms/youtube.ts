import {
  fillSince, matchRecent, OAuthConnector, pick, postUrl,
  type LookupHint, type LookupResult, type OAuthConnectorConfig, type PublishingCapabilities, type PublishOutcome, type PublishRequest, type TakedownResult,
} from '../connector-core';
import { firstLine, ok, send, type Answer } from './http';

/**
 * YouTube through the YouTube Data API v3 (profile youtube-data-v3). The
 * OAuth half is the generic one, with offline access for a refresh token.
 * What the generic connector cannot express: a video only, uploaded in a
 * resumable session (metadata first, then the file to the session address),
 * the title kept apart from the description, quota errors, and the
 * visibility (private while the project is unaudited).
 *
 * The file is read from THYRON's media store (an https address; plain http
 * only outside production, for the simulator) and streamed to YouTube.
 */
const TITLE_MAX = 100;

export interface YouTubeOptions { visibility: string; allowHttpMedia: boolean; maxMediaBytes: number }

export function youtubeTitle(r: { title?: string | null; text: string }): string {
  return (r.title?.trim() || firstLine(r.text, TITLE_MAX)).slice(0, TITLE_MAX);
}

function reason(a: Answer): string | undefined {
  return (pick(a.body, 'error.errors.0.reason') as string | undefined) ?? (pick(a.body, 'error.status') as string | undefined);
}

export class YouTubeConnector extends OAuthConnector {
  constructor(platform: string, cfg: OAuthConnectorConfig, private readonly opts: YouTubeOptions,
              fetchImpl: typeof fetch = fetch, timeoutMs = 10_000, publishTimeoutMs = 120_000) {
    super(platform, cfg, fetchImpl, timeoutMs, publishTimeoutMs);
  }

  override get publishing(): PublishingCapabilities | null {
    const p = this.cfg.publishing;
    return p ? { maxTextLength: p.maxTextLength ?? null, lookup: !!p.recentLookup, takedown: !!p.deleteUrl, requiresMedia: true } : null;
  }

  private refusal(a: Answer | null, mayHavePosted: boolean): PublishOutcome {
    if (!a) return mayHavePosted ? { outcome: 'ambiguous', code: 'publishing.no_answer', detail: 'The platform did not answer; the video may have been made' }
      : { outcome: 'failed', code: 'publishing.platform_unavailable', detail: 'The platform did not answer', retryable: true };
    const why = reason(a);
    if (why === 'quotaExceeded' || why === 'rateLimitExceeded' || why === 'userRateLimitExceeded' || a.status === 429) {
      // The daily quota resets at midnight Pacific time; try again in an hour rather than guess the hour.
      return { outcome: 'failed', code: 'publishing.rate_limited', detail: `The platform's quota is used up (${why ?? a.status})`, retryable: true, retryAfterSeconds: 3600 };
    }
    if (why === 'uploadLimitExceeded') return { outcome: 'failed', code: 'publishing.rate_limited', detail: 'The channel reached its upload limit', retryable: true, retryAfterSeconds: 86400 };
    if (a.status === 401 || why === 'forbidden' || why === 'insufficientPermissions' || why === 'authError') {
      return { outcome: 'failed', code: 'publishing.authorisation_invalid', detail: `The platform refused the token (${why ?? a.status})`, retryable: false };
    }
    if (a.status >= 500 || a.status === 408) {
      return mayHavePosted ? { outcome: 'ambiguous', code: 'publishing.platform_error', detail: `HTTP ${a.status}` }
        : { outcome: 'failed', code: 'publishing.platform_unavailable', detail: `HTTP ${a.status}`, retryable: true };
    }
    return { outcome: 'failed', code: 'publishing.content_rejected', detail: `The platform refused the video (${why ?? `HTTP ${a.status}`})`, retryable: false };
  }

  override async publishContent(token: string, r: PublishRequest): Promise<PublishOutcome> {
    const p = this.cfg.publishing;
    if (!p) return { outcome: 'failed', code: 'publishing.not_supported', detail: `No publishing endpoint is configured for ${this.platform}`, retryable: false };
    const video = r.media?.filter((m) => m.kind === 'video') ?? [];
    if (video.length !== 1 || (r.media?.length ?? 0) !== 1) {
      return { outcome: 'failed', code: 'publishing.media_required', detail: 'YouTube publishes exactly one video per post', retryable: false };
    }
    const title = youtubeTitle(r);
    if (/[<>]/.test(title) || /[<>]/.test(r.text)) {
      return { outcome: 'failed', code: 'publishing.content_rejected', detail: 'YouTube does not accept < or > in titles and descriptions', retryable: false };
    }
    const m = video[0]!;
    if (!/^https:\/\//.test(m.url) && !(this.opts.allowHttpMedia && /^http:\/\//.test(m.url))) {
      return { outcome: 'failed', code: 'publishing.media_unavailable', detail: 'The video must be at an https address', retryable: false };
    }
    // The file, from THYRON's media store. Nothing exists at the platform yet.
    let bytes: Uint8Array;
    try {
      const res = await this.fetchImpl(m.url, { redirect: 'error', signal: AbortSignal.timeout(this.publishTimeoutMs) });
      if (!res.ok) return { outcome: 'failed', code: 'publishing.media_unavailable', detail: `The media store answered HTTP ${res.status}`, retryable: res.status >= 500 };
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch {
      return { outcome: 'failed', code: 'publishing.media_unavailable', detail: 'The media store did not answer', retryable: true };
    }
    if (bytes.byteLength === 0 || bytes.byteLength > this.opts.maxMediaBytes) {
      return { outcome: 'failed', code: 'publishing.media_rejected', detail: `The video is ${bytes.byteLength} bytes`, retryable: false };
    }
    // Step 1: the upload session, with the metadata. No video exists until the file is sent.
    const init = await send(this.fetchImpl, p.publishUrl, { method: 'POST', token, timeoutMs: this.timeoutMs,
      headers: { 'X-Upload-Content-Type': m.mimeType ?? 'video/*', 'X-Upload-Content-Length': String(bytes.byteLength) },
      json: { snippet: { title, description: r.text }, status: { privacyStatus: this.opts.visibility, selfDeclaredMadeForKids: false } } });
    if (!ok(init)) return this.refusal(init, false);
    const session = init.headers.get('location');
    if (!session || !/^https?:\/\//.test(session) || (/^http:\/\//.test(session) && !this.opts.allowHttpMedia)) {
      return { outcome: 'failed', code: 'publishing.platform_unavailable', detail: 'No upload session address', retryable: true };
    }
    // Step 2: the file. From here an unclear answer may mean the video was made.
    const up = await send(this.fetchImpl, session, { method: 'PUT', token, bytes, timeoutMs: this.publishTimeoutMs,
      headers: { 'Content-Type': m.mimeType ?? 'application/octet-stream' } });
    if (!ok(up)) return this.refusal(up, true);
    const id = (up.body as { id?: unknown } | null)?.id;
    if (typeof id !== 'string' || !id) return { outcome: 'ambiguous', code: 'publishing.no_post_id', detail: `HTTP ${up.status} without a video id` };
    return { outcome: 'published', externalId: id.slice(0, 300), url: p.postUrlTemplate ? postUrl(p.postUrlTemplate, id, r.externalAccountId) : undefined };
  }

  /**
   * Searches the channel's newest videos for the title. Search results can
   * lag behind an upload, so a video not found is reported as unknown, never
   * as "no post": the job is not uploaded again without a person checking.
   */
  override async findPublication(token: string, _key: string, hint?: LookupHint): Promise<LookupResult> {
    const l = this.cfg.publishing?.recentLookup;
    if (!l || !hint?.text || !hint.since) return { result: 'unknown', detail: 'No title or time to match the video against' };
    const a = await send(this.fetchImpl, fillSince(l.url, hint.since), { method: 'GET', token, timeoutMs: this.timeoutMs });
    if (!ok(a)) return { result: 'unknown', detail: a ? `HTTP ${a.status}` : 'The platform did not answer' };
    const list = pick(a.body, l.listField);
    if (!Array.isArray(list)) return { result: 'unknown', detail: 'The answer had no list of videos' };
    const id = matchRecent(list.map((x) => ({ id: pick(x, l.idField), text: pick(x, l.textField), time: l.timeField ? pick(x, l.timeField) : undefined })),
      { ...hint, text: youtubeTitle({ title: hint.title, text: hint.text }) });
    if (!id) return { result: 'unknown', detail: 'Not among the channel\'s newest videos (search can lag)' };
    const tpl = this.cfg.publishing?.postUrlTemplate;
    return { result: 'found', externalId: id, url: tpl ? postUrl(tpl, id, hint.externalAccountId) : undefined };
  }

  override async deletePublication(token: string, externalId: string): Promise<TakedownResult> {
    const p = this.cfg.publishing;
    if (!p?.deleteUrl) return { result: 'unsupported', detail: `${this.platform} has no takedown endpoint configured` };
    const a = await send(this.fetchImpl, p.deleteUrl.split('{id}').join(encodeURIComponent(externalId)), { method: 'DELETE', token, timeoutMs: this.publishTimeoutMs });
    if (ok(a) || a?.status === 404) return { result: 'removed' };
    return { result: 'failed', detail: a ? `HTTP ${a.status}` : 'The platform did not answer' };
  }
}
