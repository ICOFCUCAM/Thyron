/**
 * Per-customer API rate limiting (specification 11 §4.3: the licence's API
 * requests per minute). Fixed one-minute windows: simple, cheap and exact
 * per window, at the cost of allowing up to twice the rate across a window
 * boundary (a sliding window would need more state per request).
 *
 * Two counters, chosen by API_RATE_LIMIT_BACKEND:
 * - `memory`: a map in this process. No round trip, but each replica counts
 *   alone, so N replicas allow up to N times the licensed rate.
 * - `postgres`: security.api_rate_take (migration 0036), an upsert on an
 *   unlogged table shared by every replica: one limit for the deployment, at
 *   one short database round trip per request. Unlogged: a crash forgets the
 *   current minute's counts, which only ever lets more requests through.
 * A shared in-memory store (Redis or similar) would avoid the database round
 * trip; THYRON does not run one, so the database is the shared counter.
 */
export interface Take { allowed: boolean; used: number; resetSeconds: number }
export interface RateCounter { take(key: string, limit: number): Promise<Take> }

export class MemoryRateCounter implements RateCounter {
  private readonly windows = new Map<string, { start: number; n: number }>();
  constructor(private readonly windowSeconds = 60, private readonly now: () => number = Date.now) {}

  async take(key: string, limit: number): Promise<Take> {
    const ms = this.windowSeconds * 1000;
    const t = this.now();
    const start = Math.floor(t / ms) * ms;
    let w = this.windows.get(key);
    if (!w || w.start !== start) {
      w = { start, n: 0 };
      this.windows.set(key, w);
      if (this.windows.size > 10_000) for (const [k, v] of this.windows) if (v.start < start) this.windows.delete(k);
    }
    w.n += 1;
    return { allowed: w.n <= limit, used: w.n, resetSeconds: Math.max(1, Math.ceil((start + ms - t) / 1000)) };
  }
}

/** The database call is given by the caller (a client in the tenant's context is not needed: the function keys on the tenant id). */
export class PostgresRateCounter implements RateCounter {
  constructor(private readonly query: (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>) {}

  async take(key: string, limit: number): Promise<Take> {
    const r = (await this.query('SELECT allowed, used, reset_seconds FROM security.api_rate_take($1, $2)', [key, limit])).rows[0]!;
    return { allowed: Boolean(r.allowed), used: Number(r.used), resetSeconds: Number(r.reset_seconds) };
  }
}

/** RateLimit-* fields (IETF draft) for a response. */
export function rateHeaders(limit: number, t: Take): Record<string, string> {
  return { 'RateLimit-Limit': String(limit), 'RateLimit-Remaining': String(Math.max(0, limit - t.used)), 'RateLimit-Reset': String(t.resetSeconds) };
}

/** Request counts per tenant since the last flush, for commercial.usage_records (metric api_requests). */
export class RequestTally {
  private counts = new Map<string, number>();
  add(tenant: string, n = 1) { this.counts.set(tenant, (this.counts.get(tenant) ?? 0) + n); }
  drain(): [string, number][] {
    const out = [...this.counts.entries()];
    this.counts = new Map();
    return out;
  }
  /** Puts back what a failed flush could not write. */
  restore(entries: [string, number][]) { for (const [t, n] of entries) this.add(t, n); }
}
