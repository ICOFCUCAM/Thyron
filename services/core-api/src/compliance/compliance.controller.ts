import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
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

const CASE_TYPES = ['content_review', 'policy_breach', 'misuse_report', 'platform_notice', 'legal_request', 'dsr', 'exit', 'audit_finding', 'other'] as const;
const CASE_STATUSES = ['open', 'investigating', 'action_required', 'closed'] as const;
const DSR_TYPES = ['access', 'rectification', 'erasure', 'restriction', 'portability', 'objection'] as const;
const DSR_STATUSES = ['received', 'verifying', 'in_progress', 'completed', 'refused', 'extended'] as const;
/** Migration 0022's classes of data (specification 22 §4). */
export const DATA_CLASSES = ['identity_accounts', 'draft_content', 'published_content', 'ai_execution_logs', 'ai_usage', 'editorial_approvals',
  'publishing_records', 'monitoring_events', 'observations', 'intelligence_cases', 'evidence', 'legal_authorisations', 'audit_events',
  'commercial_records'] as const;
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const ts = z.iso.datetime({ offset: true });
const uuidList = z.array(z.guid()).min(1).max(1000);

const CaseCreate = z.strictObject({
  workspace_id: z.guid().optional(), case_type: z.enum(CASE_TYPES).exclude(['dsr']), subject_ref: text(1, 300), description: text(5, 4000),
  owner_id: z.guid().optional(), due_at: ts.optional(),
});
const CaseUpdate = z.strictObject({
  status: z.enum(CASE_STATUSES).optional(), owner_id: z.guid().optional(), due_at: ts.optional(), description: text(5, 4000).optional(),
  outcome: text(5, 4000).optional(), note: text(1, 2000).optional(),
}).refine((b) => Object.keys(b).some((k) => k !== 'note'), 'names a change')
  .refine((b) => b.status !== 'closed' || b.outcome !== undefined, { path: ['outcome'], message: 'a case is closed with its outcome' });
const DsrCreate = z.strictObject({
  request_type: z.enum(DSR_TYPES), received_at: ts.optional(), subject_ref: text(1, 300).describe('Pseudonymous reference; identity documents stay in the records system'),
  description: text(5, 4000).optional(), due_at: ts.optional().describe('A shorter statutory period; the default is 30 days'),
});
const DsrUpdate = z.strictObject({
  status: z.enum(DSR_STATUSES).optional(), identity_verified: z.literal(true).optional(), response_ref: text(1, 500).optional(),
  due_at: ts.optional(), extension_reason: text(5, 2000).optional(), refusal_reason: text(5, 2000).optional(),
}).refine((b) => Object.keys(b).length > 0, 'names a change');
const HoldScope = z.strictObject({
  observation_ids: uuidList.optional(), evidence_ids: uuidList.optional(), collection_task_id: z.guid().optional(), case_id: z.guid().optional(),
  workspace_id: z.guid().optional(),
}).refine((s) => Object.keys(s).length > 0, 'names what is held');
const HoldCreate = z.strictObject({ scope: HoldScope, reason: text(5, 2000) });
const Reason = z.strictObject({ reason: text(5, 2000) });
const RetentionCreate = z.strictObject({
  data_class: z.enum(DATA_CLASSES), retention_days: z.number().int().min(1).max(36500), action: z.enum(['delete', 'anonymise', 'archive']).default('delete'),
  legal_basis: text(3, 500), effective_from: z.iso.date(),
});

const CASE = `k.id, k.workspace_id, k.case_type, k.subject_ref, k.description, k.status, k.owner_id, k.due_at, k.opened_at, k.opened_by, k.closed_at,
  k.closed_by, k.outcome, k.updated_at`;
const DSR = `d.id, d.compliance_case_id, d.request_type, d.received_at, d.due_at, d.identity_verified, d.verified_by, d.verified_at, d.status,
  d.extension_reason, d.refusal_reason, d.response_ref, d.completed_at, d.completed_by, d.updated_at,
  (d.status NOT IN ('completed', 'refused') AND now() > d.due_at) AS overdue`;
const HOLD = 'h.id, h.scope, h.reason, h.placed_by, h.placed_at, h.released_by, h.released_at, h.release_reason';
const POLICY = `r.id, r.data_class, r.retention_days, r.action, r.legal_basis, r.approved_by, to_char(r.effective_from, 'YYYY-MM-DD') AS effective_from, r.created_at,
  NOT EXISTS (SELECT 1 FROM compliance.retention_policies n WHERE n.tenant_id = r.tenant_id AND n.data_class = r.data_class
               AND n.effective_from > r.effective_from AND n.effective_from <= current_date) AND r.effective_from <= current_date AS in_force`;
const AUDIT = `e.chain_id, e.seq::text AS seq, e.tenant_id, e.workspace_id, e.actor_type, e.actor_id, e.action, e.object_type, e.object_id, e.outcome, e.reason,
  e.request_id, host(e.ip_address) AS ip_address, e.details, e.occurred_at, e.prev_hash, e.row_hash`;

const OFFICER = ['compliance_officer'];
const READERS = ['compliance_officer', 'auditor'];

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}
async function one(c: PoolClient, sql: string, ...args: unknown[]) {
  const r = (await c.query(sql, args)).rows[0];
  if (!r) throw Problems.notFound();
  return r;
}
function optionalQuery(q: Record<string, unknown>, key: string, check: (v: string) => boolean, message: string): string | null {
  if (q[key] === undefined) return null;
  const v = String(q[key]);
  if (!check(v)) throw Problems.validation([{ field: `/${key}`, message }]);
  return v;
}
const isTs = (v: string) => ts.safeParse(v).success;

/**
 * Compliance operations (specifications 08 §7, 22 §4–§5; ADR-0034): the
 * audit log and its verification, compliance cases, data subject requests,
 * legal holds, retention policies and the policy engine's decisions. Who may
 * do what, the 30-day deadline, identity verification before work, the
 * extension limit, holds' scope and the rule that policies are never
 * retroactive are the database's (migration 0022).
 */
@Controller('api/v1/compliance')
export class ComplianceController {
  constructor(private readonly db: DbService) {}

  // ---------------------------------------------------------------- audit log
  @Get('audit-events')
  @Roles(...READERS)
  async audit(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q, 'int');
    const from = optionalQuery(q, 'from', isTs, 'must be an RFC 3339 time');
    const to = optionalQuery(q, 'to', isTs, 'must be an RFC 3339 time');
    const action = optionalQuery(q, 'action', (v) => /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*(\.\*)?$/.test(v) && v.length <= 200, 'must be an action or a prefix ending in .*');
    const objectType = optionalQuery(q, 'object_type', (v) => /^[a-z][a-z0-9_]{0,63}$/.test(v), 'must be an object type');
    const objectId = optionalQuery(q, 'object_id', isUuid, 'must be a UUID');
    const actor = optionalQuery(q, 'actor_id', isUuid, 'must be a UUID');
    const rows = await this.db.withContext(ctxOf(p), async (c) => {
      const r = (await c.query(`SELECT ${AUDIT} FROM compliance.read_audit_events($1, $2, $3, $4, $5, $6, $7, $8) e`,
        [from, to, action, objectType, objectId, actor, after, limit + 1])).rows;
      // Reading the audit log is itself audited (specification 08 §7).
      await auditCustomer(c, req, p, { action: 'compliance.audit.queried', objectType: 'audit_log', objectId: null,
        details: { from, to, action, object_type: objectType, object_id: objectId, actor_id: actor, rows: Math.min(r.length, limit) } });
      return r.map((e) => ({ ...e, seq: Number(e.seq) }));
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => String(r.seq));
    return envelope(req, page, { nextCursor });
  }

  @Post('audit-chain/verification')
  @HttpCode(200)
  @Roles(...READERS)
  async verifyAudit(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = (await c.query('SELECT first_broken_seq::text, events::text, last_seq::text FROM compliance.verify_tenant_audit_chain()')).rows[0];
      const result = { intact: r.first_broken_seq === null, first_broken_seq: r.first_broken_seq === null ? null : Number(r.first_broken_seq),
        events: Number(r.events), last_seq: r.last_seq === null ? null : Number(r.last_seq), verified_at: new Date().toISOString() };
      await auditCustomer(c, req, p, { action: 'compliance.audit_chain.verified', objectType: 'audit_log', objectId: null, details: result,
        event: result.intact ? undefined : { type: 'compliance.audit_chain.broken', aggregateId: p.tenantId,
          payload: { chain_id: p.tenantId, first_broken_seq: result.first_broken_seq, verified_at: result.verified_at } } });
      return result;
    }));
  }

  @Get('policy-decisions')
  @Roles(...READERS)
  async decisions(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q, 'int');
    const decision = optionalQuery(q, 'decision', (v) => ['allow', 'block', 'escalate'].includes(v), 'must be allow, block or escalate');
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT d.id::text AS id, d.policy_code, d.policy_version, d.subject_type, d.subject_id, d.decision, d.reasons, d.decided_at
         FROM compliance.policy_decisions d WHERE ($1::bigint IS NULL OR d.id > $1::bigint) AND ($2::text IS NULL OR d.decision = $2)
        ORDER BY d.id LIMIT $3`, [after, decision, limit + 1])).rows.map((r) => ({ ...r, id: Number(r.id) })));
    const { page, nextCursor } = pageOf(rows, limit, (r) => String(r.id));
    return envelope(req, page, { nextCursor });
  }

  // ---------------------------------------------------------------- compliance cases
  @Post('cases')
  @Roles(...OFFICER)
  async openCase(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(CaseCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const owner = b.owner_id ?? p.userId;
      const k = await one(c, `INSERT INTO compliance.compliance_cases (tenant_id, workspace_id, case_type, subject_ref, description, owner_id, due_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, p.tenantId, b.workspace_id ?? null, b.case_type, b.subject_ref, b.description, owner, b.due_at ?? null);
      const row = await one(c, `SELECT ${CASE} FROM compliance.compliance_cases k WHERE k.id = $1`, k.id);
      await auditCustomer(c, req, p, { action: 'compliance.case.opened', objectType: 'compliance_case', objectId: k.id, workspaceId: b.workspace_id ?? null,
        details: { case_type: b.case_type, subject_ref: b.subject_ref, owner_id: owner },
        event: { type: 'compliance.case.opened', aggregateId: k.id, payload: { compliance_case_id: k.id, case_type: b.case_type, owner_id: owner, due_at: row.due_at } } });
      return row;
    }));
  }

  @Get('cases')
  @Roles(...READERS)
  async cases(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = optionalQuery(q, 'status', (v) => (CASE_STATUSES as readonly string[]).includes(v), 'is not a status');
    const type = optionalQuery(q, 'case_type', (v) => (CASE_TYPES as readonly string[]).includes(v), 'is not a case type');
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${CASE} FROM compliance.compliance_cases k WHERE ($1::uuid IS NULL OR k.id > $1::uuid) AND ($2::text IS NULL OR k.status = $2)
         AND ($3::text IS NULL OR k.case_type = $3) ORDER BY k.id LIMIT $4`, [after, status, type, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('cases/:complianceCaseId')
  @Roles(...READERS)
  async getCase(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('complianceCaseId') id: string) {
    uuidParam('complianceCaseId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${CASE} FROM compliance.compliance_cases k WHERE k.id = $1`, id)));
  }

  @Patch('cases/:complianceCaseId')
  @Roles(...OFFICER)
  async updateCase(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('complianceCaseId') id: string, @Body() body: unknown) {
    uuidParam('complianceCaseId', id);
    const b = parseBody(CaseUpdate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await one(c, `SELECT ${CASE} FROM compliance.compliance_cases k WHERE k.id = $1`, id);
      await c.query(`UPDATE compliance.compliance_cases SET status = COALESCE($2, status), owner_id = COALESCE($3, owner_id), due_at = COALESCE($4, due_at),
          description = COALESCE($5, description), outcome = COALESCE($6, outcome) WHERE id = $1`,
        [id, b.status ?? null, b.owner_id ?? null, b.due_at ?? null, b.description ?? null, b.outcome ?? null]);
      const now = await one(c, `SELECT ${CASE} FROM compliance.compliance_cases k WHERE k.id = $1`, id);
      await auditCustomer(c, req, p, { action: now.status === 'closed' ? 'compliance.case.closed' : 'compliance.case.updated', objectType: 'compliance_case',
        objectId: id, workspaceId: cur.workspace_id,
        details: { from: cur.status, to: now.status, owner_id: now.owner_id, note: b.note ?? null, outcome: b.outcome ?? null },
        event: now.status === 'closed' ? { type: 'compliance.case.closed', aggregateId: id,
          payload: { compliance_case_id: id, case_type: now.case_type, closed_at: now.closed_at } } : undefined });
      return now;
    }));
  }

  // ---------------------------------------------------------------- data subject requests
  /** Logs a request on a new compliance case of type `dsr`, owned by the caller. */
  @Post('data-subject-requests')
  @Roles(...OFFICER)
  async receive(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(DsrCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const k = await one(c, `INSERT INTO compliance.compliance_cases (tenant_id, case_type, subject_ref, description, owner_id)
        VALUES ($1, 'dsr', $2, $3, $4) RETURNING id`, p.tenantId, b.subject_ref, b.description ?? `Data subject request (${b.request_type})`, p.userId);
      const d = await one(c, `INSERT INTO compliance.data_subject_requests (tenant_id, compliance_case_id, request_type, received_at, due_at)
        VALUES ($1, $2, $3, COALESCE($4::timestamptz, now()), $5) RETURNING id`, p.tenantId, k.id, b.request_type, b.received_at ?? null, b.due_at ?? null);
      const row = await one(c, `SELECT ${DSR} FROM compliance.data_subject_requests d WHERE d.id = $1`, d.id);
      await auditCustomer(c, req, p, { action: 'compliance.dsr.received', objectType: 'data_subject_request', objectId: d.id,
        details: { compliance_case_id: k.id, request_type: b.request_type, due_at: row.due_at },
        event: { type: 'compliance.dsr.received', aggregateId: d.id, payload: { data_subject_request_id: d.id, request_type: b.request_type, due_at: row.due_at } } });
      return row;
    }));
  }

  @Get('data-subject-requests')
  @Roles(...READERS)
  async dsrs(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = optionalQuery(q, 'status', (v) => (DSR_STATUSES as readonly string[]).includes(v), 'is not a status');
    const overdue = optionalQuery(q, 'overdue', (v) => v === 'true' || v === 'false', 'must be true or false');
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT * FROM (SELECT ${DSR} FROM compliance.data_subject_requests d) d WHERE ($1::uuid IS NULL OR d.id > $1::uuid) AND ($2::text IS NULL OR d.status = $2)
         AND ($3::boolean IS NULL OR d.overdue = $3) ORDER BY d.id LIMIT $4`, [after, status, overdue, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('data-subject-requests/:requestId')
  @Roles(...READERS)
  async dsr(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('requestId') id: string) {
    uuidParam('requestId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${DSR} FROM compliance.data_subject_requests d WHERE d.id = $1`, id)));
  }

  /** Verify identity, work on, extend, complete or refuse a request (specification 22 §5). */
  @Patch('data-subject-requests/:requestId')
  @Roles(...OFFICER)
  async updateDsr(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('requestId') id: string, @Body() body: unknown) {
    uuidParam('requestId', id);
    const b = parseBody(DsrUpdate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await one(c, `SELECT ${DSR} FROM compliance.data_subject_requests d WHERE d.id = $1`, id);
      await c.query(`UPDATE compliance.data_subject_requests SET status = COALESCE($2, status), identity_verified = COALESCE($3, identity_verified),
          response_ref = COALESCE($4, response_ref), due_at = COALESCE($5, due_at), extension_reason = COALESCE($6, extension_reason),
          refusal_reason = COALESCE($7, refusal_reason) WHERE id = $1`,
        [id, b.status ?? null, b.identity_verified ?? null, b.response_ref ?? null, b.due_at ?? null, b.extension_reason ?? null, b.refusal_reason ?? null]);
      const now = await one(c, `SELECT ${DSR} FROM compliance.data_subject_requests d WHERE d.id = $1`, id);
      await auditCustomer(c, req, p, { action: now.status !== cur.status ? `compliance.dsr.${now.status}` : 'compliance.dsr.updated',
        objectType: 'data_subject_request', objectId: id,
        details: { from: cur.status, to: now.status, identity_verified: now.identity_verified, due_at: now.due_at, extension_reason: b.extension_reason ?? null,
          refusal_reason: b.refusal_reason ?? null, response_ref: b.response_ref ?? null } });
      return now;
    }));
  }

  // ---------------------------------------------------------------- legal holds
  @Post('legal-holds')
  @Roles(...OFFICER)
  async hold(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(HoldCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const h = await one(c, `INSERT INTO compliance.legal_holds (tenant_id, scope, reason, placed_by) VALUES ($1, $2, $3, $4) RETURNING id`,
        p.tenantId, JSON.stringify(b.scope), b.reason, p.userId);
      await auditCustomer(c, req, p, { action: 'compliance.legal_hold.placed', objectType: 'legal_hold', objectId: h.id, details: { scope: b.scope, reason: b.reason },
        event: { type: 'compliance.legal_hold.placed', aggregateId: h.id, payload: { legal_hold_id: h.id, scope: b.scope } } });
      return one(c, `SELECT ${HOLD} FROM compliance.legal_holds h WHERE h.id = $1`, h.id);
    }));
  }

  @Get('legal-holds')
  @Roles(...READERS)
  async holds(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const active = optionalQuery(q, 'active', (v) => v === 'true' || v === 'false', 'must be true or false');
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${HOLD} FROM compliance.legal_holds h WHERE ($1::uuid IS NULL OR h.id > $1::uuid) AND ($2::boolean IS NULL OR (h.released_at IS NULL) = $2)
        ORDER BY h.id LIMIT $3`, [after, active, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('legal-holds/:holdId/release')
  @HttpCode(200)
  @Roles(...OFFICER)
  async release(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('holdId') id: string, @Body() body: unknown) {
    uuidParam('holdId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM compliance.legal_holds WHERE id = $1', id);
      await c.query('UPDATE compliance.legal_holds SET released_at = now(), release_reason = $2 WHERE id = $1', [id, b.reason]);
      await auditCustomer(c, req, p, { action: 'compliance.legal_hold.released', objectType: 'legal_hold', objectId: id, details: { reason: b.reason },
        event: { type: 'compliance.legal_hold.released', aggregateId: id, payload: { legal_hold_id: id } } });
      return one(c, `SELECT ${HOLD} FROM compliance.legal_holds h WHERE h.id = $1`, id);
    }));
  }

  // ---------------------------------------------------------------- retention policies
  @Post('retention-policies')
  @Roles(...OFFICER)
  async addPolicy(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(RetentionCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = await one(c, `INSERT INTO compliance.retention_policies (tenant_id, data_class, retention_days, action, legal_basis, approved_by, effective_from)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, p.tenantId, b.data_class, b.retention_days, b.action, b.legal_basis, p.userId, b.effective_from);
      await auditCustomer(c, req, p, { action: 'compliance.retention_policy.approved', objectType: 'retention_policy', objectId: r.id, details: b });
      return one(c, `SELECT ${POLICY} FROM compliance.retention_policies r WHERE r.id = $1`, r.id);
    }));
  }

  @Get('retention-policies')
  @Roles(...READERS)
  async policies(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const dataClass = optionalQuery(q, 'data_class', (v) => (DATA_CLASSES as readonly string[]).includes(v), 'is not a data class');
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${POLICY} FROM compliance.retention_policies r WHERE ($1::uuid IS NULL OR r.id > $1::uuid) AND ($2::text IS NULL OR r.data_class = $2)
        ORDER BY r.id LIMIT $3`, [after, dataClass, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }
}
