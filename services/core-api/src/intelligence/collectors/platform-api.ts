import type { CollectedDocument } from './document';
import { decodeText } from './egress';
import { CollectorFailure, CollectorRefusal } from './errors';
import { MAX_ITEMS_PER_RUN, type CollectResult, type Collector, type CollectorContext, type DueSource } from './types';

/**
 * A platform's official public-data API (specification 19 §2: collectors
 * fetch through official APIs). One adapter per platform, keyed by the
 * platform code of global.platforms. THYRON holds no platform registration
 * yet: which platforms, and their developer registrations and credentials,
 * are the owner's decision. Until an adapter is registered for a platform,
 * a registry entry naming it is refused as `no_platform_adapter`.
 *
 * An adapter fetches only through the context's fetcher (egress allow-list,
 * limits), reads public data only, never posts, follows, likes or replies
 * (03 §4; THR-080 to THR-082), and returns documents marking whether the
 * author is a person.
 */
export interface PlatformPublicApi {
  readonly platformCode: string;
  list(source: DueSource, ctx: CollectorContext): Promise<CollectResult>;
}

export class PlatformApiCollector implements Collector {
  readonly type = 'platform_api' as const;
  private readonly adapters: Map<string, PlatformPublicApi>;
  constructor(adapters: PlatformPublicApi[] = []) {
    this.adapters = new Map(adapters.map((a) => [a.platformCode, a]));
  }

  get platforms(): string[] {
    return [...this.adapters.keys()].sort();
  }

  collect(s: DueSource, ctx: CollectorContext): Promise<CollectResult> {
    const a = s.platformCode ? this.adapters.get(s.platformCode) : undefined;
    if (!a) return Promise.reject(new CollectorRefusal('no_platform_adapter', `no public-data API adapter is registered for platform ${s.platformCode ?? '(none)'}`));
    return a.list(s, ctx);
  }
}

interface SimulatedPost { id: string; text: string; created_at: string; lang?: string | null; url?: string | null; author_kind?: 'person' | 'organisation' }

/**
 * The simulated platform (development and tests only): a public-data API
 * of the shape most platforms offer, `GET <endpoint>?since=<ISO time>`
 * answering `{"data": [{"id", "text", "created_at", "lang", "url",
 * "author_kind"}], "next": <url or null>}` in JSON, paged by `next` (at most
 * five pages). No credentials. It stands in for the real adapters until the
 * owner chooses platforms; its platform code is whatever the deployment's
 * catalogue lists for it (configuration COLLECTOR_SIMULATED_PLATFORM).
 */
export class SimulatedPlatformApi implements PlatformPublicApi {
  constructor(readonly platformCode: string) {}

  async list(s: DueSource, ctx: CollectorContext): Promise<CollectResult> {
    const opts = { sourceHosts: s.allowedHosts, limiter: ctx.limiter, maxRequestsPerHour: s.maxRequestsPerHour, accept: ['application/json'],
      maxBytes: s.maxBytes ?? undefined };
    const documents: CollectedDocument[] = [];
    let next: string | null = s.endpointUrl;
    for (let page = 0; next && page < 5 && documents.length < MAX_ITEMS_PER_RUN; page++) {
      if (ctx.signal.aborted) break;
      const r = await ctx.fetcher.fetch(next, opts, ctx.meter);
      let body: { data?: unknown; next?: unknown };
      try {
        body = JSON.parse(decodeText(r.body, r.charset)) as typeof body;
      } catch {
        throw new CollectorFailure('parse_error', 'the platform answered with invalid JSON', r.status);
      }
      if (!Array.isArray(body.data)) throw new CollectorFailure('parse_error', 'the platform answer has no data list', r.status);
      for (const p of body.data as SimulatedPost[]) {
        if (documents.length >= MAX_ITEMS_PER_RUN) break;
        if (!p || typeof p.id !== 'string' || typeof p.text !== 'string') continue;
        const t = Date.parse(String(p.created_at));
        documents.push({ collector: 'platform_api', sourceUrl: s.endpointUrl, itemUrl: typeof p.url === 'string' ? p.url : null, itemId: p.id.slice(0, 200),
          title: null, publishedAt: Number.isNaN(t) ? null : new Date(t).toISOString(), language: typeof p.lang === 'string' ? p.lang : s.language,
          text: p.text, authorKind: p.author_kind === 'organisation' ? 'organisation' : 'person' });
      }
      next = typeof body.next === 'string' && body.next ? new URL(body.next, r.url).toString() : null;
    }
    return { notModified: false, documents, etag: null, lastModified: null };
  }
}
