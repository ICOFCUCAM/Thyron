import { CanActivate, ExecutionContext, Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Logger } from '@thyron/observability';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { IS_PUBLIC } from '../auth/decorators';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { ApiProblem } from '../http/problem';
import { LOGGER } from '../logger.provider';
import { METRICS, type MetricsRegistry } from '../metrics/registry';
import { MemoryRateCounter, PostgresRateCounter, rateHeaders, RequestTally, type RateCounter } from './rate-limit';

/** The response field that names the licence limits a change brought to their alert threshold. */
export const USAGE_WARNING_HEADER = 'Thyron-Usage-Warning';

export type CapacityState = 'ok' | 'warning' | 'unlimited';

/**
 * The point-of-use check of a licence limit (migration 0036,
 * commercial.assert_capacity): refuses with 409
 * `commercial.licence_limit_reached` when adding `add` of the metric would
 * pass a hard limit, and names the metric in the Thyron-Usage-Warning field
 * when the result reaches the limit's alert threshold. The database applies
 * the same rule again where the use is written (users, accounts, storage),
 * so a check here is about refusing early and warning, not the only guard.
 */
export async function checkCapacity(c: PoolClient, res: Response | null, tenantId: string, metric: string, add: number): Promise<CapacityState> {
  const state = (await c.query('SELECT commercial.assert_capacity($1, $2, $3) AS s', [tenantId, metric, add])).rows[0].s as CapacityState;
  if (state === 'warning' && res && !res.headersSent) {
    const prev = res.getHeader(USAGE_WARNING_HEADER);
    res.setHeader(USAGE_WARNING_HEADER, prev ? `${String(prev)}, ${metric}` : metric);
  }
  return state;
}

/** After a change was written: names the metric when its use reached the alert threshold of a limit. */
export async function warnAtThreshold(c: PoolClient, res: Response | null | undefined, tenantId: string, metric: string): Promise<boolean> {
  const alert = (await c.query('SELECT bool_or(alert) AS a FROM commercial.capacity_status($1) WHERE metric = $2', [tenantId, metric])).rows[0]?.a === true;
  if (alert && res && !res.headersSent) {
    const prev = res.getHeader(USAGE_WARNING_HEADER);
    res.setHeader(USAGE_WARNING_HEADER, prev ? `${String(prev)}, ${metric}` : metric);
  }
  return alert;
}

/**
 * Per-customer API rate limiting and request metering. Runs after
 * AuthGuard and RolesGuard, for customer requests only (staff and public
 * routes are not a customer's API use). The limit is the licence's
 * api_requests_per_minute, else API_RATE_LIMIT_PER_MINUTE; an exhausted
 * minute answers 429 `request.rate_limited` with Retry-After. Every
 * customer request is counted (except in a training sandbox workspace, M22),
 * and the counts are written to commercial.usage_records (api_requests)
 * every API_USAGE_FLUSH_MS.
 */
@Injectable()
export class TenantRateLimitGuard implements CanActivate, OnModuleInit, OnModuleDestroy {
  private readonly counter: RateCounter | null;
  private readonly limits = new Map<string, { limit: number; until: number }>();
  private readonly tally = new RequestTally();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly reflector: Reflector,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Inject(LOGGER) private readonly log: Logger,
    @Inject(METRICS) private readonly metrics: MetricsRegistry,
    private readonly db: DbService,
  ) {
    this.counter = cfg.API_RATE_LIMIT_BACKEND === 'off' ? null
      : cfg.API_RATE_LIMIT_BACKEND === 'memory' ? new MemoryRateCounter()
        : new PostgresRateCounter((sql, params) => this.db.transaction((c) => c.query(sql, params)));
  }

  onModuleInit() {
    this.timer = setInterval(() => { void this.flush(); }, this.cfg.API_USAGE_FLUSH_MS);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  private readonly sandboxes = new Map<string, { sandbox: boolean; until: number }>();

  /** Whether a workspace is a training sandbox (organisation.is_sandbox_workspace), cached like the limits. A workspace never becomes one later. */
  async isSandbox(workspaceId: string): Promise<boolean> {
    const now = Date.now();
    const hit = this.sandboxes.get(workspaceId);
    if (hit && hit.until > now) return hit.sandbox;
    const sandbox = (await this.db.transaction((c) => c.query('SELECT organisation.is_sandbox_workspace($1) AS s', [workspaceId]))).rows[0].s === true;
    if (this.sandboxes.size > 10_000) this.sandboxes.clear();
    this.sandboxes.set(workspaceId, { sandbox, until: now + this.cfg.API_RATE_LIMIT_CACHE_SECONDS * 1000 });
    return sandbox;
  }

  /** The tenant's limit, cached for API_RATE_LIMIT_CACHE_SECONDS. */
  async limitOf(tenantId: string): Promise<number> {
    const now = Date.now();
    const hit = this.limits.get(tenantId);
    if (hit && hit.until > now) return hit.limit;
    const r = (await this.db.transaction((c) => c.query('SELECT commercial.api_rate_limit($1) AS r', [tenantId]))).rows[0].r as number | null;
    const limit = r ?? this.cfg.API_RATE_LIMIT_PER_MINUTE;
    this.limits.set(tenantId, { limit, until: now + this.cfg.API_RATE_LIMIT_CACHE_SECONDS * 1000 });
    return limit;
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    const tenantId = req.principal?.tenantId;
    if (req.staff || !tenantId) return true;
    // A request in the training sandbox (M22) is not the customer's billable use: rate-limited, not metered.
    if (!(req.principal?.workspaceId && await this.isSandbox(req.principal.workspaceId))) this.tally.add(tenantId);
    if (!this.counter) return true;
    const limit = await this.limitOf(tenantId);
    const t = await this.counter.take(tenantId, limit);
    const headers = rateHeaders(limit, t);
    if (!t.allowed) {
      this.metrics.counter('thyron_api_rate_limited_total', 'Customer API requests refused for the licence\'s request rate').inc();
      throw new ApiProblem(429, 'request.rate_limited', 'Too many requests',
        `The licence allows ${limit} API requests a minute; try again in ${t.resetSeconds} s`, undefined, { ...headers, 'Retry-After': String(t.resetSeconds) });
    }
    const res = ctx.switchToHttp().getResponse<Response>();
    // A workspace API key (M21) may carry a lower limit of its own, counted per key within the licence's.
    if (req.apiKey?.ratePerMinute && req.apiKey.ratePerMinute < limit) {
      const own = req.apiKey.ratePerMinute;
      // Counted under the key's own id (a uuid, like the tenants' ids the counter keys on).
      const k = await this.counter.take(req.apiKey.keyId, own);
      const keyHeaders = rateHeaders(own, k);
      if (!k.allowed) {
        this.metrics.counter('thyron_api_rate_limited_total', 'Customer API requests refused for the licence\'s request rate').inc();
        throw new ApiProblem(429, 'request.rate_limited', 'Too many requests', `This API key allows ${own} requests a minute; try again in ${k.resetSeconds} s`,
          undefined, { ...keyHeaders, 'Retry-After': String(k.resetSeconds) });
      }
      for (const [h, v] of Object.entries(keyHeaders)) res.setHeader(h, v);
      return true;
    }
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    return true;
  }

  /** Writes the request counts since the last flush; what fails is kept for the next. */
  async flush(): Promise<number> {
    const entries = this.tally.drain();
    let written = 0;
    for (const [tenantId, n] of entries) {
      try {
        await this.db.withContext({ tenantId, workspaceId: null, actorId: '00000000-0000-0000-0000-000000000000', scope: 'tenant' }, (c) =>
          c.query(`INSERT INTO commercial.usage_records (tenant_id, metric, quantity, source) VALUES ($1, 'api_requests', $2, 'api')`, [tenantId, n]));
        written += 1;
      } catch (err) {
        this.tally.restore([[tenantId, n]]);
        this.log.warn({ err, tenant_id: tenantId }, 'API usage could not be written; kept for the next flush');
      }
    }
    return written;
  }
}
