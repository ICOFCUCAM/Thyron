/**
 * Requests per host per rolling hour, in this process. The database spaces
 * runs of a source by its minimum interval (collector_state.next_due_at);
 * this limit also counts robots.txt and redirects, and every source that
 * shares a host. Each worker process keeps its own count, so with n workers
 * a host can see up to n times the limit: set the registry's limit with the
 * deployment's worker count in mind (docs/intelligence/collector-operations.md).
 */
export class HostRateLimiter {
  private readonly seen = new Map<string, number[]>();
  constructor(private readonly now: () => number = Date.now, private readonly windowMs = 3600_000) {}

  /** Takes one request for `host` if fewer than `perHour` were taken in the last hour. */
  take(host: string, perHour: number): boolean {
    const t = this.now();
    const list = (this.seen.get(host) ?? []).filter((x) => x > t - this.windowMs);
    if (list.length >= perHour) {
      this.seen.set(host, list);
      return false;
    }
    list.push(t);
    this.seen.set(host, list);
    return true;
  }
}
