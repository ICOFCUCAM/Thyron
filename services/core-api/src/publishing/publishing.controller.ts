import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CONNECTORS, type ConnectorRegistry } from '../accounts/connectors';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { PublishingRunner } from './runner';

const STATUS = ['queued', 'started', 'completed', 'failed', 'ambiguous', 'cancelled'] as const;
const PublishingRequest = z.strictObject({
  content_version_id: z.guid(), account_ids: z.array(z.guid()).min(1).max(50).refine((a) => new Set(a).size === a.length, 'must not repeat an account'),
  approval_reference: z.guid(), campaign_id: z.guid().optional(), schedule_at: z.iso.datetime({ offset: true }).optional(),
});
const CancelRequest = z.strictObject({ reason: z.string().trim().min(5).max(1000) });
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,128}$/;

const JOB = `j.id, j.workspace_id, j.campaign_id, j.version_id, j.account_id, j.approval_id, j.idempotency_key, j.status, j.scheduled_at, j.attempts_made,
  j.next_attempt_at, j.last_error, j.started_at, j.finished_at, j.cancelled_by, j.cancelled_at, j.created_by, j.created_at`;
const RECEIPT = 'r.id, r.job_id, r.external_post_id, r.external_url, r.published_at, r.takedown_status, r.takedown_error, r.withdrawn_at, r.withdrawn_by';
const OPERATORS = ['publishing_operator'];
const STAFF = ['publishing_operator', 'editorial_manager'];

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

/**
 * Publishing (specification 04 §8, 07 §3.6; ADR-0031; F-010, F-011). A
 * request queues one job per account, for the approved latest version; the
 * database checks the approval, the accounts, the module and the kill
 * switches again, and the publishing worker does the rest. Each job's
 * idempotency key is `<Idempotency-Key>:<account_id>`, so a retried request
 * creates nothing new.
 */
@Controller('api/v1/publishing/jobs')
export class PublishingController {
  constructor(private readonly db: DbService, @Inject(CONNECTORS) private readonly connectors: ConnectorRegistry,
              private readonly runner: PublishingRunner) {}

  @Post()
  @HttpCode(202)
  @Roles(...OPERATORS)
  async create(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const key = req.header('idempotency-key');
    if (!key || !IDEMPOTENCY_KEY.test(key)) throw Problems.validation([{ field: 'Idempotency-Key', message: 'is required: 8 to 128 letters, digits or . _ : -' }]);
    const b = parseBody(PublishingRequest, body);
    const out = await this.db.withContext(ctxOf(p), async (c) => {
      const keys = b.account_ids.map((a) => `${key}:${a}`);
      const existing = (await c.query('SELECT id, idempotency_key, version_id, approval_id, account_id FROM publishing.jobs WHERE idempotency_key = ANY($1)', [keys])).rows;
      if (existing.length > 0) {
        if (existing.length === keys.length && existing.every((e) => e.version_id === b.content_version_id && e.approval_id === b.approval_reference)) {
          const byKey = new Map(existing.map((e) => [e.idempotency_key, e.id]));
          return { job_ids: keys.map((k) => byKey.get(k)), status: 'queued', account_count: keys.length, replayed: true };
        }
        throw new ApiProblem(409, 'request.idempotency_conflict', 'The Idempotency-Key was used for a different request');
      }
      const v = (await c.query('SELECT workspace_id FROM content.versions WHERE id = $1', [b.content_version_id])).rows[0];
      if (!v) throw Problems.validation([{ field: '/content_version_id', message: 'is not a content version of this workspace' }]);
      const accounts = (await c.query(`SELECT s.id, p.code FROM accounts.social_accounts s JOIN global.platforms p ON p.id = s.platform_id WHERE s.id = ANY($1)`,
        [b.account_ids])).rows;
      if (accounts.length !== b.account_ids.length) throw Problems.validation([{ field: '/account_ids', message: 'names an account that does not exist' }]);
      for (const a of accounts) {
        const conn = (() => { try { return this.connectors.get(a.code); } catch { return null; } })();
        if (!conn?.publishing) {
          throw new ApiProblem(409, 'publishing.connector_not_configured', `No publishing connector is configured for ${a.code}`,
            'THYRON publishes only through the platform\'s official API, once its developer registration is configured.');
        }
      }
      const ids: string[] = [];
      for (const accountId of b.account_ids) {
        const id = (await c.query(`INSERT INTO publishing.jobs (tenant_id, workspace_id, campaign_id, version_id, account_id, approval_id, idempotency_key, scheduled_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [p.tenantId, v.workspace_id, b.campaign_id ?? null, b.content_version_id, accountId, b.approval_reference, `${key}:${accountId}`, b.schedule_at ?? null])).rows[0].id;
        ids.push(id);
        await auditCustomer(c, req, p, { action: 'publishing.job.created', objectType: 'publishing_job', objectId: id, workspaceId: v.workspace_id,
          details: { version_id: b.content_version_id, account_id: accountId, approval_id: b.approval_reference, scheduled_at: b.schedule_at ?? null },
          event: { type: 'publishing.job.created', aggregateId: id, payload: { job_id: id, version_id: b.content_version_id, account_id: accountId,
            approval_id: b.approval_reference, scheduled_at: b.schedule_at ?? null } } });
      }
      return { job_ids: ids, status: 'queued', account_count: ids.length, replayed: false };
    });
    if (!out.replayed) this.runner.nudge();
    const { replayed: _replayed, ...data } = out;
    return envelope(req, data);
  }

  @Get()
  @Roles(...STAFF, 'analyst')
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !(STATUS as readonly string[]).includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a job status' }]);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${JOB} FROM publishing.jobs j WHERE ($1::uuid IS NULL OR j.id > $1::uuid) AND ($2::text IS NULL OR j.status = $2) ORDER BY j.id LIMIT $3`,
      [after, status, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get(':jobId')
  @Roles(...STAFF)
  async get(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('jobId') id: string) {
    uuidParam('jobId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => this.job(c, id)));
  }

  /** Only a queued job; the reason is audited. */
  @Post(':jobId/cancel')
  @HttpCode(200)
  @Roles(...STAFF)
  async cancel(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('jobId') id: string, @Body() body: unknown) {
    uuidParam('jobId', id);
    const b = parseBody(CancelRequest, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await this.job(c, id);
      if (cur.status !== 'queued') throw new ApiProblem(409, 'publishing.not_cancellable', 'Only a queued job can be cancelled', `it is ${cur.status}`);
      await c.query(`UPDATE publishing.jobs SET status = 'cancelled' WHERE id = $1`, [id]);
      await auditCustomer(c, req, p, { action: 'publishing.job.cancelled', objectType: 'publishing_job', objectId: id, workspaceId: cur.workspace_id,
        details: { reason: b.reason },
        event: { type: 'publishing.job.cancelled', aggregateId: id, payload: { job_id: id, cancelled_by: p.userId, reason: b.reason } } });
      return this.job(c, id);
    }));
  }

  @Get(':jobId/receipts')
  @Roles(...STAFF, 'auditor')
  async receipts(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('jobId') id: string) {
    uuidParam('jobId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      if ((await c.query('SELECT 1 FROM publishing.jobs WHERE id = $1', [id])).rowCount === 0) throw Problems.notFound();
      return (await c.query(`SELECT ${RECEIPT} FROM publishing.receipts r WHERE r.job_id = $1`, [id])).rows;
    }), { nextCursor: null });
  }

  private async job(c: PoolClient, id: string) {
    const r = await c.query(`SELECT ${JOB},
        COALESCE((SELECT json_agg(json_build_object('attempt_no', t.attempt_no, 'started_at', t.started_at, 'finished_at', t.finished_at, 'outcome', t.outcome,
          'error_code', t.error_code, 'error', t.error, 'retryable', t.retryable) ORDER BY t.attempt_no) FROM publishing.attempts t WHERE t.job_id = j.id), '[]') AS attempts,
        COALESCE((SELECT json_agg(json_build_object('attempt_no', x.attempt_no, 'result', x.result, 'external_post_id', x.external_post_id, 'detail', x.detail,
          'checked_at', x.checked_at) ORDER BY x.checked_at, x.id) FROM publishing.reconciliations x WHERE x.job_id = j.id), '[]') AS reconciliations,
        (SELECT row_to_json(y) FROM (SELECT ${RECEIPT} FROM publishing.receipts r WHERE r.job_id = j.id) y) AS receipt
      FROM publishing.jobs j WHERE j.id = $1`, [id]);
    if (r.rowCount === 0) throw Problems.notFound();
    return r.rows[0];
  }
}

const CampaignCreate = z.strictObject({
  workspace_id: z.guid(), name: z.string().trim().min(1).max(200), objective: z.string().trim().min(1).max(2000).optional(),
  attribution_statement: z.string().trim().min(1).max(500), paid_advertising: z.boolean().default(false),
  sponsor_disclosure: z.string().trim().min(1).max(500).optional(),
}).refine((c) => !c.paid_advertising || c.sponsor_disclosure !== undefined, { path: ['sponsor_disclosure'], message: 'is required for paid advertising' });
const CAMPAIGN = 'id, workspace_id, name, objective, attribution_statement, paid_advertising, sponsor_disclosure, created_by, created_at';

/** Campaigns carry the attribution published with every post; they never change (migration 0019). */
@Controller('api/v1/publishing/campaigns')
export class CampaignsController {
  constructor(private readonly db: DbService) {}

  @Post()
  @HttpCode(201)
  @Roles(...STAFF)
  async create(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(CampaignCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const row = (await c.query(`INSERT INTO publishing.campaigns (tenant_id, workspace_id, name, objective, attribution_statement, paid_advertising, sponsor_disclosure, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${CAMPAIGN}`,
        [p.tenantId, b.workspace_id, b.name, b.objective ?? null, b.attribution_statement, b.paid_advertising, b.sponsor_disclosure ?? null, p.userId])).rows[0];
      await auditCustomer(c, req, p, { action: 'publishing.campaign.created', objectType: 'campaign', objectId: row.id, workspaceId: b.workspace_id,
        details: { name: b.name, paid_advertising: b.paid_advertising } });
      return row;
    }));
  }

  @Get()
  @Roles(...STAFF, 'analyst')
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${CAMPAIGN} FROM publishing.campaigns WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }
}
