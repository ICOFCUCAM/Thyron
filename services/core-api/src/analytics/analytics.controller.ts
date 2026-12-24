import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { ReadDbService } from '../db/read-db.service';
import { TenantCache } from '../db/tenant-cache';
import { MonitoringRunner } from '../intelligence/monitoring.runner';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';

/** The report catalogue (migration 0020). No voter, persuasion or person report exists (I-018). */
export const REPORT_TYPES = ['communications_summary', 'publishing_activity', 'monitoring_summary'] as const;
const PERIODS = { last_7_days: 7, last_30_days: 30, last_90_days: 90 } as const;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,128}$/;
const ReportCreate = z.strictObject({
  workspace_id: z.guid(), report_type: z.enum(REPORT_TYPES), title: z.string().trim().min(1).max(200),
  period_start: z.iso.datetime({ offset: true }).optional(), period_end: z.iso.datetime({ offset: true }).optional(),
});
const REPORT = `r.id, r.workspace_id, r.report_type, r.title, r.period_start, r.period_end, r.storage_ref, NULL::text AS download_url, r.status, r.error,
  r.requested_by, r.created_at, r.finished_at`;
const READERS = ['analyst', 'client_admin'];

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });

function periodOf(q: Record<string, unknown>): { period: keyof typeof PERIODS; days: number } {
  const v = q.period === undefined ? 'last_30_days' : String(q.period);
  if (v === 'custom') throw Problems.validation([{ field: '/period', message: 'a custom period is reported through POST /analytics/reports' }]);
  if (!(v in PERIODS)) throw Problems.validation([{ field: '/period', message: 'is not a reporting period' }]);
  return { period: v as keyof typeof PERIODS, days: PERIODS[v as keyof typeof PERIODS] };
}

/** Sums or null: a metric the platform never reported is unknown, not zero. */
const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));

async function requireModule(c: PoolClient) {
  if (!(await c.query(`SELECT security.module_enabled('analytics') AS ok`)).rows[0].ok) {
    throw new ApiProblem(403, 'commercial.module_not_enabled', 'The analytics module is not enabled for this workspace');
  }
}

/**
 * Analytics (specification 01 §3.7, 07 §3.7; ADR-0032; F-012). Everything is
 * an aggregate of the workspace's own data: publications, official accounts,
 * approvals and the metrics the platforms report for the workspace's own
 * accounts. Nothing here names a person, and a metric the platform does not
 * provide is null, never zero. Reports come from a fixed catalogue and are
 * built by the monitoring worker in the database.
 */
@Controller('api/v1/analytics')
export class AnalyticsController {
  constructor(private readonly db: DbService, private readonly runner: MonitoringRunner,
              private readonly read: ReadDbService, private readonly cache: TenantCache) {}

  @Get('overview')
  @Roles('analyst', 'client_admin', 'editorial_manager')
  async overview(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { period, days } = periodOf(q);
    if (!p.workspaceId) throw Problems.workspaceRequired();
    // Read-only: on the read replica where there is one (M22). The module check runs on every request;
    // the totals are kept for a few seconds per tenant, workspace, scope and roles where the deployment allows.
    return envelope(req, await this.read.withReadContext(ctxOf(p), async (c) => {
      await requireModule(c);
      return this.cache.get(p, 'analytics.overview', { period }, async () => {
        const r = (await c.query(
          `SELECT (SELECT count(*) FROM publishing.receipts x JOIN publishing.jobs j ON j.id = x.job_id
                    WHERE j.workspace_id = $1 AND x.published_at >= now() - make_interval(days => $2))::int AS publications,
                  (SELECT count(*) FROM accounts.social_accounts s WHERE s.workspace_id = $1 AND s.connection_status = 'connected')::int AS accounts_connected,
                  (SELECT count(*) FROM editorial.review_requests r WHERE r.workspace_id = $1 AND r.status = 'open')::int AS pending_approvals,
                  (SELECT count(*) FROM publishing.jobs j WHERE j.workspace_id = $1 AND j.status = 'failed'
                    AND j.created_at >= now() - make_interval(days => $2))::int AS failed_jobs,
                  (SELECT sum(m.value) FROM analytics.metrics m WHERE m.workspace_id = $1 AND m.metric_code = 'impressions'
                    AND m.measured_at >= now() - make_interval(days => $2)) AS impressions,
                  (SELECT sum(m.value) FROM analytics.metrics m WHERE m.workspace_id = $1 AND m.metric_code = 'engagements'
                    AND m.measured_at >= now() - make_interval(days => $2)) AS engagements,
                  now() AS last_updated`, [p.workspaceId, days])).rows[0];
        return { workspace_id: p.workspaceId, period, publications: r.publications, accounts_connected: r.accounts_connected,
          pending_approvals: r.pending_approvals, failed_jobs: r.failed_jobs, impressions: n(r.impressions), engagements: n(r.engagements), last_updated: r.last_updated };
      });
    }));
  }

  @Get('accounts')
  @Roles(...READERS)
  async accounts(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { period, days } = periodOf(q);
    const { limit, after } = parsePage(q);
    const rows = await this.read.withReadContext(ctxOf(p), async (c) => {
      await requireModule(c);
      return this.accountRows(c, days, after, null, limit + 1);
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.account_id);
    return envelope(req, page.map((r) => this.accountMetrics(r, period)), { nextCursor });
  }

  @Get('accounts/:accountId')
  @Roles(...READERS)
  async account(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('accountId') id: string, @Query() q: Record<string, unknown>) {
    if (!isUuid(id)) throw Problems.validation([{ field: 'accountId', message: 'must be a UUID' }]);
    const { period, days } = periodOf(q);
    const row = await this.read.withReadContext(ctxOf(p), async (c) => {
      await requireModule(c);
      return (await this.accountRows(c, days, null, id, 1))[0];
    });
    if (!row) throw Problems.notFound();
    return envelope(req, this.accountMetrics(row, period));
  }

  @Get('content')
  @Roles('analyst', 'editorial_manager')
  async content(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { period, days } = periodOf(q);
    const { limit, after } = parsePage(q);
    const rows = await this.read.withReadContext(ctxOf(p), async (c) => {
      await requireModule(c);
      return (await c.query(
        `SELECT a.id AS asset_id,
                (SELECT count(*) FROM publishing.receipts x JOIN publishing.jobs j ON j.id = x.job_id JOIN content.versions v ON v.id = j.version_id
                  WHERE v.asset_id = a.id AND x.published_at >= now() - make_interval(days => $1))::int AS publications,
                (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = a.tenant_id AND m.workspace_id = a.workspace_id AND m.asset_id = a.id AND m.metric_code = 'impressions'
                  AND m.measured_at >= now() - make_interval(days => $1)) AS impressions,
                (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = a.tenant_id AND m.workspace_id = a.workspace_id AND m.asset_id = a.id AND m.metric_code = 'engagements'
                  AND m.measured_at >= now() - make_interval(days => $1)) AS engagements, now() AS last_updated
           FROM content.assets a WHERE ($2::uuid IS NULL OR a.id > $2::uuid) ORDER BY a.id LIMIT $3`, [days, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.asset_id);
    return envelope(req, page.map((r) => ({ asset_id: r.asset_id, period, publications: r.publications, impressions: n(r.impressions),
      engagements: n(r.engagements), last_updated: r.last_updated })), { nextCursor });
  }

  @Get('reports')
  @Roles(...READERS)
  async reports(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${REPORT} FROM analytics.reports r WHERE ($1::uuid IS NULL OR r.id > $1::uuid) ORDER BY r.id LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('reports/:reportId')
  @Roles(...READERS)
  async report(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('reportId') id: string) {
    if (!isUuid(id)) throw Problems.validation([{ field: 'reportId', message: 'must be a UUID' }]);
    const row = await this.db.withContext(ctxOf(p), async (c) => (await c.query(`SELECT ${REPORT}, r.data FROM analytics.reports r WHERE r.id = $1`, [id])).rows[0]);
    if (!row) throw Problems.notFound();
    return envelope(req, row);
  }

  /** Queues a report from the catalogue; the worker builds it. A retried request with the same Idempotency-Key returns the same report. */
  @Post('reports')
  @HttpCode(202)
  @Roles('analyst')
  async generate(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const key = req.header('idempotency-key');
    if (!key || !IDEMPOTENCY_KEY.test(key)) throw Problems.validation([{ field: 'Idempotency-Key', message: 'is required: 8 to 128 letters, digits or . _ : -' }]);
    const b = parseBody(ReportCreate, body);
    const end = b.period_end ? new Date(b.period_end) : new Date();
    const start = b.period_start ? new Date(b.period_start) : new Date(end.getTime() - 30 * 86400000);
    if (!(end > start)) throw Problems.validation([{ field: '/period_end', message: 'must be after period_start' }]);
    const out = await this.db.withContext(ctxOf(p), async (c) => {
      const existing = (await c.query(`SELECT ${REPORT} FROM analytics.reports r WHERE r.idempotency_key = $1`, [key])).rows[0];
      if (existing) {
        if (existing.report_type === b.report_type && existing.workspace_id === b.workspace_id && existing.title === b.title) return { report: existing, replayed: true };
        throw new ApiProblem(409, 'request.idempotency_conflict', 'The Idempotency-Key was used for a different request');
      }
      const id = (await c.query(`INSERT INTO analytics.reports (tenant_id, workspace_id, report_type, title, period_start, period_end, idempotency_key, requested_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`, [p.tenantId, b.workspace_id, b.report_type, b.title, start, end, key, p.userId])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'analytics.report.requested', objectType: 'analytics_report', objectId: id, workspaceId: b.workspace_id,
        details: { report_type: b.report_type, period_start: start, period_end: end } });
      return { report: (await c.query(`SELECT ${REPORT} FROM analytics.reports r WHERE r.id = $1`, [id])).rows[0], replayed: false };
    });
    if (!out.replayed) this.runner.nudge();
    return envelope(req, out.report);
  }

  private async accountRows(c: PoolClient, days: number, after: string | null, only: string | null, limit: number) {
    return (await c.query(
      `SELECT s.id AS account_id,
              (SELECT count(*) FROM publishing.receipts x JOIN publishing.jobs j ON j.id = x.job_id
                WHERE j.account_id = s.id AND x.published_at >= now() - make_interval(days => $1))::int AS publications,
              (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = s.tenant_id AND m.workspace_id = s.workspace_id AND m.account_id = s.id AND m.metric_code = 'impressions'
                AND m.measured_at >= now() - make_interval(days => $1)) AS impressions,
              (SELECT sum(m.value) FROM analytics.metrics m WHERE m.tenant_id = s.tenant_id AND m.workspace_id = s.workspace_id AND m.account_id = s.id AND m.metric_code = 'engagements'
                AND m.measured_at >= now() - make_interval(days => $1)) AS engagements,
              (SELECT max(m.measured_at) FROM analytics.metrics m WHERE m.tenant_id = s.tenant_id AND m.workspace_id = s.workspace_id AND m.account_id = s.id) AS measured_at, now() AS now
         FROM accounts.social_accounts s
        WHERE ($2::uuid IS NULL OR s.id > $2::uuid) AND ($3::uuid IS NULL OR s.id = $3::uuid) ORDER BY s.id LIMIT $4`, [days, after, only, limit])).rows;
  }

  private accountMetrics(r: Record<string, unknown>, period: string) {
    return { account_id: r.account_id, period, metrics: { publications: r.publications, impressions: n(r.impressions), engagements: n(r.engagements) },
      source: r.measured_at ? 'platform_api' : 'thyron', last_updated: r.measured_at ?? r.now };
  }
}
