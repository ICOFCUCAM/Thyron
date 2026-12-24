import { Inject, Injectable, Optional } from '@nestjs/common';
import { METRICS, type MetricsRegistry } from '../metrics/registry';

export const TENANT_CACHE_SETTINGS = Symbol('TENANT_CACHE_SETTINGS');

export interface TenantCacheSettings {
  /** 0: nothing is cached. */
  ttlSeconds: number;
  maxEntries: number;
}

/**
 * Whose data an entry is: every part of the request context that row-level
 * security reads (the tenant, the workspace and the scope) and the roles
 * that chose the route's rows. An entry is only ever returned to a request
 * with the same scope; with `perUser`, to the same person only.
 */
export interface CacheScope {
  tenantId: string;
  workspaceId: string | null;
  scope: 'tenant' | 'workspace';
  roles: readonly string[];
  userId?: string;
  perUser?: boolean;
}

const PART = /^[A-Za-z0-9._:-]{1,200}$/;

/** The cache key: tenant first, never empty, so no key can be shared by two tenants. */
export function cacheKey(s: CacheScope, name: string, params: Record<string, string | number | null | undefined> = {}): string {
  if (!s.tenantId || !PART.test(s.tenantId)) throw new Error('a cached aggregate belongs to a tenant');
  if (s.workspaceId !== null && !PART.test(s.workspaceId)) throw new Error('invalid workspace');
  if (s.perUser && !s.userId) throw new Error('a per-user entry needs the user');
  if (!/^[a-z][a-z0-9_.]{0,80}$/.test(name)) throw new Error('invalid cache name');
  const p = Object.keys(params).sort().map((k) => `${k}=${encodeURIComponent(String(params[k] ?? ''))}`).join('&');
  return JSON.stringify([s.tenantId, s.workspaceId ?? '', s.scope, [...s.roles].sort().join(','), s.perUser ? s.userId : '', name, p]);
}

interface Entry { expires: number; value: Promise<unknown> }

/**
 * Short-lived aggregates for dashboards (M22 workstream C, review item 218),
 * per tenant and workspace, in this process's memory only: never in a
 * shared store, never across tenants (the key starts with the tenant and
 * holds the whole row-level-security context). Concurrent requests for the
 * same missing entry wait for one computation. A failed computation is not
 * kept. The entitlement and role checks of a route run on every request,
 * outside the cache.
 */
@Injectable()
export class TenantCache {
  private readonly entries = new Map<string, Entry>();

  constructor(@Inject(TENANT_CACHE_SETTINGS) private readonly settings: TenantCacheSettings,
              @Optional() @Inject(METRICS) private readonly metrics: MetricsRegistry | null = null) {}

  get enabled(): boolean { return this.settings.ttlSeconds > 0; }

  async get<T>(scope: CacheScope, name: string, params: Record<string, string | number | null | undefined>, compute: () => Promise<T>): Promise<T> {
    const key = cacheKey(scope, name, params);
    if (!this.enabled) return compute();
    const now = Date.now();
    const hit = this.entries.get(key);
    if (hit && hit.expires > now) {
      // Most recently used last, so the oldest is evicted first.
      this.entries.delete(key);
      this.entries.set(key, hit);
      this.count(name, 'hit');
      return hit.value as Promise<T>;
    }
    this.count(name, 'miss');
    const value = compute();
    this.entries.set(key, { expires: now + this.settings.ttlSeconds * 1000, value });
    value.catch(() => { if (this.entries.get(key)?.value === value) this.entries.delete(key); });
    while (this.entries.size > this.settings.maxEntries) this.entries.delete(this.entries.keys().next().value!);
    return value;
  }

  /** Drops every entry of a tenant (for example after a change the dashboard must show at once). */
  forgetTenant(tenantId: string) {
    for (const k of [...this.entries.keys()]) if ((JSON.parse(k) as string[])[0] === tenantId) this.entries.delete(k);
  }

  get size(): number { return this.entries.size; }

  private count(name: string, outcome: 'hit' | 'miss') {
    this.metrics?.counter('thyron_dashboard_cache_requests_total', 'Dashboard aggregate requests, by aggregate and whether the per-tenant cache answered', { cache: name, outcome }).inc();
  }
}
