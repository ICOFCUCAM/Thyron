import { Body, Controller, Get, HttpCode, Optional, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { AiStreamHub, type StreamEvent } from './stream-hub';

const reason = z.string().trim().min(5).max(500);
const code = z.string().regex(/^[a-z][a-z0-9_]{1,40}$/);
const ProviderChoice = z.strictObject({ providers: z.array(code).min(1).max(10).nullable(), reason });
const Budget = z.strictObject({
  metric: z.enum(['tokens', 'cost']), currency: z.string().regex(/^[A-Z]{3}$/, 'must be an ISO 4217 code').optional(),
  monthly_limit: z.number().positive().max(1e12), soft_threshold_percent: z.number().int().min(1).max(100), enforcement: z.enum(['soft', 'hard']), reason,
}).refine((b) => (b.metric === 'cost') === (b.currency !== undefined), { message: 'a cost budget names its currency, and only a cost budget', path: ['currency'] });
const Remove = z.strictObject({ reason });
const DocumentCreate = z.strictObject({
  workspace_id: z.guid().nullable(), title: z.string().trim().min(3).max(300), kind: z.enum(['policy', 'style_guide', 'glossary', 'reference', 'other']),
  language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/), body: z.string().trim().min(20).max(200000),
});
const DocumentDecision = z.strictObject({ decision: z.enum(['approved', 'rejected', 'retired']), reason });
const Feedback = z.strictObject({ rating: z.enum(['up', 'down']), comment: z.string().trim().min(1).max(2000).nullable().optional() });
const Contribute = z.strictObject({ no_personal_data: z.literal(true), reason });
const Disclosure = z.strictObject({
  mode: z.enum(['ai_generated', 'ai_assisted']),
  labels: z.record(z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/), z.string().trim().min(5).max(200)).default({}), reason,
});

const REQUESTERS = ['tenant_owner', 'client_admin', 'editorial_manager', 'content_creator', 'analyst', 'case_investigator'];
const READERS = [...REQUESTERS, 'publishing_operator', 'auditor'];
const MANAGERS = ['tenant_owner', 'client_admin', 'editorial_manager'];
const FINAL = ['review_required', 'approved', 'rejected', 'completed', 'failed', 'cancelled'];

const DOCUMENT = `id, workspace_id, title, kind, language, body_sha256, length(body) AS characters, status, submitted_by, decided_by, decided_at,
  decision_reason, retired_at, created_at, (SELECT count(*)::int FROM ai.knowledge_chunks k WHERE k.document_id = d.id) AS passages`;
const FEEDBACK = 'id, task_id, workspace_id, agent_code, task_type, prompt_version_id, given_by, rating, comment, created_at, updated_at, contributed_case_id, contributed_at';

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}
const dateParam = (field: string, v: unknown) => {
  if (v === undefined) return null;
  const s = String(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw Problems.validation([{ field, message: 'must be a date (YYYY-MM-DD)' }]);
  return s;
};

/**
 * The customer's AI controls (M21, spec 03 §6.3 to §6.12): which of the platform's providers may
 * process the customer's work, the kill switches with their status and reason, workspace budgets,
 * the customer's own documents for retrieval, feedback on results, the disclosure policy, the
 * transparency report from the provider-call record, and the live stream of a running draft. The
 * database decides who may do what (migrations 0051 to 0053); every change is audited.
 */
@Controller('api/v1/ai')
export class AiControlsController {
  constructor(private readonly db: DbService, @Optional() private readonly hub?: AiStreamHub) {}

  // ------------------------------------------------------------ providers and the customer's choice
  @Get('providers')
  @Roles(...READERS)
  async providers(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const regions: string[] = (await c.query('SELECT ai.permitted_ai_regions() AS r')).rows[0].r ?? [];
      const chosen: string[] | null = (await c.query('SELECT ai.permitted_ai_providers() AS p')).rows[0].p ?? null;
      const providers = (await c.query('SELECT chain_position, provider, model, region, streaming FROM ai.platform_providers()')).rows
        .map((r) => ({ ...r, region_permitted: regions.includes(r.region), chosen: chosen === null || chosen.includes(r.provider) }));
      const choice = (await c.query('SELECT providers, reason, changed_by, changed_at FROM ai.provider_choices')).rows[0] ?? null;
      return { permitted_regions: regions, providers, choice };
    }));
  }

  @Put('provider-choice')
  @Roles('tenant_owner')
  async setChoice(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(ProviderChoice, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await c.query('SELECT ai.set_provider_choice($1, $2)', [b.providers, b.reason]);
      await auditCustomer(c, req, p, { action: 'ai.provider_choice.changed', objectType: 'tenant', objectId: p.tenantId, details: { providers: b.providers, reason: b.reason },
        event: { type: 'ai.provider_choice.changed', aggregateId: p.tenantId, payload: { providers: b.providers } } });
      return { providers: b.providers, reason: b.reason };
    }));
  }

  // ------------------------------------------------------------ kill switches
  /** Every switch that stops AI work for this customer, with its status and the reason given. */
  @Get('status')
  @Roles(...READERS)
  async status(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const rows = (await c.query('SELECT scope, code, name, active, reason, changed_at FROM ai.kill_switch_status()')).rows;
      const customer = rows.find((r) => r.scope === 'customer') ?? { active: false, reason: null };
      const agents = rows.filter((r) => r.scope === 'agent').map(({ scope: _s, ...r }) => r);
      const taskTypes = rows.filter((r) => r.scope === 'task_type').map(({ scope: _s, ...r }) => r);
      const retrieval = (await c.query('SELECT ai.retrieval_capability() AS r')).rows[0].r;
      const media = (await c.query('SELECT provider, region, capabilities FROM ai.media_providers()')).rows;
      return { ai_active: customer.active && agents.some((a) => a.active), customer: { active: customer.active, reason: customer.reason }, agents, task_types: taskTypes,
        retrieval, media_providers: media };
    }));
  }

  // ------------------------------------------------------------ transparency
  /** Who processed the customer's AI work, where, and with what result: from the provider-call record (ai.provider_calls). */
  @Get('transparency')
  @Roles(...READERS)
  async transparency(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const from = dateParam('/from', q.from);
    const to = dateParam('/to', q.to);
    if (from && to && from > to) throw Problems.validation([{ field: '/to', message: 'is before from' }]);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const range = [from, to];
      const where = `($1::date IS NULL OR c.created_at >= $1::date) AND ($2::date IS NULL OR c.created_at < $2::date + 1)
        AND ($1::date IS NOT NULL OR c.created_at >= now() - interval '90 days')`;
      const byProvider = (await c.query(`SELECT c.provider, c.model, c.region, c.outcome, count(*)::int AS calls,
          COALESCE(sum(c.input_tokens), 0)::bigint AS input_tokens, COALESCE(sum(c.output_tokens), 0)::bigint AS output_tokens
        FROM ai.provider_calls c WHERE ${where} GROUP BY 1, 2, 3, 4 ORDER BY 1, 3, 4`, range)).rows;
      const byMonth = (await c.query(`SELECT to_char(date_trunc('month', c.created_at AT TIME ZONE 'UTC'), 'YYYY-MM') AS month, c.provider,
          count(*) FILTER (WHERE c.outcome = 'served')::int AS served, count(*) FILTER (WHERE c.outcome = 'outage')::int AS outages,
          count(*) FILTER (WHERE c.outcome = 'not_permitted')::int AS passed_over,
          COALESCE(sum(c.input_tokens + c.output_tokens), 0)::bigint AS tokens
        FROM ai.provider_calls c WHERE ${where} GROUP BY 1, 2 ORDER BY 1, 2`, range)).rows;
      const tasks = (await c.query(`SELECT t.task_type, t.status, count(*)::int AS tasks
        FROM ai.tasks t WHERE ($1::date IS NULL OR t.created_at >= $1::date) AND ($2::date IS NULL OR t.created_at < $2::date + 1)
          AND ($1::date IS NOT NULL OR t.created_at >= now() - interval '90 days') GROUP BY 1, 2 ORDER BY 1, 2`, range)).rows;
      const fallbacks = Number((await c.query(`SELECT count(DISTINCT (c.task_id, c.call_no))::int AS n FROM ai.provider_calls c
        WHERE ${where} AND c.outcome = 'served' AND c.position > 1`, range)).rows[0].n);
      const regions: string[] = (await c.query('SELECT ai.permitted_ai_regions() AS r')).rows[0].r ?? [];
      return { from, to, permitted_regions: regions, by_provider: byProvider, by_month: byMonth, tasks, fallback_served_calls: fallbacks };
    }));
  }

  // ------------------------------------------------------------ budgets
  @Get('workspaces/:workspaceId/budgets')
  @Roles(...READERS)
  async budgets(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('workspaceId') ws: string) {
    uuidParam('workspaceId', ws);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await this.visibleWorkspace(c, ws);
      const status = (await c.query(`SELECT budget_id AS id, metric, currency, monthly_limit, soft_threshold_percent, enforcement, used, unpriced_calls, state, period_start
        FROM ai.budget_status($1) ORDER BY metric`, [ws])).rows;
      const alerts = (await c.query(`SELECT id::text AS id, budget_id, to_char(period, 'YYYY-MM-DD') AS period, threshold, used, monthly_limit, created_at
        FROM ai.budget_alerts WHERE workspace_id = $1 ORDER BY id DESC LIMIT 50`, [ws])).rows;
      return { budgets: status, alerts };
    }));
  }

  @Put('workspaces/:workspaceId/budgets')
  @Roles('tenant_owner', 'client_admin')
  async setBudget(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('workspaceId') ws: string, @Body() body: unknown) {
    uuidParam('workspaceId', ws);
    const b = parseBody(Budget, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await this.visibleWorkspace(c, ws);
      const id = (await c.query('SELECT ai.set_workspace_budget($1, $2, $3, $4, $5, $6, $7) AS id',
        [ws, b.metric, b.currency ?? null, b.monthly_limit, b.soft_threshold_percent, b.enforcement, b.reason])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'ai.budget.set', objectType: 'ai_budget', objectId: id, workspaceId: ws,
        details: { metric: b.metric, currency: b.currency ?? null, monthly_limit: b.monthly_limit, soft_threshold_percent: b.soft_threshold_percent,
          enforcement: b.enforcement, reason: b.reason } });
      return (await c.query(`SELECT budget_id AS id, metric, currency, monthly_limit, soft_threshold_percent, enforcement, used, unpriced_calls, state, period_start
        FROM ai.budget_status($1) WHERE budget_id = $2`, [ws, id])).rows[0];
    }));
  }

  @Post('budgets/:budgetId/remove')
  @HttpCode(200)
  @Roles('tenant_owner', 'client_admin')
  async removeBudget(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('budgetId') id: string, @Body() body: unknown) {
    uuidParam('budgetId', id);
    const b = parseBody(Remove, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const before = (await c.query('SELECT workspace_id, metric FROM ai.workspace_budgets WHERE id = $1', [id])).rows[0];
      if (!before) throw Problems.notFound();
      await c.query('SELECT ai.remove_workspace_budget($1, $2)', [id, b.reason]);
      await auditCustomer(c, req, p, { action: 'ai.budget.removed', objectType: 'ai_budget', objectId: id, workspaceId: before.workspace_id,
        details: { metric: before.metric, reason: b.reason } });
      return { id, removed: true };
    }));
  }

  // ------------------------------------------------------------ the customer's documents (retrieval)
  @Get('knowledge-documents')
  @Roles(...READERS)
  async documents(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const st = q.status === undefined ? null : String(q.status);
    if (st !== null && !['pending', 'approved', 'rejected', 'retired'].includes(st)) throw Problems.validation([{ field: '/status', message: 'is not a document status' }]);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${DOCUMENT} FROM ai.knowledge_documents d WHERE ($1::uuid IS NULL OR d.id > $1::uuid) AND ($2::text IS NULL OR d.status = $2) ORDER BY d.id LIMIT $3`,
      [after, st, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('knowledge-documents')
  @HttpCode(201)
  @Roles('tenant_owner', 'client_admin', 'editorial_manager', 'content_creator')
  async submitDocument(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(DocumentCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      // A workspace of the customer's own, visible to the caller (the database's foreign key also ties it to the tenant).
      if (b.workspace_id !== null && !(await c.query('SELECT 1 FROM organisation.workspaces WHERE id = $1', [b.workspace_id])).rowCount) {
        throw Problems.validation([{ field: '/workspace_id', message: 'is not a workspace of this customer' }]);
      }
      const id = (await c.query(`INSERT INTO ai.knowledge_documents (tenant_id, workspace_id, title, kind, language, body, submitted_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [p.tenantId, b.workspace_id, b.title, b.kind, b.language, b.body, p.userId])).rows[0].id;
      const d = await this.document(c, id);
      await auditCustomer(c, req, p, { action: 'ai.knowledge_document.submitted', objectType: 'ai_knowledge_document', objectId: id, workspaceId: d.workspace_id,
        details: { title: d.title, kind: d.kind, language: d.language, body_sha256: d.body_sha256 } });
      return d;
    }));
  }

  @Get('knowledge-documents/:documentId')
  @Roles(...READERS)
  async getDocument(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('documentId') id: string) {
    uuidParam('documentId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const d = await this.document(c, id);
      d.body = (await c.query('SELECT body FROM ai.knowledge_documents WHERE id = $1', [id])).rows[0].body;
      return d;
    }));
  }

  /** A second person of the workspace approves or rejects a submitted document; a manager retires one. */
  @Post('knowledge-documents/:documentId/decision')
  @HttpCode(200)
  @Roles(...MANAGERS)
  async decideDocument(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('documentId') id: string, @Body() body: unknown) {
    uuidParam('documentId', id);
    const b = parseBody(DocumentDecision, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const before = await this.document(c, id);
      await c.query('UPDATE ai.knowledge_documents SET status = $2, decision_reason = $3 WHERE id = $1', [id, b.decision, b.reason]);
      const d = await this.document(c, id);
      await auditCustomer(c, req, p, { action: `ai.knowledge_document.${b.decision}`, objectType: 'ai_knowledge_document', objectId: id, workspaceId: d.workspace_id,
        details: { from: before.status, to: d.status, reason: b.reason } });
      return d;
    }));
  }

  // ------------------------------------------------------------ feedback
  @Get('tasks/:taskId/feedback')
  @Roles(...READERS)
  async feedback(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('taskId') id: string) {
    uuidParam('taskId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await this.visibleTask(c, id);
      return (await c.query(`SELECT ${FEEDBACK} FROM ai.output_feedback WHERE task_id = $1 ORDER BY created_at, id`, [id])).rows;
    }));
  }

  /** A thumb up or down, and a comment, on a result: one per person and task, changed by giving it again. */
  @Put('tasks/:taskId/feedback')
  @Roles(...REQUESTERS)
  async giveFeedback(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('taskId') id: string, @Body() body: unknown) {
    uuidParam('taskId', id);
    const b = parseBody(Feedback, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const t = await this.visibleTask(c, id);
      let r = (await c.query(`UPDATE ai.output_feedback SET rating = $3, comment = $4 WHERE task_id = $1 AND given_by = $2 RETURNING ${FEEDBACK}`,
        [id, p.userId, b.rating, b.comment ?? null])).rows[0];
      if (!r) {
        r = (await c.query(`INSERT INTO ai.output_feedback (tenant_id, workspace_id, task_id, agent_code, task_type, given_by, rating, comment)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${FEEDBACK}`,
          [p.tenantId, t.workspace_id, id, t.agent_code, t.task_type, p.userId, b.rating, b.comment ?? null])).rows[0];
      }
      await auditCustomer(c, req, p, { action: 'ai.feedback.given', objectType: 'ai_task', objectId: id, workspaceId: t.workspace_id,
        details: { rating: b.rating, with_comment: Boolean(b.comment) } });
      return r;
    }));
  }

  /**
   * A workspace manager turns a comment into a proposed evaluation case for THYRON's evaluation
   * sets, attesting that it holds no personal data; THYRON's staff accept or refuse it.
   */
  @Post('feedback/:feedbackId/contribute')
  @HttpCode(201)
  @Roles(...MANAGERS)
  async contribute(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('feedbackId') id: string, @Body() body: unknown) {
    uuidParam('feedbackId', id);
    const b = parseBody(Contribute, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const f = (await c.query('SELECT workspace_id FROM ai.output_feedback WHERE id = $1', [id])).rows[0];
      if (!f) throw Problems.notFound();
      const caseId = (await c.query('SELECT ai.contribute_feedback_case($1, $2, $3) AS id', [id, b.no_personal_data, b.reason])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'ai.feedback.contributed', objectType: 'ai_feedback', objectId: id, workspaceId: f.workspace_id,
        details: { eval_case_id: caseId, reason: b.reason, no_personal_data: true } });
      return (await c.query(`SELECT ${FEEDBACK} FROM ai.output_feedback WHERE id = $1`, [id])).rows[0];
    }));
  }

  // ------------------------------------------------------------ disclosure policy
  @Get('disclosure-policy')
  @Roles(...READERS)
  async disclosure(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const policy = (await c.query('SELECT mode, labels, reason, set_by, updated_at FROM ai.disclosure_policies')).rows[0] ?? null;
      const country = (await c.query('SELECT content.country_ai_disclosure_scope() AS s')).rows[0].s ?? null;
      return { policy, country_scope: country };
    }));
  }

  @Put('disclosure-policy')
  @Roles('tenant_owner')
  async setDisclosure(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(Disclosure, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await c.query('SELECT ai.set_disclosure_policy($1, $2, $3)', [b.mode, JSON.stringify(b.labels), b.reason]);
      await auditCustomer(c, req, p, { action: 'ai.disclosure_policy.set', objectType: 'tenant', objectId: p.tenantId,
        details: { mode: b.mode, languages: Object.keys(b.labels), reason: b.reason } });
      const policy = (await c.query('SELECT mode, labels, reason, set_by, updated_at FROM ai.disclosure_policies')).rows[0];
      const country = (await c.query('SELECT content.country_ai_disclosure_scope() AS s')).rows[0].s ?? null;
      return { policy, country_scope: country };
    }));
  }

  // ------------------------------------------------------------ streaming
  /**
   * The task as server-sent events (spec 03 §6.6): `status` when its status changes, `text` with each
   * new piece of a running draft where this instance runs it and its provider streams, `restart` when
   * a provider failed mid-answer and the next one starts again, and `done` with the final status.
   * Where nothing is streamed (another instance, or a provider that does not stream), the status
   * events alone arrive, and the result is read from the task when done: the non-streaming fallback.
   */
  @Get('tasks/:taskId/stream')
  @Roles(...READERS)
  async stream(@Req() req: Request, @Res() res: Response, @CurrentPrincipal() p: Principal, @Param('taskId') id: string) {
    uuidParam('taskId', id);
    const read = () => this.db.withContext(ctxOf(p), async (c) => (await c.query('SELECT status FROM ai.tasks WHERE id = $1', [id])).rows[0]?.status as string | undefined);
    let status = await read();
    if (status === undefined) throw Problems.notFound();
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const send = (event: string, data: unknown) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    send('status', { status, streaming: this.hub?.isLive(id) ?? false });
    let closed = false;
    let unsubscribe: (() => void) | null = null;
    const end = (final: string | undefined) => {
      if (closed) return;
      closed = true;
      unsubscribe?.();
      clearInterval(poll);
      clearInterval(beat);
      send('done', { status: final ?? null });
      res.end();
    };
    req.on('close', () => { closed = true; unsubscribe?.(); clearInterval(poll); clearInterval(beat); });
    const listen = () => {
      if (unsubscribe || !this.hub) return;
      unsubscribe = this.hub.subscribe(id, (e: StreamEvent) => {
        if (e.type === 'text') send('text', { delta: e.delta });
        else if (e.type === 'restart') send('restart', {});
      });
    };
    const beat = setInterval(() => { if (!res.writableEnded) res.write(': keep-alive\n\n'); }, 15000);
    const started = Date.now();
    const poll = setInterval(() => {
      void (async () => {
        if (closed) return;
        listen();
        const now = await read().catch(() => undefined);
        if (now !== undefined && now !== status) { status = now; send('status', { status: now, streaming: this.hub?.isLive(id) ?? false }); }
        if (now === undefined || FINAL.includes(now) || Date.now() - started > 10 * 60_000) end(now);
      })();
    }, 1000);
    poll.unref();
    beat.unref();
    listen();
    if (FINAL.includes(status)) end(status);
  }

  /** The workspace, if the caller may see it (row-level security); another customer's reads as not found. */
  private async visibleWorkspace(c: PoolClient, ws: string) {
    if (!(await c.query('SELECT 1 FROM organisation.workspaces WHERE id = $1', [ws])).rowCount) throw Problems.notFound();
  }

  private async document(c: PoolClient, id: string) {
    const r = (await c.query(`SELECT ${DOCUMENT} FROM ai.knowledge_documents d WHERE d.id = $1`, [id])).rows[0];
    if (!r) throw Problems.notFound();
    return r;
  }

  private async visibleTask(c: PoolClient, id: string) {
    const t = (await c.query('SELECT id, workspace_id, agent_code, task_type, status FROM ai.tasks WHERE id = $1', [id])).rows[0];
    if (!t) throw Problems.notFound();
    return t;
  }
}
