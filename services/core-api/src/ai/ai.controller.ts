import { Body, Controller, Get, HttpCode, Optional, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { checkCapacity } from '../commercial/capacity';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { TaskInput } from './agents';
import { AiRunner } from './runner';

const STATUS = ['created', 'validating', 'queued', 'executing', 'review_required', 'approved', 'rejected', 'completed', 'failed', 'cancelled'] as const;
const reason = z.string().trim().min(5).max(500);
const TaskCreate = z.strictObject({
  workspace_id: z.guid(), task_type: z.string().regex(/^[a-z][a-z_]{2,40}$/), input: TaskInput, asset_id: z.guid().optional(),
  token_budget: z.number().int().min(1000).max(2000000).optional(),
});
const Review = z.strictObject({ decision: z.enum(['approved', 'rejected']), note: z.string().trim().min(1).max(2000).optional() });
const Cancel = z.strictObject({ reason: reason.optional() });
const Suspension = z.strictObject({ suspended: z.boolean(), reason });

const TASK = `t.id, t.workspace_id, t.task_type, t.agent_code, t.status, t.requested_by, t.parent_task_id, t.asset_id, t.input, t.output, t.error,
  t.requires_review, t.model_provider, t.model_name, t.model_region, t.token_budget, t.usage, t.reviewed_by, t.reviewed_at, t.review_note,
  t.cancelled_by, t.started_at, t.finished_at, t.created_at, t.updated_at, t.confidence, t.confidence_reason, t.citations, t.prompt_version_id, t.case_id`;
// Which task types each role may ask for is the database's (global.ai_task_types.requester_roles).
const REQUESTERS = ['tenant_owner', 'client_admin', 'editorial_manager', 'content_creator', 'analyst', 'case_investigator', 'evidence_custodian'];
const READERS = [...REQUESTERS, 'publishing_operator', 'auditor'];

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

/**
 * AI orchestration for customers (specification 03; F-008, S-005, S-010).
 * People ask for catalogued work (GET /global/agents, /global/ai-task-types), follow it, cancel it and review its result;
 * the AI worker does the work. The database decides who may ask for what,
 * which tools each agent holds, the budgets and the kill switches
 * (migration 0017); nothing here can widen them.
 */
@Controller('api/v1/ai')
export class AiController {
  constructor(private readonly db: DbService, @Optional() private readonly runner?: AiRunner) {}

  // ------------------------------------------------------------ tasks
  /** Validates and queues the task in one step; the worker picks it up. */
  @Post('tasks')
  @HttpCode(202)
  @Roles(...REQUESTERS)
  async create(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(TaskCreate, body);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      // No new AI work once the licence's AI tokens for the period are spent (migration 0036).
      await checkCapacity(c, res, p.tenantId, 'ai_tokens', 0);
      const id = (await c.query(`INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input, asset_id, token_budget) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [p.tenantId, b.workspace_id, b.task_type, JSON.stringify(b.input), b.asset_id ?? null, b.token_budget ?? null])).rows[0].id;
      await c.query(`UPDATE ai.tasks SET status = 'validating' WHERE id = $1`, [id]);
      await c.query(`UPDATE ai.tasks SET status = 'queued' WHERE id = $1`, [id]);
      const t = await this.task(c, id);
      await auditCustomer(c, req, p, { action: 'ai.task.created', objectType: 'ai_task', objectId: id, workspaceId: t.workspace_id,
        details: { task_type: t.task_type, agent_code: t.agent_code, asset_id: t.asset_id, token_budget: t.token_budget, case_id: t.case_id },
        event: { type: 'ai.task.created', aggregateId: id, payload: { task_id: id, workspace_id: t.workspace_id, task_type: t.task_type, agent_code: t.agent_code,
          requested_by: t.requested_by, asset_id: t.asset_id } } });
      return t;
    });
    res.setHeader('Location', `/api/v1/ai/tasks/${row.id}`);
    // Where the worker runs in this process, nudge it rather than wait for its next turn.
    this.runner?.nudge();
    return envelope(req, row);
  }

  @Get('tasks')
  @Roles(...READERS)
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !(STATUS as readonly string[]).includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a task status' }]);
    const asset = q.asset_id === undefined ? null : uuidParam('/asset_id', String(q.asset_id));
    // A case's AI work (M21): the case's need-to-know applies to its tasks too (migration 0047).
    const caseId = q.case_id === undefined ? null : uuidParam('/case_id', String(q.case_id));
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${TASK} FROM ai.tasks t WHERE ($1::uuid IS NULL OR t.id > $1::uuid) AND ($2::text IS NULL OR t.status = $2)
          AND ($3::uuid IS NULL OR t.asset_id = $3::uuid) AND ($5::uuid IS NULL OR t.case_id = $5::uuid) ORDER BY t.id LIMIT $4`,
      [after, status, asset, limit + 1, caseId])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('tasks/:taskId')
  @Roles(...READERS)
  async get(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('taskId') id: string) {
    uuidParam('taskId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => this.task(c, id)));
  }

  /** Every recorded step: model calls with their tokens, tools used, tools refused (S-005). */
  @Get('tasks/:taskId/steps')
  @Roles(...READERS)
  async steps(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('taskId') id: string) {
    uuidParam('taskId', id);
    const rows = await this.db.withContext(ctxOf(p), async (c) => {
      await this.task(c, id);
      return (await c.query(`SELECT id::text AS id, step, tool, model, input_tokens, output_tokens, outcome, detail, created_at
        FROM ai.execution_logs WHERE task_id = $1 ORDER BY id`, [id])).rows;
    });
    return envelope(req, rows);
  }

  @Post('tasks/:taskId/cancel')
  @HttpCode(200)
  @Roles(...REQUESTERS)
  async cancel(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('taskId') id: string, @Body() body: unknown) {
    uuidParam('taskId', id);
    const b = parseBody(Cancel, body ?? {});
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const before = await this.task(c, id);
      await c.query(`UPDATE ai.tasks SET status = 'cancelled' WHERE id = $1`, [id]);
      await auditCustomer(c, req, p, { action: 'ai.task.cancelled', objectType: 'ai_task', objectId: id, workspaceId: before.workspace_id,
        details: { from: before.status, reason: b.reason ?? null },
        event: { type: 'ai.task.cancelled', aggregateId: id, payload: { task_id: id, task_type: before.task_type, from: before.status } } });
      return this.task(c, id);
    });
    return envelope(req, row);
  }

  /** A person's decision on an AI result. Approval here accepts the AI's work; publishing still needs editorial approval (M7). */
  @Post('tasks/:taskId/review')
  @HttpCode(200)
  @Roles(...REQUESTERS)
  async review(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('taskId') id: string, @Body() body: unknown) {
    uuidParam('taskId', id);
    const b = parseBody(Review, body);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const before = await this.task(c, id);
      await c.query(`UPDATE ai.tasks SET status = $2, review_note = $3 WHERE id = $1`, [id, b.decision, b.note ?? null]);
      await auditCustomer(c, req, p, { action: 'ai.task.reviewed', objectType: 'ai_task', objectId: id, workspaceId: before.workspace_id,
        details: { decision: b.decision, note: b.note ?? null },
        event: { type: 'ai.task.reviewed', aggregateId: id, payload: { task_id: id, task_type: before.task_type, decision: b.decision, asset_id: before.asset_id } } });
      return this.task(c, id);
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ the customer's kill switch
  @Get('suspension')
  @Roles(...READERS)
  async suspension(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    const r = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ai_suspended AS suspended, ai_suspended_reason AS reason FROM organisation.tenants WHERE id = $1`, [p.tenantId])).rows[0]);
    return envelope(req, r ?? { suspended: false, reason: null });
  }

  /** The tenant owner stops (or resumes) all AI work for the customer at once; running tasks stop at their next step. */
  @Put('suspension')
  @Roles('tenant_owner')
  async setSuspension(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(Suspension, body);
    const r = await this.db.withContext(ctxOf(p), async (c) => {
      await c.query('SELECT organisation.set_ai_suspension($1, $2)', [b.suspended, b.reason]);
      await auditCustomer(c, req, p, { action: b.suspended ? 'ai.suspended' : 'ai.resumed', objectType: 'tenant', objectId: p.tenantId,
        details: { reason: b.reason },
        event: { type: 'ai.suspension.changed', aggregateId: p.tenantId, payload: { suspended: b.suspended } } });
      return { suspended: b.suspended, reason: b.reason };
    });
    return envelope(req, r);
  }

  private async task(c: PoolClient, id: string) {
    const r = await c.query(`SELECT ${TASK} FROM ai.tasks t WHERE t.id = $1`, [id]);
    if (r.rowCount === 0) throw Problems.notFound();
    return r.rows[0];
  }
}
