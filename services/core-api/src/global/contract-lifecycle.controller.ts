import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentStaff, Staff } from '../auth/decorators';
import type { StaffPrincipal } from '../auth/staff';
import { StaffDbService } from '../db/staff-db.service';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditStaff } from './staff-actions';

/**
 * The contract lifecycle for THYRON commercial administration (specification
 * 11 §4.2, §9.1, §9.4, §10.3, §16, §17; migration 0035): the §9.1 documents,
 * named approvals under the §16 matrix, amendments applied on their
 * effective date, milestones and their acceptance, SLA commitments linked to
 * the platform's SLOs, IP schedules, subcontracts, maintenance periods and
 * the release entitlement they give a perpetual licence, and renewal alerts.
 * Who approved, recorded or accepted something is always the signed-in staff
 * member, never a name typed in; the database enforces every rule (two-person
 * rule, digests of what was approved, documents before signature).
 */

const reason = z.string().trim().min(5).max(500);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const sha256 = z.string().regex(/^[0-9a-f]{64}$/, 'must be a lower-case hex SHA-256');
const ref = z.string().trim().min(3).max(200);
const note = z.string().trim().min(1).max(2000);
export const DOCUMENT_TYPES = ['master_services_agreement', 'software_licence_agreement', 'statement_of_work', 'implementation_acceptance_schedule',
  'data_processing_agreement', 'security_data_residency_schedule', 'service_level_agreement', 'maintenance_support_agreement',
  'infrastructure_hosting_schedule', 'training_knowledge_transfer_schedule', 'change_control_procedure', 'business_continuity_dr_schedule',
  'audit_compliance_schedule', 'exit_transition_schedule'] as const;
export const CAPACITIES = ['commercial', 'legal', 'executive', 'security', 'board'] as const;
const TERM_FIELDS = ['jurisdictions', 'environments', 'institutional_users', 'connected_accounts', 'api_requests_per_minute', 'data_limits',
  'affiliates', 'subcontracting_rights', 'partner_rights', 'renewal_terms', 'support_entitlement', 'audit_rights'] as const;

const DocumentCreate = z.strictObject({ document_type: z.enum(DOCUMENT_TYPES), title: z.string().trim().min(2).max(200).optional(),
  storage_key: z.string().trim().min(3).max(500).regex(/^\S+$/, 'has no spaces'), content_sha256: sha256, amendment_id: z.guid().optional(), note: note.optional(), reason });
const ApprovalCreate = z.strictObject({ subject: z.enum(['contract', 'amendment', 'ip_schedule', 'subcontract']).default('contract'), subject_id: z.guid().optional(),
  capacity: z.enum(CAPACITIES), decision: z.enum(['approved', 'refused']), delegated: z.boolean().default(false), decision_reference: ref.optional(), note: note.optional() })
  .refine((b) => (b.subject === 'contract') === (b.subject_id === undefined), { message: 'subject_id names the amendment, IP schedule or subcontract (and only those)', path: ['subject_id'] });
const AmendmentChanges = z.strictObject({
  contract: z.strictObject({ term_end: date.optional(), total_contract_value_minor: z.number().int().min(0).optional(),
    renewal_notice_days: z.array(z.number().int().min(1).max(365)).min(1).max(5).optional() })
    .refine((v) => Object.keys(v).length > 0, 'name at least one field').optional(),
  licence_terms: z.array(z.strictObject({ licence_id: z.guid(), set: z.record(z.enum(TERM_FIELDS), z.unknown())
    .refine((v) => Object.keys(v).length > 0, 'name at least one term') })).min(1).max(20).optional(),
});
const AmendmentCreate = z.strictObject({ effective_at: date, summary: z.string().trim().min(5).max(2000), changes: AmendmentChanges.default({}), reason });
const AmendmentUpdate = z.strictObject({ effective_at: date.optional(), summary: z.string().trim().min(5).max(2000).optional(), changes: AmendmentChanges.optional(), reason });
const MilestoneCreate = z.strictObject({ sequence: z.number().int().min(1).max(1000), name: z.string().trim().min(2).max(200),
  payment_percentage: z.number().min(0).max(100), acceptance_criteria: z.string().trim().min(5).max(4000), payment_requires_acceptance: z.boolean().default(true),
  due_on: date.optional(), reason });
const MilestoneUpdate = z.strictObject({ sequence: z.number().int().min(1).max(1000).optional(), name: z.string().trim().min(2).max(200).optional(),
  payment_percentage: z.number().min(0).max(100).optional(), acceptance_criteria: z.string().trim().min(5).max(4000).optional(),
  payment_requires_acceptance: z.boolean().optional(), due_on: date.nullable().optional(), reason });
const StaffAcceptance = z.strictObject({ evidence_ref: ref, evidence_sha256: sha256, note: note.optional(), reason });
const SlaCreate = z.strictObject({ slo_code: z.string().regex(/^[a-z][a-z0-9-]{1,60}$/).optional(), metric: z.string().trim().min(2).max(200),
  target: z.string().trim().min(1).max(200), target_value: z.number().min(0).optional(), target_unit: z.enum(['percent', 'milliseconds', 'seconds', 'minutes', 'hours', 'days', 'count']).optional(),
  measurement_period: z.string().trim().min(2).max(100), service_credit: z.string().trim().min(2).max(500).optional(),
  service_credit_pct: z.number().gt(0).max(100).optional(), amendment_id: z.guid().optional(), reason })
  .refine((b) => (b.target_value === undefined) === (b.target_unit === undefined), { message: 'target_value and target_unit go together', path: ['target_unit'] });
const SlaRetire = z.strictObject({ amendment_id: z.guid().optional(), reason });
const IpScheduleCreate = z.strictObject({ deliverable: z.string().trim().min(2).max(200), description: z.string().trim().min(5).max(4000),
  ownership: z.enum(['thyron_retained', 'customer_licensed_internal_use', 'assigned_to_customer']), reusable_platform_improvement: z.boolean().default(false),
  licence_terms: z.string().trim().min(5).max(4000).optional(), licence_back: z.string().trim().min(5).max(4000).optional(),
  valuation_reference: ref.optional(), agreement_reference: ref.optional(), agreement_sha256: sha256.optional(), amendment_id: z.guid().optional(), reason });
const SubcontractCreate = z.strictObject({ subcontractor_name: z.string().trim().min(2).max(200), partner_id: z.guid().optional(),
  services: z.array(z.enum(['implementation', 'integration', 'hosting', 'managed_operations', 'support', 'training', 'development'])).min(1).max(7)
    .refine((a) => new Set(a).size === a.length, 'lists each service once'),
  scope: z.string().trim().min(5).max(4000), customer_data_access: z.enum(['none', 'metadata', 'customer_data']),
  locations: z.array(z.string().trim().min(2).max(64)).max(20).default([]), security_obligations: z.string().trim().min(5).max(4000), reason });
const SubcontractStatus = z.strictObject({ status: z.enum(['approved', 'active', 'ended', 'withdrawn']), reason });
const MaintenanceCreate = z.strictObject({ period_start: date, period_end: date, fee_percentage: z.number().min(0).max(100),
  covers: z.array(z.enum(['security_updates', 'defect_corrections', 'minor_releases', 'compatibility_updates', 'technical_support'])).min(1).max(5).optional(), reason })
  .refine((b) => b.period_end > b.period_start, { message: 'ends after it starts', path: ['period_end'] });
const Reason = z.strictObject({ reason });
const CapacityGrant = z.strictObject({ operator_id: z.guid(), capacity: z.enum(CAPACITIES), title: z.string().trim().min(2).max(200), reason });

const CONTRACT_HEAD = `id, tenant_id, reference, contract_type, edition, status, approval_authority, approved_by, signed_at, created_by,
  to_char(term_start, 'YYYY-MM-DD') AS term_start, to_char(term_end, 'YYYY-MM-DD') AS term_end, currency, total_contract_value_minor, renewal_notice_days`;
const DOCUMENT = 'id, contract_id, tenant_id, document_type, version, title, storage_key, content_sha256, amendment_id, note, recorded_by, created_at';
const APPROVAL = `id, contract_id, tenant_id, subject, subject_id, capacity, decision, delegated, decision_reference, approver_id, approver_name, approver_title,
  terms_digest, note, decided_at`;
const AMENDMENT = `id, contract_id, tenant_id, amendment_no, to_char(effective_at, 'YYYY-MM-DD') AS effective_at, summary, changes, previous, status,
  approved_by, approved_at, applied_at, cancelled_at, cancel_reason, recorded_by, created_at`;
const MILESTONE = `id, contract_id, tenant_id, sequence, name, payment_percentage::float8 AS payment_percentage, acceptance_criteria, payment_requires_acceptance,
  to_char(due_on, 'YYYY-MM-DD') AS due_on, accepted_at, accepted_by, acceptance_route, accepted_by_user, accepted_by_operator, acceptance_evidence_ref,
  acceptance_evidence_sha256, acceptance_note, created_by, created_at`;
const SLA = `id, contract_id, tenant_id, slo_code, metric, target, target_value::float8 AS target_value, target_unit, measurement_period, service_credit,
  service_credit_pct::float8 AS service_credit_pct, status, amendment_id, recorded_by, recorded_at, retired_at, retire_reason`;
const IP = `id, contract_id, tenant_id, deliverable, description, ownership, reusable_platform_improvement, licence_terms, licence_back, valuation_reference,
  agreement_reference, agreement_sha256, status, amendment_id, recorded_by, recorded_at, approved_at, approved_by, withdrawn_at, withdraw_reason`;
const SUB = `id, contract_id, tenant_id, subcontractor_name, partner_id, services, scope, customer_data_access, locations, security_obligations, major, status,
  recorded_by, recorded_at, approved_at, approved_by, status_changed_at, status_reason`;
const MAINT = `id, licence_id, tenant_id, fee_percentage::float8 AS fee_percentage, to_char(period_start, 'YYYY-MM-DD') AS period_start,
  to_char(period_end, 'YYYY-MM-DD') AS period_end, covers, status, recorded_by, recorded_at, status_changed_at, status_reason`;
const ALERT = `a.id, a.tenant_id, a.licence_id, a.subject, a.maintenance_period_id, to_char(a.due_at, 'YYYY-MM-DD') AS due_at, a.notice_days, a.status,
  a.raised_at, a.acknowledged_by, a.acknowledged_at, a.closed_at, l.contract_id, l.licence_model, l.edition`;
const CAPACITY = 'g.id, g.operator_id, global.operator_name(g.operator_id) AS operator_name, g.capacity, g.title, g.status, g.granted_by, g.granted_at, g.grant_reason, g.revoked_by, g.revoked_at, g.revoke_reason';

function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

async function contractOf(c: PoolClient, id: string) {
  const r = (await c.query(`SELECT ${CONTRACT_HEAD} FROM commercial.contracts WHERE id = $1`, [id])).rows[0];
  if (!r) throw Problems.notFound();
  return r;
}

async function one(c: PoolClient, sql: string, params: unknown[]) {
  const r = (await c.query(sql, params)).rows[0];
  if (!r) throw Problems.notFound();
  return r;
}

/** Where the contract stands: the documents it still needs, the approvals its authority needs on its current terms. */
async function lifecycleOf(c: PoolClient, id: string) {
  const contract = await contractOf(c, id);
  const q = async (sql: string) => (await c.query(sql, [id])).rows;
  const [needs] = await q(`SELECT commercial.missing_contract_documents($1, 'signature') AS signature, commercial.missing_contract_documents($1, 'maintenance') AS maintenance,
    commercial.contract_authorities($1) AS authorities, commercial.contract_digest($1) AS terms_digest`);
  const required = await q(`SELECT DISTINCT r.document_type, r.required_for FROM commercial.contracts c
      JOIN global.contract_document_requirements r ON (r.contract_type IS NULL OR r.contract_type = c.contract_type) AND (r.edition IS NULL OR r.edition = c.edition)
     WHERE c.id = $1 ORDER BY r.required_for, r.document_type`);
  const unmet = await q(`SELECT u.authority, u.capacity FROM commercial.unmet_approvals($1, 'contract', NULL, commercial.contract_authorities($1), commercial.contract_digest($1)) u`);
  const rules = await q(`SELECT r.rule_code, r.decision, r.authority FROM commercial.contracts c,
      commercial.required_authorities('contract', jsonb_build_object('edition', c.edition, 'contract_type', c.contract_type)) r WHERE c.id = $1`);
  const draftIp = (await q(`SELECT count(*)::int AS n FROM commercial.ip_schedules WHERE contract_id = $1 AND status = 'draft'`))[0].n as number;
  const signable = ['draft', 'negotiation'].includes(contract.status) && needs.signature.length === 0 && unmet.length === 0 && draftIp === 0;
  return { contract, required_documents: required, missing_documents: { signature: needs.signature, maintenance: needs.maintenance },
    approval: { rules, authorities: needs.authorities, unmet, terms_digest: needs.terms_digest }, draft_ip_schedules: draftIp, signable };
}

@Controller('api/v1/global')
export class ContractLifecycleController {
  constructor(private readonly db: StaffDbService) {}

  // ------------------------------------------------------------ the matrix and the approvers
  /** The §16 approval matrix, the §9.1 document requirements and the platform SLOs, as data. */
  @Get('approval-matrix')
  @Staff('commercial_admin', 'platform_super_admin')
  async matrix(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    const out = await this.db.tx(s, async (c) => ({
      capacities: (await c.query('SELECT code, description FROM global.approval_capacities ORDER BY code')).rows,
      authorities: (await c.query('SELECT code, description, required_capacities, delegable_to_executive FROM global.approval_authorities ORDER BY code')).rows,
      rules: (await c.query('SELECT code, decision, subject, condition, authority, source FROM global.approval_rules ORDER BY subject, code')).rows,
      document_requirements: (await c.query(`SELECT required_for, contract_type, edition, document_type, source FROM global.contract_document_requirements
        ORDER BY required_for, contract_type NULLS FIRST, edition NULLS FIRST, document_type`)).rows,
      service_level_objectives: (await c.query('SELECT code, objective::float8 AS objective, window_days FROM global.service_level_objectives ORDER BY code')).rows,
    }));
    return envelope(req, out);
  }

  @Get('approver-capacities')
  @Staff('commercial_admin', 'platform_super_admin')
  async capacities(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['active', 'revoked'].includes(status)) throw Problems.validation([{ field: '/status', message: 'is active or revoked' }]);
    const rows = await this.db.tx(s, async (c) => (await c.query(`SELECT ${CAPACITY} FROM global.approver_capacities g
      WHERE ($1::uuid IS NULL OR g.id > $1::uuid) AND ($2::text IS NULL OR g.status = $2) ORDER BY g.id LIMIT $3`, [after, status, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** A super administrator names a commercial administrator as an approver in one capacity (never themselves: they are not commercial administrators). */
  @Post('approver-capacities')
  @Staff('platform_super_admin')
  async grantCapacity(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(CapacityGrant, body);
    const row = await this.db.tx(s, async (c) => {
      const r = (await c.query(`INSERT INTO global.approver_capacities (operator_id, capacity, title, grant_reason) VALUES ($1, $2, $3, $4) RETURNING id`,
        [b.operator_id, b.capacity, b.title, b.reason])).rows[0];
      const g = await one(c, `SELECT ${CAPACITY} FROM global.approver_capacities g WHERE g.id = $1`, [r.id]);
      await auditStaff(c, req, s, { action: 'commercial.approver_capacity.granted', objectType: 'approver_capacity', objectId: g.id, reason: b.reason,
        details: { operator_id: g.operator_id, capacity: g.capacity, title: g.title } });
      return g;
    });
    res.status(201).setHeader('Location', `/api/v1/global/approver-capacities/${row.id}`);
    return envelope(req, row);
  }

  @Post('approver-capacities/:capacityId/revoke')
  @Staff('platform_super_admin')
  @HttpCode(200)
  async revokeCapacity(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('capacityId') id: string, @Body() body: unknown) {
    uuidParam('capacityId', id);
    const b = parseBody(Reason, body);
    const row = await this.db.tx(s, async (c) => {
      await one(c, `UPDATE global.approver_capacities SET status = 'revoked', revoke_reason = $2 WHERE id = $1 RETURNING id`, [id, b.reason]);
      const g = await one(c, `SELECT ${CAPACITY} FROM global.approver_capacities g WHERE g.id = $1`, [id]);
      await auditStaff(c, req, s, { action: 'commercial.approver_capacity.revoked', objectType: 'approver_capacity', objectId: id, reason: b.reason,
        details: { operator_id: g.operator_id, capacity: g.capacity } });
      return g;
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ one contract's lifecycle
  @Get('contracts/:contractId/lifecycle')
  @Staff('commercial_admin')
  async lifecycle(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string) {
    uuidParam('contractId', id);
    return envelope(req, await this.db.tx(s, (c) => lifecycleOf(c, id)));
  }

  @Get('contracts/:contractId/documents')
  @Staff('commercial_admin')
  async documents(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Query() q: Record<string, unknown>) {
    return this.listOf(req, s, q, id, `SELECT ${DOCUMENT} FROM commercial.contract_documents`);
  }

  /** Records a version of a §9.1 document (where it is kept and its SHA-256). After signature, only under a draft amendment. */
  @Post('contracts/:contractId/documents')
  @Staff('commercial_admin')
  async recordDocument(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Body() body: unknown) {
    uuidParam('contractId', id);
    const b = parseBody(DocumentCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const k = await contractOf(c, id);
      const r = (await c.query(`INSERT INTO commercial.contract_documents (contract_id, tenant_id, document_type, title, storage_key, content_sha256, amendment_id, note)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${DOCUMENT}`, [id, k.tenant_id, b.document_type, b.title ?? null, b.storage_key, b.content_sha256,
        b.amendment_id ?? null, b.note ?? null])).rows[0];
      await auditStaff(c, req, s, { action: 'commercial.contract_document.recorded', objectType: 'contract_document', objectId: r.id, reason: b.reason,
        details: { contract_id: id, tenant_id: k.tenant_id, document_type: r.document_type, version: r.version, content_sha256: r.content_sha256, amendment_id: r.amendment_id } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/contracts/${id}/documents/${row.id}`);
    return envelope(req, row);
  }

  @Get('contracts/:contractId/approvals')
  @Staff('commercial_admin')
  async approvals(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Query() q: Record<string, unknown>) {
    return this.listOf(req, s, q, id, `SELECT ${APPROVAL} FROM commercial.contract_approvals`);
  }

  /**
   * Records the signed-in staff member's decision, in a capacity they hold,
   * on the subject's current terms (the database computes the digest). Whoever
   * recorded the subject cannot approve it.
   */
  @Post('contracts/:contractId/approvals')
  @Staff('commercial_admin')
  async recordApproval(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Body() body: unknown) {
    uuidParam('contractId', id);
    const b = parseBody(ApprovalCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const k = await contractOf(c, id);
      const r = (await c.query(`INSERT INTO commercial.contract_approvals (contract_id, subject, subject_id, capacity, decision, delegated, decision_reference, note)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${APPROVAL}`, [id, b.subject, b.subject_id ?? null, b.capacity, b.decision, b.delegated,
        b.decision_reference ?? null, b.note ?? null])).rows[0];
      await auditStaff(c, req, s, { action: `commercial.approval.${b.decision}`, objectType: 'contract_approval', objectId: r.id,
        details: { contract_id: id, tenant_id: k.tenant_id, subject: r.subject, subject_id: r.subject_id, capacity: r.capacity, delegated: r.delegated,
          decision_reference: r.decision_reference, terms_digest: r.terms_digest } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/contracts/${id}/approvals/${row.id}`);
    return envelope(req, row);
  }

  // ------------------------------------------------------------ amendments (C-008)
  @Get('contracts/:contractId/amendments')
  @Staff('commercial_admin')
  async amendments(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Query() q: Record<string, unknown>) {
    return this.listOf(req, s, q, id, `SELECT ${AMENDMENT} FROM commercial.contract_amendments`);
  }

  @Post('contracts/:contractId/amendments')
  @Staff('commercial_admin')
  async recordAmendment(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Body() body: unknown) {
    uuidParam('contractId', id);
    const b = parseBody(AmendmentCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const k = await contractOf(c, id);
      const r = (await c.query(`INSERT INTO commercial.contract_amendments (contract_id, tenant_id, effective_at, summary, changes) VALUES ($1, $2, $3, $4, $5)
        RETURNING ${AMENDMENT}`, [id, k.tenant_id, b.effective_at, b.summary, JSON.stringify(b.changes)])).rows[0];
      await auditStaff(c, req, s, { action: 'commercial.amendment.recorded', objectType: 'contract_amendment', objectId: r.id, reason: b.reason,
        details: { contract_id: id, tenant_id: k.tenant_id, amendment_no: r.amendment_no, effective_at: r.effective_at, changed: Object.keys(b.changes) } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/amendments/${row.id}`);
    return envelope(req, row);
  }

  /** Changes a draft amendment (its approvals then no longer match). */
  @Patch('amendments/:amendmentId')
  @Staff('commercial_admin')
  async updateAmendment(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('amendmentId') id: string, @Body() body: unknown) {
    uuidParam('amendmentId', id);
    const b = parseBody(AmendmentUpdate, body);
    const sets: string[] = []; const vals: unknown[] = [id];
    if (b.effective_at !== undefined) { vals.push(b.effective_at); sets.push(`effective_at = $${vals.length}`); }
    if (b.summary !== undefined) { vals.push(b.summary); sets.push(`summary = $${vals.length}`); }
    if (b.changes !== undefined) { vals.push(JSON.stringify(b.changes)); sets.push(`changes = $${vals.length}`); }
    if (sets.length === 0) throw Problems.validation([{ field: '/', message: 'name at least one field to change' }]);
    return envelope(req, await this.amendmentChange(req, s, id, `UPDATE commercial.contract_amendments SET ${sets.join(', ')} WHERE id = $1`, vals,
      'commercial.amendment.updated', b.reason));
  }

  /** Approves a draft amendment once the approvals its contract's authority needs are recorded on it. */
  @Post('amendments/:amendmentId/approve')
  @Staff('commercial_admin')
  @HttpCode(200)
  async approveAmendment(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('amendmentId') id: string, @Body() body: unknown) {
    uuidParam('amendmentId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.amendmentChange(req, s, id, `UPDATE commercial.contract_amendments SET status = 'approved' WHERE id = $1`, [id],
      'commercial.amendment.approved', b.reason));
  }

  @Post('amendments/:amendmentId/cancel')
  @Staff('commercial_admin')
  @HttpCode(200)
  async cancelAmendment(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('amendmentId') id: string, @Body() body: unknown) {
    uuidParam('amendmentId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.amendmentChange(req, s, id, `UPDATE commercial.contract_amendments SET status = 'cancelled', cancel_reason = $2 WHERE id = $1`,
      [id, b.reason], 'commercial.amendment.cancelled', b.reason));
  }

  /** Applies the contract's approved amendments whose effective date has come (never early; the scheduled check does the same every round). */
  @Post('contracts/:contractId/amendments/apply')
  @Staff('commercial_admin')
  @HttpCode(200)
  async applyAmendments(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Body() body: unknown) {
    uuidParam('contractId', id);
    const b = parseBody(Reason, body);
    const out = await this.db.tx(s, async (c) => {
      const k = await contractOf(c, id);
      const applied = (await c.query(`SELECT amendment_id, amendment_no, to_char(effective_at, 'YYYY-MM-DD') AS effective_at FROM commercial.apply_due_amendments($1)`, [id])).rows;
      await auditStaff(c, req, s, { action: 'commercial.amendments.applied', objectType: 'contract', objectId: id, reason: b.reason,
        details: { tenant_id: k.tenant_id, applied: applied.map((a) => a.amendment_id) } });
      return { contract_id: id, applied, contract: await contractOf(c, id) };
    });
    return envelope(req, out);
  }

  // ------------------------------------------------------------ milestones (§9.4)
  @Get('contracts/:contractId/milestones')
  @Staff('commercial_admin')
  async milestones(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Query() q: Record<string, unknown>) {
    return this.listOf(req, s, q, id, `SELECT ${MILESTONE} FROM commercial.contract_milestones`);
  }

  @Post('contracts/:contractId/milestones')
  @Staff('commercial_admin')
  async createMilestone(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Body() body: unknown) {
    uuidParam('contractId', id);
    const b = parseBody(MilestoneCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const k = await contractOf(c, id);
      const r = (await c.query(`INSERT INTO commercial.contract_milestones (contract_id, tenant_id, sequence, name, payment_percentage, acceptance_criteria,
          payment_requires_acceptance, due_on) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${MILESTONE}`,
        [id, k.tenant_id, b.sequence, b.name, b.payment_percentage, b.acceptance_criteria, b.payment_requires_acceptance, b.due_on ?? null])).rows[0];
      await auditStaff(c, req, s, { action: 'commercial.milestone.created', objectType: 'contract_milestone', objectId: r.id, reason: b.reason,
        details: { contract_id: id, tenant_id: k.tenant_id, sequence: r.sequence, payment_percentage: r.payment_percentage } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/milestones/${row.id}`);
    return envelope(req, row);
  }

  @Patch('milestones/:milestoneId')
  @Staff('commercial_admin')
  async updateMilestone(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('milestoneId') id: string, @Body() body: unknown) {
    uuidParam('milestoneId', id);
    const b = parseBody(MilestoneUpdate, body) as Record<string, unknown> & { reason: string };
    const cols = ['sequence', 'name', 'payment_percentage', 'acceptance_criteria', 'payment_requires_acceptance', 'due_on'].filter((k) => b[k] !== undefined);
    if (cols.length === 0) throw Problems.validation([{ field: '/', message: 'name at least one field to change' }]);
    const row = await this.db.tx(s, async (c) => {
      await one(c, `UPDATE commercial.contract_milestones SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING id`, [id, ...cols.map((k) => b[k])]);
      const r = await one(c, `SELECT ${MILESTONE} FROM commercial.contract_milestones WHERE id = $1`, [id]);
      await auditStaff(c, req, s, { action: 'commercial.milestone.updated', objectType: 'contract_milestone', objectId: id, reason: b.reason,
        details: { contract_id: r.contract_id, tenant_id: r.tenant_id, fields: cols } });
      return r;
    });
    return envelope(req, row);
  }

  /** THYRON records a customer's acceptance only with its evidence: the signed acceptance's reference and SHA-256. */
  @Post('milestones/:milestoneId/acceptance')
  @Staff('commercial_admin')
  @HttpCode(200)
  async recordAcceptance(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('milestoneId') id: string, @Body() body: unknown) {
    uuidParam('milestoneId', id);
    const b = parseBody(StaffAcceptance, body);
    const row = await this.db.tx(s, async (c) => {
      await one(c, `UPDATE commercial.contract_milestones SET accepted_at = now(), acceptance_evidence_ref = $2, acceptance_evidence_sha256 = $3, acceptance_note = $4
        WHERE id = $1 RETURNING id`, [id, b.evidence_ref, b.evidence_sha256, b.note ?? null]);
      const r = await one(c, `SELECT ${MILESTONE} FROM commercial.contract_milestones WHERE id = $1`, [id]);
      await auditStaff(c, req, s, { action: 'commercial.milestone.accepted', objectType: 'contract_milestone', objectId: id, reason: b.reason,
        details: { contract_id: r.contract_id, tenant_id: r.tenant_id, route: r.acceptance_route, evidence_ref: r.acceptance_evidence_ref, evidence_sha256: r.acceptance_evidence_sha256 },
        event: { type: 'milestone.accepted', aggregateId: id, payload: { milestone_id: id, contract_id: r.contract_id, tenant_id: r.tenant_id, route: r.acceptance_route,
          accepted_at: r.accepted_at, payment_percentage: r.payment_percentage } } });
      return r;
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ SLA commitments
  @Get('contracts/:contractId/sla-commitments')
  @Staff('commercial_admin')
  async slas(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Query() q: Record<string, unknown>) {
    return this.listOf(req, s, q, id, `SELECT ${SLA} FROM commercial.sla_commitments`);
  }

  @Post('contracts/:contractId/sla-commitments')
  @Staff('commercial_admin')
  async createSla(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Body() body: unknown) {
    uuidParam('contractId', id);
    const b = parseBody(SlaCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const k = await contractOf(c, id);
      const r = (await c.query(`INSERT INTO commercial.sla_commitments (contract_id, tenant_id, slo_code, metric, target, target_value, target_unit, measurement_period,
          service_credit, service_credit_pct, amendment_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${SLA}`,
        [id, k.tenant_id, b.slo_code ?? null, b.metric, b.target, b.target_value ?? null, b.target_unit ?? null, b.measurement_period, b.service_credit ?? null,
          b.service_credit_pct ?? null, b.amendment_id ?? null])).rows[0];
      await auditStaff(c, req, s, { action: 'commercial.sla_commitment.recorded', objectType: 'sla_commitment', objectId: r.id, reason: b.reason,
        details: { contract_id: id, tenant_id: k.tenant_id, slo_code: r.slo_code, amendment_id: r.amendment_id } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/sla-commitments/${row.id}`);
    return envelope(req, row);
  }

  @Post('sla-commitments/:commitmentId/retire')
  @Staff('commercial_admin')
  @HttpCode(200)
  async retireSla(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('commitmentId') id: string, @Body() body: unknown) {
    uuidParam('commitmentId', id);
    const b = parseBody(SlaRetire, body);
    const row = await this.db.tx(s, async (c) => {
      await one(c, `UPDATE commercial.sla_commitments SET status = 'retired', retire_reason = $2, amendment_id = COALESCE($3, amendment_id) WHERE id = $1 RETURNING id`,
        [id, b.reason, b.amendment_id ?? null]);
      const r = await one(c, `SELECT ${SLA} FROM commercial.sla_commitments WHERE id = $1`, [id]);
      await auditStaff(c, req, s, { action: 'commercial.sla_commitment.retired', objectType: 'sla_commitment', objectId: id, reason: b.reason,
        details: { contract_id: r.contract_id, tenant_id: r.tenant_id, amendment_id: r.amendment_id } });
      return r;
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ IP schedules (§10.3)
  @Get('contracts/:contractId/ip-schedules')
  @Staff('commercial_admin')
  async ipSchedules(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Query() q: Record<string, unknown>) {
    return this.listOf(req, s, q, id, `SELECT ${IP} FROM commercial.ip_schedules`);
  }

  @Post('contracts/:contractId/ip-schedules')
  @Staff('commercial_admin')
  async createIpSchedule(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Body() body: unknown) {
    uuidParam('contractId', id);
    const b = parseBody(IpScheduleCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const k = await contractOf(c, id);
      const r = (await c.query(`INSERT INTO commercial.ip_schedules (contract_id, tenant_id, deliverable, description, ownership, reusable_platform_improvement, licence_terms,
          licence_back, valuation_reference, agreement_reference, agreement_sha256, amendment_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING ${IP}`,
        [id, k.tenant_id, b.deliverable, b.description, b.ownership, b.reusable_platform_improvement, b.licence_terms ?? null, b.licence_back ?? null,
          b.valuation_reference ?? null, b.agreement_reference ?? null, b.agreement_sha256 ?? null, b.amendment_id ?? null])).rows[0];
      await auditStaff(c, req, s, { action: 'commercial.ip_schedule.recorded', objectType: 'ip_schedule', objectId: r.id, reason: b.reason,
        details: { contract_id: id, tenant_id: k.tenant_id, ownership: r.ownership, amendment_id: r.amendment_id } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/ip-schedules/${row.id}`);
    return envelope(req, row);
  }

  @Post('ip-schedules/:scheduleId/approve')
  @Staff('commercial_admin')
  @HttpCode(200)
  async approveIpSchedule(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('scheduleId') id: string, @Body() body: unknown) {
    uuidParam('scheduleId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.ipChange(req, s, id, `UPDATE commercial.ip_schedules SET status = 'approved' WHERE id = $1 RETURNING id`, [id], 'commercial.ip_schedule.approved', b.reason));
  }

  @Post('ip-schedules/:scheduleId/withdraw')
  @Staff('commercial_admin')
  @HttpCode(200)
  async withdrawIpSchedule(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('scheduleId') id: string, @Body() body: unknown) {
    uuidParam('scheduleId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.ipChange(req, s, id, `UPDATE commercial.ip_schedules SET status = 'withdrawn', withdraw_reason = $2 WHERE id = $1 RETURNING id`,
      [id, b.reason], 'commercial.ip_schedule.withdrawn', b.reason));
  }

  // ------------------------------------------------------------ subcontracts (§13, §16)
  @Get('contracts/:contractId/subcontracts')
  @Staff('commercial_admin')
  async subcontracts(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Query() q: Record<string, unknown>) {
    return this.listOf(req, s, q, id, `SELECT ${SUB} FROM commercial.subcontracts`);
  }

  @Post('contracts/:contractId/subcontracts')
  @Staff('commercial_admin')
  async createSubcontract(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Body() body: unknown) {
    uuidParam('contractId', id);
    const b = parseBody(SubcontractCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const k = await contractOf(c, id);
      const r = (await c.query(`INSERT INTO commercial.subcontracts (contract_id, tenant_id, subcontractor_name, partner_id, services, scope, customer_data_access, locations,
          security_obligations) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${SUB}`,
        [id, k.tenant_id, b.subcontractor_name, b.partner_id ?? null, b.services, b.scope, b.customer_data_access, b.locations, b.security_obligations])).rows[0];
      await auditStaff(c, req, s, { action: 'commercial.subcontract.recorded', objectType: 'subcontract', objectId: r.id, reason: b.reason,
        details: { contract_id: id, tenant_id: k.tenant_id, major: r.major, services: r.services, customer_data_access: r.customer_data_access } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/subcontracts/${row.id}`);
    return envelope(req, row);
  }

  /** Approves (with the approvals the matrix needs), starts, ends or withdraws a subcontract. */
  @Post('subcontracts/:subcontractId/status')
  @Staff('commercial_admin')
  @HttpCode(200)
  async subcontractStatus(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('subcontractId') id: string, @Body() body: unknown) {
    uuidParam('subcontractId', id);
    const b = parseBody(SubcontractStatus, body);
    const row = await this.db.tx(s, async (c) => {
      await one(c, `UPDATE commercial.subcontracts SET status = $2, status_reason = $3 WHERE id = $1 RETURNING id`, [id, b.status, b.reason]);
      const r = await one(c, `SELECT ${SUB} FROM commercial.subcontracts WHERE id = $1`, [id]);
      await auditStaff(c, req, s, { action: `commercial.subcontract.${b.status}`, objectType: 'subcontract', objectId: id, reason: b.reason,
        details: { contract_id: r.contract_id, tenant_id: r.tenant_id, status: r.status, approved_by: r.approved_by } });
      return r;
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ maintenance and release entitlement (§4.2, C-003)
  @Get('licences/:licenceId/maintenance-periods')
  @Staff('commercial_admin')
  async maintenance(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('licenceId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('licenceId', id);
    const { limit, after } = parsePage(q);
    const rows = await this.db.tx(s, async (c) => {
      await one(c, 'SELECT id FROM commercial.licences WHERE id = $1', [id]);
      return (await c.query(`SELECT ${MAINT} FROM commercial.maintenance_periods WHERE licence_id = $1 AND ($2::uuid IS NULL OR id > $2::uuid) ORDER BY id LIMIT $3`,
        [id, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** A maintenance period of a perpetual licence, under its contract's recorded Maintenance and Support Agreement; periods never overlap. */
  @Post('licences/:licenceId/maintenance-periods')
  @Staff('commercial_admin')
  async createMaintenance(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('licenceId') id: string, @Body() body: unknown) {
    uuidParam('licenceId', id);
    const b = parseBody(MaintenanceCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const l = await one(c, 'SELECT tenant_id, contract_id FROM commercial.licences WHERE id = $1', [id]);
      const r = (await c.query(`INSERT INTO commercial.maintenance_periods (licence_id, tenant_id, fee_percentage, period_start, period_end, covers)
        VALUES ($1, $2, $3, $4, $5, COALESCE($6::text[], '{security_updates,defect_corrections,minor_releases,compatibility_updates,technical_support}')) RETURNING ${MAINT}`,
        [id, l.tenant_id, b.fee_percentage, b.period_start, b.period_end, b.covers ?? null])).rows[0];
      await auditStaff(c, req, s, { action: 'commercial.maintenance_period.recorded', objectType: 'maintenance_period', objectId: r.id, reason: b.reason,
        details: { licence_id: id, tenant_id: l.tenant_id, period_start: r.period_start, period_end: r.period_end },
        event: { type: 'maintenance.period.started', aggregateId: r.id, aggregateType: 'maintenance_period', payload: { maintenance_period_id: r.id, licence_id: id,
          contract_id: l.contract_id, tenant_id: l.tenant_id, period_start: r.period_start, period_end: r.period_end, covers: r.covers } } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/maintenance-periods/${row.id}`);
    return envelope(req, row);
  }

  @Post('maintenance-periods/:periodId/cancel')
  @Staff('commercial_admin')
  @HttpCode(200)
  async cancelMaintenance(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('periodId') id: string, @Body() body: unknown) {
    uuidParam('periodId', id);
    const b = parseBody(Reason, body);
    const row = await this.db.tx(s, async (c) => {
      await one(c, `UPDATE commercial.maintenance_periods SET status = 'cancelled', status_reason = $2 WHERE id = $1 RETURNING id`, [id, b.reason]);
      const r = await one(c, `SELECT ${MAINT} FROM commercial.maintenance_periods WHERE id = $1`, [id]);
      await auditStaff(c, req, s, { action: 'commercial.maintenance_period.cancelled', objectType: 'maintenance_period', objectId: id, reason: b.reason,
        details: { licence_id: r.licence_id, tenant_id: r.tenant_id } });
      return r;
    });
    return envelope(req, row);
  }

  /** Which released product versions the licence is entitled to: every release for a subscription; for a perpetual licence, releases its maintenance covered. */
  @Get('licences/:licenceId/release-entitlements')
  @Staff('commercial_admin')
  async releaseEntitlements(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('licenceId') id: string) {
    uuidParam('licenceId', id);
    const out = await this.db.tx(s, async (c) => {
      const l = await one(c, `SELECT id, licence_model, licensed_version_scope, commercial.maintenance_standing(id) AS maintenance_standing,
        to_char(commercial.updates_entitled_until(id), 'YYYY-MM-DD') AS updates_entitled_until FROM commercial.licences WHERE id = $1`, [id]);
      const versions = (await c.query(`SELECT v.id AS product_version_id, v.version, v.channel, v.released_at, commercial.release_entitlement($1, v.id) AS entitlement
        FROM global.product_versions v WHERE v.released_at IS NOT NULL ORDER BY v.released_at DESC LIMIT 200`, [id])).rows;
      return { licence_id: id, licence_model: l.licence_model, licensed_version_scope: l.licensed_version_scope, maintenance_standing: l.maintenance_standing,
        updates_entitled_until: l.updates_entitled_until, versions };
    });
    return envelope(req, out);
  }

  // ------------------------------------------------------------ renewal alerts (C-011)
  @Get('renewal-alerts')
  @Staff('commercial_admin')
  async renewalAlerts(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['open', 'acknowledged', 'renewed', 'lapsed'].includes(status)) throw Problems.validation([{ field: '/status', message: 'is not an alert status' }]);
    const tenant = q.tenant_id === undefined ? null : uuidParam('tenant_id', String(q.tenant_id));
    const rows = await this.db.tx(s, async (c) => (await c.query(`SELECT ${ALERT}, (SELECT max(x.ran_at) FROM global.commercial_lifecycle_runs x) AS last_check_at
      FROM commercial.renewal_alerts a JOIN commercial.licences l ON l.id = a.licence_id
      WHERE ($1::uuid IS NULL OR a.id > $1::uuid) AND ($2::text IS NULL OR a.status = $2) AND ($3::uuid IS NULL OR a.tenant_id = $3) ORDER BY a.id LIMIT $4`,
      [after, status, tenant, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('renewal-alerts/:alertId/acknowledge')
  @Staff('commercial_admin')
  @HttpCode(200)
  async acknowledgeAlert(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('alertId') id: string, @Body() body: unknown) {
    uuidParam('alertId', id);
    const b = parseBody(Reason, body);
    const row = await this.db.tx(s, async (c) => {
      await one(c, `UPDATE commercial.renewal_alerts SET status = 'acknowledged' WHERE id = $1 RETURNING id`, [id]);
      const r = await one(c, `SELECT ${ALERT}, NULL::timestamptz AS last_check_at FROM commercial.renewal_alerts a JOIN commercial.licences l ON l.id = a.licence_id WHERE a.id = $1`, [id]);
      await auditStaff(c, req, s, { action: 'commercial.renewal_alert.acknowledged', objectType: 'renewal_alert', objectId: id, reason: b.reason,
        details: { licence_id: r.licence_id, tenant_id: r.tenant_id, due_at: r.due_at, notice_days: r.notice_days } });
      return r;
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ helpers
  private async listOf(req: Request, s: StaffPrincipal, q: Record<string, unknown>, contractId: string, select: string) {
    uuidParam('contractId', contractId);
    const { limit, after } = parsePage(q);
    const rows = await this.db.tx(s, async (c) => {
      await contractOf(c, contractId);
      return (await c.query(`${select} WHERE contract_id = $1 AND ($2::uuid IS NULL OR id > $2::uuid) ORDER BY id LIMIT $3`, [contractId, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  private async amendmentChange(req: Request, s: StaffPrincipal, id: string, sql: string, params: unknown[], action: string, why: string) {
    return this.db.tx(s, async (c) => {
      const r = await c.query(sql, params);
      if (r.rowCount === 0) throw Problems.notFound();
      const a = await one(c, `SELECT ${AMENDMENT} FROM commercial.contract_amendments WHERE id = $1`, [id]);
      await auditStaff(c, req, s, { action, objectType: 'contract_amendment', objectId: id, reason: why,
        details: { contract_id: a.contract_id, tenant_id: a.tenant_id, amendment_no: a.amendment_no, status: a.status, approved_by: a.approved_by } });
      return a;
    });
  }

  private async ipChange(req: Request, s: StaffPrincipal, id: string, sql: string, params: unknown[], action: string, why: string) {
    return this.db.tx(s, async (c) => {
      await one(c, sql, params);
      const r = await one(c, `SELECT ${IP} FROM commercial.ip_schedules WHERE id = $1`, [id]);
      await auditStaff(c, req, s, { action, objectType: 'ip_schedule', objectId: id, reason: why,
        details: { contract_id: r.contract_id, tenant_id: r.tenant_id, ownership: r.ownership, status: r.status, approved_by: r.approved_by } });
      return r;
    });
  }
}
