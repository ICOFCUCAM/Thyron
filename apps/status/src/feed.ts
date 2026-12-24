/**
 * The status page's data (M22): the feed the core API publishes (GET
 * /status/feed, or the static copy the reliability worker puts at
 * STATUS_PUBLISH_URL) and the e-mail subscription calls. Nothing else is
 * read; no sign-in, no cookie, no tracking.
 */
export interface StatusConfig {
  /** Where the published feed is read (a static JSON file); otherwise the API's /status/feed. */
  feedUrl?: string;
  /** The core API (…/api/v1), for e-mail subscriptions; without it the page offers none. */
  apiBaseUrl?: string;
}

export type Localised = Partial<Record<string, string>>;
export interface FeedComponent { code: string; status: string; automated_status?: string; checked_at?: string | null }
export interface FeedUpdate { status: string; message: Localised; at: string }
export interface FeedIncident {
  id: string; reference: string; impact: string; status: string; components: string[]; title: Localised;
  started_at: string; resolved_at: string | null; published_at: string; updates: FeedUpdate[];
}
export interface Feed { generated_at: string; components: FeedComponent[]; incidents: FeedIncident[] }

export class NotConfigured extends Error {}

const httpsOrLocal = (u: string) => {
  try {
    const url = new URL(u, location.href);
    return url.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(url.hostname);
  } catch { return false; }
};

/** Reads /config.json. A missing file, or one naming nothing usable, means the page is not configured (nothing is published). */
export async function loadConfig(fetchFn: typeof fetch = fetch): Promise<StatusConfig> {
  let raw: unknown;
  try {
    const res = await fetchFn('/config.json', { cache: 'no-store', credentials: 'omit' });
    if (!res.ok) throw new NotConfigured('no config');
    raw = await res.json();
  } catch { throw new NotConfigured('no config'); }
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: StatusConfig = {};
  if (typeof c.feedUrl === 'string' && httpsOrLocal(c.feedUrl)) out.feedUrl = c.feedUrl;
  if (typeof c.apiBaseUrl === 'string' && httpsOrLocal(c.apiBaseUrl)) out.apiBaseUrl = c.apiBaseUrl.replace(/\/+$/, '');
  if (!out.feedUrl && !out.apiBaseUrl) throw new NotConfigured('nothing configured');
  return out;
}

function isFeed(x: unknown): x is Feed {
  const f = x as Feed;
  return !!f && typeof f === 'object' && Array.isArray(f.components) && Array.isArray(f.incidents) && typeof f.generated_at === 'string';
}

/** The feed; the API wraps it in { data }, the published copy does not. 404 status.not_enabled is "not configured". */
export async function loadFeed(config: StatusConfig, fetchFn: typeof fetch = fetch, signal?: AbortSignal): Promise<Feed> {
  const url = config.feedUrl ?? `${config.apiBaseUrl}/status/feed`;
  const res = await fetchFn(url, { cache: 'no-store', credentials: 'omit', headers: { accept: 'application/json' }, ...(signal ? { signal } : {}) });
  if (res.status === 404) throw new NotConfigured('feed not published');
  if (!res.ok) throw new Error(`feed ${res.status}`);
  const body: unknown = await res.json();
  const feed = body && typeof body === 'object' && 'data' in body ? (body as { data: unknown }).data : body;
  if (!isFeed(feed)) throw new Error('not a status feed');
  return feed;
}

export type SubscriptionOutcome = 'confirmation_sent' | 'confirmed' | 'unsubscribed' | 'link_invalid' | 'not_enabled' | 'invalid' | 'too_many' | 'failed';

async function post(config: StatusConfig, path: string, body: unknown, fetchFn: typeof fetch): Promise<SubscriptionOutcome> {
  if (!config.apiBaseUrl) return 'not_enabled';
  let res: Response;
  try {
    res = await fetchFn(`${config.apiBaseUrl}${path}`, { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  } catch { return 'failed'; }
  if (res.ok) {
    const j = (await res.json().catch(() => ({}))) as { data?: { status?: string } };
    const s = j.data?.status;
    return s === 'confirmation_sent' || s === 'confirmed' || s === 'unsubscribed' ? s : 'failed';
  }
  const p = (await res.json().catch(() => ({}))) as { code?: string };
  if (p.code === 'status.link_invalid') return 'link_invalid';
  if (p.code === 'status.not_enabled') return 'not_enabled';
  if (res.status === 429) return 'too_many';
  if (res.status === 400) return 'invalid';
  return 'failed';
}

export const subscribe = (config: StatusConfig, email: string, language: string, components: string[] | null, fetchFn: typeof fetch = fetch) =>
  post(config, '/status/subscriptions', { email, language, ...(components && components.length ? { components } : {}) }, fetchFn);
export const confirmSubscription = (config: StatusConfig, token: string, fetchFn: typeof fetch = fetch) => post(config, '/status/subscriptions/confirmation', { token }, fetchFn);
export const cancelSubscription = (config: StatusConfig, token: string, fetchFn: typeof fetch = fetch) => post(config, '/status/subscriptions/cancellation', { token }, fetchFn);

/** The link's secret, from the address's fragment (never sent to a server by the browser, never logged). */
export function tokenFromHash(hash: string): string | null {
  const t = hash.replace(/^#/, '');
  return /^[A-Za-z0-9_-]{43}$/.test(t) ? t : null;
}

/** The text in the reader's language, else in the first language it was written in. */
export function pick(text: Localised | undefined, language: string, order: readonly string[]): string {
  if (!text) return '';
  return text[language] ?? order.map((l) => text[l]).find(Boolean) ?? Object.values(text).find(Boolean) ?? '';
}

/** The worst status of all components: what the page's banner says. */
export function overall(components: readonly FeedComponent[]): 'operational' | 'degraded' | 'outage' | 'maintenance' | 'unknown' {
  const s = new Set(components.map((c) => c.status));
  if (s.has('outage')) return 'outage';
  if (s.has('degraded')) return 'degraded';
  if (s.has('maintenance')) return 'maintenance';
  if (components.length && [...s].every((x) => x === 'operational')) return 'operational';
  return 'unknown';
}
