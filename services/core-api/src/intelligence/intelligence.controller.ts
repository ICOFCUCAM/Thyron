import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { emitEvent } from '../events/outbox';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { problemFromDatabase } from '../http/pg-errors';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';

const MODULES = ['psi', 'threat_detection', 'crime_intel', 'media_monitoring', 'evidence'] as const;
const COLLECTING = ['psi', 'threat_detection', 'crime_intel', 'media_monitoring'] as const;
const SOURCE_TYPES = ['public_web', 'news_media', 'official_platform_api', 'public_social_post', 'licensed_feed', 'partner_feed', 'internal_report',
  'citizen_submission'] as const;
const date = z.iso.date();
const text = (min: number, max: number) => z.string().trim().min(min).max(max);

const AuthorisationCreate = z.strictObject({
  workspace_id: z.guid(), reference: text(1, 200), legal_basis: text(1, 500), issuing_authority: text(1, 300), purpose: text(5, 2000),
  permitted_modules: z.array(z.enum(MODULES)).min(1).max(5).refine((a) => new Set(a).size === a.length, 'must not repeat a module'),
  permits_individuals: z.boolean().default(false), subject_scope: text(1, 2000), valid_from: date, valid_until: date, document_ref: text(1, 500),
  volume_threshold: z.number().int().min(1).max(10_000_000).optional(),
}).refine((b) => b.valid_until >= b.valid_from, { path: ['valid_until'], message: 'must not be before valid_from' });
const Verification = z.strictObject({ decision: z.enum(['activate', 'reject']), note: text(5, 2000).optional() })
  .refine((b) => b.decision === 'activate' || b.note !== undefined, { path: ['note'], message: 'a rejection gives its reason' });
const Revocation = z.strictObject({ reason: text(5, 2000) });
const SourceCreate = z.strictObject({
  workspace_id: z.guid(), source_type: z.enum(SOURCE_TYPES), name: text(1, 200), access_terms: text(5, 2000), reliability: z.enum(['A', 'B', 'C', 'D', 'E', 'F']),
});
const SourceUpdate = z.strictObject({
  name: text(1, 200).optional(), access_terms: text(5, 2000).optional(), reliability: z.enum(['A', 'B', 'C', 'D', 'E', 'F']).optional(),
  status: z.enum(['active', 'paused', 'retired']).optional(),
}).refine((b) => Object.keys(b).length > 0, 'names a change');
const terms = z.array(text(1, 200)).min(1).max(100);
/** The closed query vocabulary (migration 0020; I-018). The database checks it again. */
const Query_ = z.strictObject({ topics: terms.optional(), keywords: terms.optional(), languages: terms.optional(), regions: terms.optional(),
  subjects: terms.optional() });
const TaskCreate = z.strictObject({
  workspace_id: z.guid(), module_code: z.enum(COLLECTING), purpose: text(5, 2000), query_definition: Query_, targets_individuals: z.boolean().default(false),
  authorisation_id: z.guid().optional(), starts_at: z.iso.datetime({ offset: true }).optional(), ends_at: z.iso.datetime({ offset: true }),
});
const Stop = z.strictObject({ reason: text(5, 2000) });
const AlertUpdate = z.strictObject({
  status: z.enum(['acknowledged', 'escalated', 'dismissed', 'closed']).optional(), assigned_to: z.guid().optional(), note: text(1, 2000).optional(),
}).refine((b) => Object.keys(b).length > 0, 'names a change');

const AUTH = `a.id, a.workspace_id, a.reference, a.legal_basis, a.issuing_authority, a.purpose, a.permitted_modules, a.permits_individuals, a.subject_scope,
  a.valid_from, a.valid_until, a.volume_threshold, a.status, a.recorded_by, a.verified_by, a.verified_at, a.verification_note, a.revoked_by, a.revoked_at,
  a.revoke_reason, a.expired_at, a.document_ref, a.created_at`;
const SOURCE = `s.id, s.workspace_id, s.source_type, s.name, s.access_terms, s.reliability, s.status, s.created_by, s.created_at, s.updated_at,
  s.public_source_id, s.collection_enabled, s.collection_enabled_by, s.collection_enabled_at`;
const TASK = `t.id, t.workspace_id, t.module_code, t.purpose, t.query_definition, t.targets_individuals, t.authorisation_id, t.starts_at, t.ends_at, t.status,
  t.created_by, t.created_at, t.activated_by, t.activated_at, t.stopped_by, t.stopped_at, t.stop_reason, t.ended_at`;
const ALERT = `l.id, l.workspace_id, l.module_code, l.severity, l.title, l.observation_id, l.indicator_id, l.generated_by, l.rule_code, l.collection_task_id,
  l.status, l.assigned_to, l.note, l.triaged_by, l.triaged_at, l.created_at`;
const AUTH_READERS = ['authorisation_officer', 'compliance_officer', 'auditor'];
const INT = ['case_investigator'];
const TRIAGE = ['analyst', 'case_investigator', 'incident_coordinator'];
const SOURCE_ADMINS = ['client_admin', 'tenant_owner'];

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}
async function one(c: PoolClient, sql: string, id: string) {
  const r = (await c.query(sql, [id])).rows[0];
  if (!r) throw Problems.notFound();
  return r;
}

/**
 * Public-information monitoring (specification 19 §2, §5, §8; ADR-0032).
 * Legal authorisations are recorded by one authorisation officer and
 * verified by another person; collection tasks are drafts until activated,
 * and activation re-checks the licence and the authorisation; observations
 * and alerts are written only by the monitoring worker. Each rule is the
 * database's (migration 0020); this layer validates, audits and emits events.
 */
@Controller('api/v1/intelligence')
export class IntelligenceController {
  constructor(private readonly db: DbService) {}

  // ---------------------------------------------------------------- legal authorisations
  @Post('legal-authorisations')
  @Roles('authorisation_officer')
  async record(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(AuthorisationCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO intelligence.legal_authorisations (tenant_id, workspace_id, reference, legal_basis, issuing_authority, purpose,
          permitted_modules, permits_individuals, subject_scope, valid_from, valid_until, document_ref, volume_threshold, recorded_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
        [p.tenantId, b.workspace_id, b.reference, b.legal_basis, b.issuing_authority, b.purpose, b.permitted_modules, b.permits_individuals, b.subject_scope,
         b.valid_from, b.valid_until, b.document_ref, b.volume_threshold ?? null, p.userId])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.authorisation.recorded', objectType: 'legal_authorisation', objectId: id, workspaceId: b.workspace_id,
        details: { reference: b.reference, permitted_modules: b.permitted_modules, permits_individuals: b.permits_individuals, valid_until: b.valid_until } });
      return one(c, `SELECT ${AUTH} FROM intelligence.legal_authorisations a WHERE a.id = $1`, id);
    }));
  }

  @Get('legal-authorisations')
  @Roles(...AUTH_READERS)
  async authorisations(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['pending', 'active', 'expired', 'revoked'].includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a status' }]);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${AUTH} FROM intelligence.legal_authorisations a WHERE ($1::uuid IS NULL OR a.id > $1::uuid) AND ($2::text IS NULL OR a.status = $2)
        ORDER BY a.id LIMIT $3`, [after, status, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('legal-authorisations/:authorisationId')
  @Roles(...AUTH_READERS, 'case_investigator')
  async authorisation(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('authorisationId') id: string) {
    uuidParam('authorisationId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${AUTH} FROM intelligence.legal_authorisations a WHERE a.id = $1`, id)));
  }

  /** Activate (a second person; 403 `intelligence.same_person` otherwise) or reject with a reason. */
  @Post('legal-authorisations/:authorisationId/verification')
  @HttpCode(200)
  @Roles('authorisation_officer', 'compliance_officer')
  async verify(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('authorisationId') id: string, @Body() body: unknown) {
    uuidParam('authorisationId', id);
    const b = parseBody(Verification, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await one(c, `SELECT ${AUTH} FROM intelligence.legal_authorisations a WHERE a.id = $1`, id);
      if (cur.status !== 'pending') throw new ApiProblem(409, 'intelligence.invalid_transition', 'Only a pending authorisation is verified', `it is ${cur.status}`);
      if (b.decision === 'activate') {
        await c.query(`UPDATE intelligence.legal_authorisations SET status = 'active', verification_note = $2 WHERE id = $1`, [id, b.note ?? null]);
      } else {
        await c.query(`UPDATE intelligence.legal_authorisations SET status = 'revoked', revoke_reason = $2 WHERE id = $1`, [id, b.note]);
      }
      const after = await one(c, `SELECT ${AUTH} FROM intelligence.legal_authorisations a WHERE a.id = $1`, id);
      await auditCustomer(c, req, p, { action: b.decision === 'activate' ? 'intelligence.authorisation.activated' : 'intelligence.authorisation.rejected',
        objectType: 'legal_authorisation', objectId: id, workspaceId: cur.workspace_id, details: { reference: cur.reference, note: b.note ?? null },
        event: b.decision === 'activate'
          ? { type: 'intelligence.authorisation.activated', aggregateId: id, payload: { authorisation_id: id, reference: cur.reference,
              permitted_modules: cur.permitted_modules, valid_until: cur.valid_until, verified_by: p.userId } }
          : { type: 'intelligence.authorisation.revoked', aggregateId: id, payload: { authorisation_id: id, reference: cur.reference, revoked_by: p.userId,
              reason: b.note, was: 'pending' } } });
      return after;
    }));
  }

  /** Revokes an active authorisation; every collection task relying on it stops at once. */
  @Post('legal-authorisations/:authorisationId/revocation')
  @HttpCode(200)
  @Roles('authorisation_officer', 'compliance_officer')
  async revoke(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('authorisationId') id: string, @Body() body: unknown) {
    uuidParam('authorisationId', id);
    const b = parseBody(Revocation, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await one(c, `SELECT ${AUTH} FROM intelligence.legal_authorisations a WHERE a.id = $1`, id);
      if (cur.status !== 'active') throw new ApiProblem(409, 'intelligence.invalid_transition', 'Only an active authorisation is revoked', `it is ${cur.status}`);
      const stopping = (await c.query(`SELECT id FROM intelligence.collection_tasks WHERE authorisation_id = $1 AND status IN ('draft', 'active', 'paused')`, [id])).rows;
      await c.query(`UPDATE intelligence.legal_authorisations SET status = 'revoked', revoke_reason = $2 WHERE id = $1`, [id, b.reason]);
      await auditCustomer(c, req, p, { action: 'intelligence.authorisation.revoked', objectType: 'legal_authorisation', objectId: id, workspaceId: cur.workspace_id,
        details: { reference: cur.reference, reason: b.reason, tasks_stopped: stopping.length },
        event: { type: 'intelligence.authorisation.revoked', aggregateId: id, payload: { authorisation_id: id, reference: cur.reference, revoked_by: p.userId,
          reason: b.reason, was: 'active' } } });
      for (const t of stopping) {
        await emitEvent(c, { tenantId: p.tenantId, workspaceId: cur.workspace_id, eventType: 'intelligence.collection.stopped', aggregateType: 'collection_task',
          aggregateId: t.id, actorType: 'user', actorId: p.userId, payload: { collection_task_id: t.id, status: 'stopped', reason: `Legal authorisation ${cur.reference} revoked` },
          correlationId: req.requestId ?? null });
      }
      return one(c, `SELECT ${AUTH} FROM intelligence.legal_authorisations a WHERE a.id = $1`, id);
    }));
  }

  // ---------------------------------------------------------------- sources
  @Post('sources')
  @Roles(...SOURCE_ADMINS)
  async addSource(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(SourceCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO intelligence.sources (tenant_id, workspace_id, source_type, name, access_terms, reliability)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [p.tenantId, b.workspace_id, b.source_type, b.name, b.access_terms, b.reliability])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.source.registered', objectType: 'intelligence_source', objectId: id, workspaceId: b.workspace_id,
        details: { source_type: b.source_type, name: b.name, reliability: b.reliability } });
      return one(c, `SELECT ${SOURCE} FROM intelligence.sources s WHERE s.id = $1`, id);
    }));
  }

  @Get('sources')
  @Roles(...SOURCE_ADMINS, 'case_investigator', 'analyst', 'compliance_officer')
  async sources(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${SOURCE} FROM intelligence.sources s WHERE ($1::uuid IS NULL OR s.id > $1::uuid) ORDER BY s.id LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Patch('sources/:sourceId')
  @Roles(...SOURCE_ADMINS)
  async updateSource(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('sourceId') id: string, @Body() body: unknown) {
    uuidParam('sourceId', id);
    const b = parseBody(SourceUpdate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await one(c, `SELECT ${SOURCE} FROM intelligence.sources s WHERE s.id = $1`, id);
      await c.query(`UPDATE intelligence.sources SET name = COALESCE($2, name), access_terms = COALESCE($3, access_terms), reliability = COALESCE($4, reliability),
        status = COALESCE($5, status) WHERE id = $1`, [id, b.name ?? null, b.access_terms ?? null, b.reliability ?? null, b.status ?? null]);
      await auditCustomer(c, req, p, { action: 'intelligence.source.updated', objectType: 'intelligence_source', objectId: id, workspaceId: cur.workspace_id, details: b });
      return one(c, `SELECT ${SOURCE} FROM intelligence.sources s WHERE s.id = $1`, id);
    }));
  }

  // ---------------------------------------------------------------- collection tasks
  @Post('collection-tasks')
  @Roles(...INT)
  async createTask(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(TaskCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO intelligence.collection_tasks (tenant_id, workspace_id, module_code, purpose, query_definition, targets_individuals,
          authorisation_id, starts_at, ends_at, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, now()), $9, $10) RETURNING id`,
        [p.tenantId, b.workspace_id, b.module_code, b.purpose, JSON.stringify(b.query_definition), b.targets_individuals, b.authorisation_id ?? null,
         b.starts_at ?? null, b.ends_at, p.userId])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.collection.created', objectType: 'collection_task', objectId: id, workspaceId: b.workspace_id,
        details: { module_code: b.module_code, targets_individuals: b.targets_individuals, authorisation_id: b.authorisation_id ?? null, ends_at: b.ends_at } });
      return one(c, `SELECT ${TASK} FROM intelligence.collection_tasks t WHERE t.id = $1`, id);
    }));
  }

  @Get('collection-tasks')
  @Roles(...INT, 'compliance_officer', 'auditor')
  async tasks(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${TASK} FROM intelligence.collection_tasks t WHERE ($1::uuid IS NULL OR t.id > $1::uuid) ORDER BY t.id LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('collection-tasks/:taskId')
  @Roles(...INT, 'compliance_officer', 'auditor')
  async task(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('taskId') id: string) {
    uuidParam('taskId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${TASK} FROM intelligence.collection_tasks t WHERE t.id = $1`, id)));
  }

  /**
   * Starts collection. The database re-checks the licence and the legal
   * authorisation; a refusal is audited and announced
   * (`intelligence.collection.refused`) in a transaction of its own.
   */
  @Post('collection-tasks/:taskId/activation')
  @HttpCode(200)
  @Roles(...INT)
  async activate(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('taskId') id: string) {
    uuidParam('taskId', id);
    try {
      return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
        const cur = await one(c, `SELECT ${TASK} FROM intelligence.collection_tasks t WHERE t.id = $1`, id);
        if (!['draft', 'paused'].includes(cur.status)) throw new ApiProblem(409, 'intelligence.invalid_transition', 'Only a draft or paused task is activated', `it is ${cur.status}`);
        await c.query(`UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = $1`, [id]);
        await auditCustomer(c, req, p, { action: 'intelligence.collection.started', objectType: 'collection_task', objectId: id, workspaceId: cur.workspace_id,
          details: { module_code: cur.module_code, authorisation_id: cur.authorisation_id },
          event: { type: 'intelligence.collection.started', aggregateId: id, payload: { collection_task_id: id, module_code: cur.module_code,
            targets_individuals: cur.targets_individuals, authorisation_id: cur.authorisation_id, ends_at: cur.ends_at } } });
        return one(c, `SELECT ${TASK} FROM intelligence.collection_tasks t WHERE t.id = $1`, id);
      }));
    } catch (e) {
      const problem = e instanceof ApiProblem ? e : problemFromDatabase(e);
      if (problem && problem.getStatus() !== 404 && problem.code !== 'intelligence.invalid_transition' && problem.code !== 'auth.forbidden'
          && problem.code !== 'intelligence.not_permitted') {
        await this.db.withContext(ctxOf(p), async (c) => {
          const t = (await c.query('SELECT workspace_id, module_code FROM intelligence.collection_tasks WHERE id = $1', [id])).rows[0];
          if (!t) return;
          await auditCustomer(c, req, p, { action: 'intelligence.collection.refused', objectType: 'collection_task', objectId: id, workspaceId: t.workspace_id,
            details: { problem: problem.code },
            event: { type: 'intelligence.collection.refused', aggregateId: id, payload: { collection_task_id: id, module_code: t.module_code, reason: problem.code } } });
        }).catch(() => undefined);
      }
      throw e;
    }
  }

  @Post('collection-tasks/:taskId/stop')
  @HttpCode(200)
  @Roles(...INT, 'compliance_officer')
  async stop(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('taskId') id: string, @Body() body: unknown) {
    uuidParam('taskId', id);
    const b = parseBody(Stop, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await one(c, `SELECT ${TASK} FROM intelligence.collection_tasks t WHERE t.id = $1`, id);
      if (['ended', 'stopped'].includes(cur.status)) throw new ApiProblem(409, 'intelligence.task_final', 'The task has already finished', `it is ${cur.status}`);
      await c.query(`UPDATE intelligence.collection_tasks SET status = 'stopped', stop_reason = $2 WHERE id = $1`, [id, b.reason]);
      await auditCustomer(c, req, p, { action: 'intelligence.collection.stopped', objectType: 'collection_task', objectId: id, workspaceId: cur.workspace_id,
        details: { reason: b.reason },
        event: { type: 'intelligence.collection.stopped', aggregateId: id, payload: { collection_task_id: id, status: 'stopped', reason: b.reason } } });
      return one(c, `SELECT ${TASK} FROM intelligence.collection_tasks t WHERE t.id = $1`, id);
    }));
  }

  // ---------------------------------------------------------------- alerts
  @Get('alerts')
  @Roles(...TRIAGE)
  async alerts(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const severity = q.severity === undefined ? null : String(q.severity);
    const status = q.status === undefined ? null : String(q.status);
    const errors = [];
    if (severity !== null && !['info', 'low', 'medium', 'high', 'critical'].includes(severity)) errors.push({ field: '/severity', message: 'is not a severity' });
    if (status !== null && !['open', 'acknowledged', 'escalated', 'dismissed', 'closed'].includes(status)) errors.push({ field: '/status', message: 'is not a status' });
    if (errors.length) throw Problems.validation(errors);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${ALERT} FROM intelligence.alerts l WHERE ($1::uuid IS NULL OR l.id > $1::uuid) AND ($2::text IS NULL OR l.severity = $2)
          AND ($3::text IS NULL OR l.status = $3) ORDER BY l.id LIMIT $4`, [after, severity, status, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Patch('alerts/:alertId')
  @Roles(...TRIAGE)
  async triage(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('alertId') id: string, @Body() body: unknown) {
    uuidParam('alertId', id);
    const b = parseBody(AlertUpdate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await one(c, `SELECT ${ALERT} FROM intelligence.alerts l WHERE l.id = $1`, id);
      await c.query(`UPDATE intelligence.alerts SET status = COALESCE($2, status), assigned_to = COALESCE($3, assigned_to), note = COALESCE($4, note) WHERE id = $1`,
        [id, b.status ?? null, b.assigned_to ?? null, b.note ?? null]);
      await auditCustomer(c, req, p, { action: 'intelligence.alert.triaged', objectType: 'intelligence_alert', objectId: id, workspaceId: cur.workspace_id,
        details: { from: cur.status, ...b } });
      return one(c, `SELECT ${ALERT} FROM intelligence.alerts l WHERE l.id = $1`, id);
    }));
  }
}
