import type { CollectedDocument } from './document';
import type { EgressFetcher, EgressMeter } from './egress';
import type { HostRateLimiter } from './rate-limit';
import type { RobotsCache } from './robots';

export type CollectorType = 'feed' | 'web_page' | 'platform_api';

/** A due source as the worker's queue hands it out (intelligence.claim_due_sources, migration 0034). */
export interface DueSource {
  sourceId: string;
  tenantId: string;
  workspaceId: string;
  publicSourceId: string;
  /** ISO 3166-1 code of the registry entry's national environment (a metrics label). */
  countryCode: string;
  collectorType: CollectorType;
  endpointUrl: string;
  allowedHosts: string[];
  platformCode: string | null;
  language: string | null;
  reliability: string;
  credibilityBaseline: number;
  minIntervalSeconds: number;
  maxRequestsPerHour: number;
  maxBytes: number | null;
  etag: string | null;
  lastModified: string | null;
}

/** What a collector may use: the egress-controlled fetcher, robots.txt and the per-host limit. */
export interface CollectorContext {
  fetcher: EgressFetcher;
  robots: RobotsCache;
  limiter: HostRateLimiter;
  meter: EgressMeter;
  /** Stop early (the process is shutting down). */
  signal: AbortSignal;
}

export interface CollectResult {
  /** Nothing changed since the last run (HTTP 304). */
  notModified: boolean;
  documents: CollectedDocument[];
  etag: string | null;
  lastModified: string | null;
}

/**
 * A collector type (specification 19 §2 step 4). Each fetches only through
 * the context's fetcher, so the egress allow-list, the size and type limits
 * and the rate limit always apply; feeds and pages honour robots.txt.
 * Throws CollectorRefusal or CollectorFailure.
 */
export interface Collector {
  readonly type: CollectorType;
  collect(source: DueSource, ctx: CollectorContext): Promise<CollectResult>;
}

/** At most this many items are taken from one fetch. */
export const MAX_ITEMS_PER_RUN = 500;
