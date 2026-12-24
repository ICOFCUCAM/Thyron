import type { PublishingConfig } from '../connector-core';

/**
 * Platform profiles (specification 04 §7; M17). Each profile is a template of
 * a platform's official API: its OAuth endpoints, the scopes THYRON asks for,
 * its publishing endpoints and the platform's limits and test modes. A profile
 * is data, applied only when the operator names it for a platform
 * (CONNECTOR_<PLATFORM>_PROFILE) together with THYRON's own registration
 * (client id and secret, from the credential store); nothing is configured by
 * default, and no platform is preferred.
 *
 * Endpoints may contain {version} (the API version THYRON's registration is
 * on, CONNECTOR_<PLATFORM>_API_VERSION: required where versions expire, so a
 * stale version is never assumed), {account} (the platform's id of the
 * connected page, organisation or channel), {id}, {key} and {since}.
 *
 * Source of the facts: the platforms' public developer documentation as
 * known to THYRON engineering on the date in `facts.recorded`. The official
 * documentation could not be fetched while this was written (no network
 * access to the platforms' sites), so every profile carries `facts.verified:
 * false` until someone checks it against the live documentation and the
 * platform's developer console at registration (docs/platforms/README.md).
 */
export interface PreviewFacts {
  fold: { phone: number | null; desktop: number | null };
  /** clickable: a link in the text opens; card: the first link also shows a preview card; shortened: every link counts as `linkLength` characters; not_clickable: links in the text do not open. */
  links: 'clickable' | 'card' | 'shortened' | 'not_clickable';
  linkLength?: number;
  /** The media THYRON publishes there (0: the adapter publishes the text only; photos and videos on that platform are not built yet). */
  media: { images: number; videos: number; required: boolean };
  /** The post has a separate title (video platforms). */
  title: boolean;
  /** The box THYRON's rendition for this platform fits in (pixels), and a video's longest duration (seconds), where the platform takes media. */
  rendition?: { maxWidth: number; maxHeight: number; maxVideoSeconds?: number };
}

export type AdapterKind = 'generic' | 'meta_pages' | 'meta_instagram' | 'linkedin' | 'youtube' | 'tiktok';

export interface PlatformProfile {
  /** The profile's id, named in CONNECTOR_<PLATFORM>_PROFILE. */
  id: string;
  /** The platform code (global.platforms) the profile is for; the settings' <PLATFORM> must be this code. */
  platformCode: string;
  adapter: AdapterKind;
  /** Pattern an API version must match, when the endpoints contain {version}. */
  versionPattern?: string;
  oauth: {
    authorizeUrl: string; tokenUrl: string; revokeUrl?: string; profileUrl?: string;
    profileIdField: string; profileNameField?: string;
    clientIdParam: string; clientAuth: 'basic' | 'body'; scopeSeparator?: string;
    authorizeParams?: Record<string, string>;
    /** The scopes THYRON asks for; the registration may be approved for fewer (CONNECTOR_<PLATFORM>_SCOPES). */
    scopes: string[];
  };
  publishing?: PublishingConfig;
  /** Adapter settings. `visibility` is who sees a post: the platforms' test modes allow only private posts. */
  options?: { visibility?: string; visibilities?: string[]; [k: string]: unknown };
  /**
   * How a post looks and what it may carry (M21 platform previews): where the
   * platform folds long text behind "see more" on a phone and on a desktop,
   * how links appear, and the media a post takes. Unverified like the rest of
   * the facts.
   */
  preview?: PreviewFacts;
  facts: {
    recorded: string;
    verified: boolean;
    /** Where to check each fact. */
    documentation: string[];
    pkce: string;
    tokens: string;
    publishing: string;
    media: string;
    rateLimits: string;
    sandbox: string;
    review: string;
  };
}

const RECORDED = '2026-12-23';

export const PLATFORM_PROFILES: readonly PlatformProfile[] = Object.freeze([
  {
    id: 'meta-facebook-pages',
    platformCode: 'facebook',
    adapter: 'meta_pages',
    versionPattern: '^v[0-9]{1,3}\\.[0-9]$',
    oauth: {
      authorizeUrl: 'https://www.facebook.com/{version}/dialog/oauth',
      tokenUrl: 'https://graph.facebook.com/{version}/oauth/access_token',
      revokeUrl: 'https://graph.facebook.com/{version}/me/permissions',
      profileUrl: 'https://graph.facebook.com/{version}/{account}?fields=id,name,access_token',
      profileIdField: 'id', profileNameField: 'name',
      clientIdParam: 'client_id', clientAuth: 'body', scopeSeparator: ',',
      scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'],
    },
    publishing: {
      publishUrl: 'https://graph.facebook.com/{version}/{account}/feed', textField: 'message', idField: 'id',
      postUrlTemplate: 'https://www.facebook.com/{id}',
      recentLookup: { url: 'https://graph.facebook.com/{version}/{account}/posts?fields=id,message,created_time&since={since}&limit=25',
        listField: 'data', idField: 'id', textField: 'message', timeField: 'created_time' },
      deleteUrl: 'https://graph.facebook.com/{version}/{id}',
      maxTextLength: 63206,
    },
    preview: { fold: { phone: 480, desktop: 480 }, links: 'card', media: { images: 0, videos: 0, required: false }, title: false },
    facts: {
      recorded: RECORDED, verified: false,
      documentation: ['https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow',
        'https://developers.facebook.com/docs/pages-api/posts', 'https://developers.facebook.com/docs/graph-api/overview/rate-limiting',
        'https://developers.facebook.com/docs/app-review'],
      pkce: 'The manual login flow accepts code_challenge and code_challenge_method (S256); check that the app\'s login settings allow it.',
      tokens: 'The code gives a short-lived user token (about 1 to 2 hours), exchanged server-side for a long-lived one (about 60 days, grant_type=fb_exchange_token). A page token read with a long-lived user token does not expire. There are no refresh tokens: the account is reconnected before the user token expires.',
      publishing: 'POST /{page-id}/feed with message, using the page token; the answer is {id}. DELETE /{post-id} removes it. There is no idempotency key: an uncertain attempt is reconciled by reading /{page-id}/posts and matching the exact text.',
      media: 'Photos through /{page-id}/photos and videos through /{page-id}/videos (not used yet: THYRON content has no media).',
      rateLimits: 'Business use case rate limits per page, reported in the X-Business-Use-Case-Usage header (estimated_time_to_regain_access, minutes). Throttling answers error codes 4, 17, 32, 80001 or 613.',
      sandbox: 'An app in Development mode works only for people with a role on the app (administrators, developers, testers) and their pages: THYRON tests with its own test page. No review is needed for that.',
      review: 'Going Live with pages_manage_posts, pages_read_engagement and pages_show_list needs App Review (screencast of the flow, privacy policy, data deletion address) and Business Verification of THYRON\'s Meta business portfolio.',
    },
  },
  {
    id: 'meta-instagram',
    platformCode: 'instagram',
    adapter: 'meta_instagram',
    versionPattern: '^v[0-9]{1,3}\\.[0-9]$',
    oauth: {
      authorizeUrl: 'https://www.facebook.com/{version}/dialog/oauth',
      tokenUrl: 'https://graph.facebook.com/{version}/oauth/access_token',
      revokeUrl: 'https://graph.facebook.com/{version}/me/permissions',
      profileUrl: 'https://graph.facebook.com/{version}/{account}?fields=id,username',
      profileIdField: 'id', profileNameField: 'username',
      clientIdParam: 'client_id', clientAuth: 'body', scopeSeparator: ',',
      scopes: ['instagram_basic', 'instagram_content_publish', 'pages_show_list', 'pages_read_engagement'],
    },
    publishing: {
      publishUrl: 'https://graph.facebook.com/{version}/{account}/media', textField: 'caption', idField: 'id',
      recentLookup: { url: 'https://graph.facebook.com/{version}/{account}/media?fields=id,caption,timestamp,permalink&limit=25',
        listField: 'data', idField: 'id', textField: 'caption', timeField: 'timestamp' },
      maxTextLength: 2200,
    },
    options: { pollIntervalMs: 3000, maxPolls: 40 },
    preview: { fold: { phone: 125, desktop: 125 }, links: 'not_clickable', media: { images: 1, videos: 1, required: true }, title: false,
      rendition: { maxWidth: 1440, maxHeight: 1800, maxVideoSeconds: 900 } },
    facts: {
      recorded: RECORDED, verified: false,
      documentation: ['https://developers.facebook.com/docs/instagram-platform/content-publishing',
        'https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit'],
      pkce: 'As for Facebook Login (the Instagram professional account is reached through its linked Facebook page).',
      tokens: 'As for Facebook Pages: a long-lived user token of a person who manages the linked page; no refresh tokens.',
      publishing: 'Two steps: POST /{ig-user-id}/media (image_url or video_url with media_type REELS, and caption) makes a container; a video container is polled (status_code) until FINISHED; POST /{ig-user-id}/media_publish with creation_id publishes it. Text-only posts are not possible. The API does not delete published media: a withdrawn post is removed in the Instagram app.',
      media: 'JPEG images and MP4 videos at a public https address Instagram fetches. One item per post here; carousels are not built yet.',
      rateLimits: 'At most 100 API-published posts per account per rolling 24 hours (content_publishing_limit), plus the Graph API rate limits.',
      sandbox: 'Development mode, with an Instagram professional account linked to a page managed by someone with a role on the app.',
      review: 'App Review for instagram_basic and instagram_content_publish (and the page permissions), with Business Verification.',
    },
  },
  {
    id: 'x-api-v2',
    platformCode: 'x',
    adapter: 'generic',
    oauth: {
      authorizeUrl: 'https://x.com/i/oauth2/authorize',
      tokenUrl: 'https://api.x.com/2/oauth2/token',
      revokeUrl: 'https://api.x.com/2/oauth2/revoke',
      profileUrl: 'https://api.x.com/2/users/me',
      profileIdField: 'data.id', profileNameField: 'data.username',
      clientIdParam: 'client_id', clientAuth: 'basic',
      scopes: ['tweet.read', 'tweet.write', 'users.read', 'offline.access'],
    },
    publishing: {
      publishUrl: 'https://api.x.com/2/tweets', textField: 'text', idField: 'data.id',
      postUrlTemplate: 'https://x.com/i/web/status/{id}',
      recentLookup: { url: 'https://api.x.com/2/users/{account}/tweets?max_results=20&tweet.fields=created_at&start_time={since_iso}',
        listField: 'data', idField: 'id', textField: 'text', timeField: 'created_at' },
      // Mentions of the account itself (the social inbox, M21): GET /2/users/{id}/mentions.
      interactions: { url: 'https://api.x.com/2/users/{account}/mentions?max_results=50&tweet.fields=created_at,author_id,in_reply_to_user_id&start_time={since_iso}',
        listField: 'data', idField: 'id', textField: 'text', timeField: 'created_at', authorField: 'author_id', kind: 'mention' },
      deleteUrl: 'https://api.x.com/2/tweets/{id}',
      maxTextLength: 280,
    },
    preview: { fold: { phone: null, desktop: null }, links: 'shortened', linkLength: 23, media: { images: 0, videos: 0, required: false }, title: false },
    facts: {
      recorded: RECORDED, verified: false,
      documentation: ['https://docs.x.com/resources/fundamentals/authentication/oauth-2-0/authorization-code',
        'https://docs.x.com/x-api/posts/creation-of-a-post', 'https://docs.x.com/x-api/fundamentals/rate-limits'],
      pkce: 'OAuth 2.0 authorisation code with PKCE is required; a confidential client authenticates with HTTP Basic at the token endpoint.',
      tokens: 'Access tokens last 2 hours; offline.access gives a refresh token (each refresh returns a new one).',
      publishing: 'POST /2/tweets with text; the answer is {data: {id, text}}. DELETE /2/tweets/{id}. No idempotency key: an uncertain attempt is reconciled by reading the account\'s recent posts and matching the exact text.',
      media: 'Media upload is a separate endpoint (not used yet).',
      rateLimits: 'Per user and per app, by access tier; answers 429 with x-rate-limit-reset. The posting allowance depends on the plan THYRON buys.',
      sandbox: 'No sandbox: tests use a dedicated THYRON test account on the real platform, with protected posts.',
      review: 'A developer account and a project with an app; the plan (paid tiers or usage-based) sets the limits. No separate app review.',
    },
  },
  {
    id: 'linkedin-community-management',
    platformCode: 'linkedin',
    adapter: 'linkedin',
    versionPattern: '^[0-9]{6}$',
    oauth: {
      authorizeUrl: 'https://www.linkedin.com/oauth/v2/authorization',
      tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
      revokeUrl: 'https://www.linkedin.com/oauth/v2/revoke',
      profileUrl: 'https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED',
      profileIdField: 'organization',
      clientIdParam: 'client_id', clientAuth: 'body',
      scopes: ['w_organization_social', 'r_organization_social', 'rw_organization_admin'],
    },
    publishing: {
      publishUrl: 'https://api.linkedin.com/rest/posts', textField: 'commentary', idField: 'id',
      postUrlTemplate: 'https://www.linkedin.com/feed/update/{id}',
      recentLookup: { url: 'https://api.linkedin.com/rest/posts?author={account}&q=author&count=20&sortBy=CREATED',
        listField: 'elements', idField: 'id', textField: 'commentary', timeField: 'createdAt' },
      deleteUrl: 'https://api.linkedin.com/rest/posts/{id}',
      maxTextLength: 3000,
    },
    preview: { fold: { phone: 140, desktop: 210 }, links: 'card', media: { images: 0, videos: 0, required: false }, title: false },
    facts: {
      recorded: RECORDED, verified: false,
      documentation: ['https://learn.microsoft.com/linkedin/shared/authentication/authorization-code-flow',
        'https://learn.microsoft.com/linkedin/marketing/community-management/shares/posts-api',
        'https://learn.microsoft.com/linkedin/marketing/versioning'],
      pkce: 'The web flow authenticates the client with its secret; PKCE parameters are sent and must be checked (LinkedIn documents PKCE for native clients).',
      tokens: 'Access tokens last about 60 days; refresh tokens (about a year) only for apps LinkedIn has enabled for them.',
      publishing: 'POST /rest/posts with author (organisation URN), commentary, visibility and distribution, headers LinkedIn-Version (YYYYMM) and X-Restli-Protocol-Version 2.0.0; the post URN comes back in the x-restli-id header. Reserved characters in commentary are escaped. DELETE /rest/posts/{urn}.',
      media: 'Images and videos go through the Images and Videos APIs first (not used yet).',
      rateLimits: 'Daily per application and per member limits, shown in the developer portal; answers 429.',
      sandbox: 'The Community Management API starts in its Development tier: THYRON tests with its own LinkedIn page, where THYRON staff are page administrators.',
      review: 'Access to the Community Management API is requested in the developer portal (company page verified by a page administrator, use-case form); the Standard tier needs a further review with a screencast.',
    },
  },
  {
    id: 'youtube-data-v3',
    platformCode: 'youtube',
    adapter: 'youtube',
    oauth: {
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      revokeUrl: 'https://oauth2.googleapis.com/revoke',
      profileUrl: 'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
      profileIdField: 'items.0.id', profileNameField: 'items.0.snippet.title',
      clientIdParam: 'client_id', clientAuth: 'body',
      authorizeParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
      scopes: ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly',
        'https://www.googleapis.com/auth/youtube.force-ssl'],
    },
    publishing: {
      publishUrl: 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      textField: 'description', idField: 'id',
      postUrlTemplate: 'https://www.youtube.com/watch?v={id}',
      recentLookup: { url: 'https://www.googleapis.com/youtube/v3/search?part=snippet&forMine=true&type=video&order=date&maxResults=10',
        listField: 'items', idField: 'id.videoId', textField: 'snippet.title', timeField: 'snippet.publishedAt' },
      deleteUrl: 'https://www.googleapis.com/youtube/v3/videos?id={id}',
      maxTextLength: 5000,
    },
    options: { visibility: 'private', visibilities: ['private', 'unlisted', 'public'] },
    preview: { fold: { phone: 100, desktop: 157 }, links: 'clickable', media: { images: 0, videos: 1, required: true }, title: true,
      rendition: { maxWidth: 1920, maxHeight: 1920 } },
    facts: {
      recorded: RECORDED, verified: false,
      documentation: ['https://developers.google.com/identity/protocols/oauth2/web-server',
        'https://developers.google.com/youtube/v3/guides/uploading_a_video', 'https://developers.google.com/youtube/v3/determine_quota_cost',
        'https://developers.google.com/youtube/v3/docs/videos/insert'],
      pkce: 'Supported (code_challenge with S256) in the web-server flow, alongside the client secret.',
      tokens: 'Access tokens last about an hour; access_type=offline with prompt=consent gives a refresh token. While the consent screen is in Testing, refresh tokens expire after 7 days.',
      publishing: 'Video only: a resumable upload (POST to the upload endpoint with the snippet and status, then PUT of the file to the session address); the answer is the video resource. DELETE /youtube/v3/videos?id=. No idempotency key: an uncertain upload is reconciled by searching the channel\'s newest videos for the title.',
      media: 'One video file per post, read by THYRON from its own media store and uploaded.',
      rateLimits: 'A daily quota per Google Cloud project (10,000 units by default); an upload costs many units (1,600 when recorded). Answers 403 quotaExceeded; the quota resets at midnight Pacific time.',
      sandbox: 'Videos uploaded by an unverified project are locked private until the project passes the YouTube API Services audit, so the test mode is private uploads to THYRON\'s own test channel, with the consent screen in Testing (up to 100 listed test users).',
      review: 'Google OAuth verification of the sensitive scopes (privacy policy, home page on a verified domain, demonstration video), and the YouTube API Services audit and quota extension form for public uploads and more quota.',
    },
  },
  {
    id: 'tiktok-content-posting',
    platformCode: 'tiktok',
    adapter: 'tiktok',
    oauth: {
      authorizeUrl: 'https://www.tiktok.com/v2/auth/authorize/',
      tokenUrl: 'https://open.tiktokapis.com/v2/oauth/token/',
      revokeUrl: 'https://open.tiktokapis.com/v2/oauth/revoke/',
      profileUrl: 'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name',
      profileIdField: 'data.user.open_id', profileNameField: 'data.user.display_name',
      clientIdParam: 'client_key', clientAuth: 'body', scopeSeparator: ',',
      scopes: ['user.info.basic', 'video.publish', 'video.list'],
    },
    publishing: {
      publishUrl: 'https://open.tiktokapis.com/v2/post/publish/video/init/', textField: 'title', idField: 'data.publish_id',
      recentLookup: { url: 'https://open.tiktokapis.com/v2/video/list/?fields=id,title,create_time',
        listField: 'data.videos', idField: 'id', textField: 'title', timeField: 'create_time' },
      maxTextLength: 2200,
    },
    options: { visibility: 'SELF_ONLY', visibilities: ['SELF_ONLY', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'PUBLIC_TO_EVERYONE'],
      pollIntervalMs: 5000, maxPolls: 24 },
    preview: { fold: { phone: 80, desktop: 150 }, links: 'not_clickable', media: { images: 35, videos: 1, required: true }, title: false,
      rendition: { maxWidth: 1080, maxHeight: 1920, maxVideoSeconds: 600 } },
    facts: {
      recorded: RECORDED, verified: false,
      documentation: ['https://developers.tiktok.com/doc/login-kit-web', 'https://developers.tiktok.com/doc/content-posting-api-reference-direct-post',
        'https://developers.tiktok.com/doc/content-sharing-guidelines', 'https://developers.tiktok.com/doc/oauth-user-access-token-management'],
      pkce: 'Login Kit for web takes client_key, a comma-separated scope list and state; PKCE is documented for desktop and mobile and must be checked for web.',
      tokens: 'Access tokens last 24 hours; refresh tokens about 365 days. The client key and secret go in the form body.',
      publishing: 'Direct Post: query creator_info (privacy options, posting allowed), then POST /v2/post/publish/video/init/ (or /content/init/ for photos) with post_info and source_info PULL_FROM_URL, then poll /v2/post/publish/status/fetch/. The API does not delete posts. No idempotency key: an uncertain post is reconciled through /v2/video/list/ (video.list scope) by title.',
      media: 'Videos or photos at an https address on a domain or URL prefix THYRON has verified with TikTok.',
      rateLimits: 'Per user token (init about 6 requests a minute) and a daily cap of posts per creator; answers 429 or error codes such as spam_risk_too_many_posts.',
      sandbox: 'A Sandbox in the developer portal with up to 10 target users; until the app passes TikTok\'s audit, posts are private (SELF_ONLY) and only a few users a day can post.',
      review: 'App review for Login Kit and the Content Posting API (Direct Post), then the Direct Post audit against the content sharing guidelines (the posting screen must show the creator\'s privacy choices) to post publicly.',
    },
  },
]);

export function findProfile(id: string): PlatformProfile | undefined {
  return PLATFORM_PROFILES.find((p) => p.id === id);
}
