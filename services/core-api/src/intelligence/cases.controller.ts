import { Body, Controller, Get, HttpCode, Inject, Optional, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { checkCapacity } from '../commercial/capacity';
import { envelope } from '../http/envelope';
import { parseDateRange } from '../http/date-range';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { METRICS, type MetricsRegistry } from '../metrics/registry';
import { EXPORT_FORMAT, firstBrokenSeq, manifestHash, type CustodyRow } from './case-export';
import { custodyReportPdf, hashList, verificationText, type CustodyReport } from './custody-report-pdf';
import { contentHeaders, extensionOf, sniffMediaType, viewKind } from './media-type';
import { redact, RedactionSpec, redactionDetail } from './redaction';
import { listWarcRecords, verifyWarcDigests } from './warc';
import { EVIDENCE_SETTINGS, EVIDENCE_STORE, parseRef, readObject, readUpload, recordStoredObject, sha256 as sha256Of, type EvidenceSettings, type EvidenceStore } from './evidence-store';

const CASE_TYPES = ['threat_assessment', 'disinformation', 'crime_intelligence', 'public_safety', 'compliance', 'other'] as const;
const CLASSIFICATIONS = ['internal', 'restricted', 'confidential', 'secret'] as const;
const CUSTODY = ['acquired', 'accessed', 'copied', 'transferred', 'analysed', 'exported', 'sealed', 'returned', 'disposed'] as const;
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const hash = z.string().regex(/^[0-9a-f]{64}$/, 'must be a lowercase SHA-256 hex digest');

const CaseCreate = z.strictObject({
  workspace_id: z.guid(), case_number: text(1, 100), case_type: z.enum(CASE_TYPES), title: text(3, 300),
  classification: z.enum(CLASSIFICATIONS).default('restricted'), authorisation_id: z.guid().optional(),
  /** An active template of the case type (M21): its checklist is copied into the case. */
  template_id: z.guid().optional(),
}).refine((b) => b.case_type !== 'crime_intelligence' || b.authorisation_id !== undefined,
  { path: ['authorisation_id'], message: 'a crime_intelligence case names its legal authorisation' });
const CaseUpdate = z.strictObject({
  title: text(3, 300).optional(), classification: z.enum(CLASSIFICATIONS).optional(),
  status: z.enum(['open', 'suspended', 'closed', 'archived']).optional(), reason: text(5, 2000).optional(), authorisation_id: z.guid().optional(),
}).refine((b) => Object.keys(b).some((k) => k !== 'reason'), 'names a change')
  .refine((b) => !(b.status === 'suspended' || b.status === 'closed') || b.reason !== undefined, { path: ['reason'], message: 'suspending or closing gives a reason' });
const GrantCreate = z.strictObject({
  user_id: z.guid(), access_level: z.enum(['read', 'contribute', 'manage']), reason: text(5, 2000), expires_at: z.iso.datetime({ offset: true }).optional(),
});
const Reason = z.strictObject({ reason: text(5, 2000) });
const FindingCreate = z.strictObject({
  statement: text(5, 10000), confidence: z.enum(['low', 'moderate', 'high']), consequential: z.boolean().default(true),
  status: z.enum(['draft', 'pending_review']).default('pending_review'), ai_task_id: z.guid().optional(),
});
const FindingEdit = z.strictObject({
  statement: text(5, 10000).optional(), confidence: z.enum(['low', 'moderate', 'high']).optional(), consequential: z.boolean().optional(),
}).refine((b) => Object.keys(b).length > 0, 'names a change');
const FindingReview = z.strictObject({ decision: z.enum(['submit', 'release', 'withdraw']), note: text(5, 2000).optional() })
  .refine((b) => b.decision !== 'withdraw' || b.note !== undefined, { path: ['note'], message: 'a withdrawal gives its reason' });
const EvidenceCreate = z.strictObject({
  evidence_number: text(1, 100), description: text(3, 2000), upload_ref: z.string().max(200), sha256: hash,
  acquired_at: z.iso.datetime({ offset: true }), acquired_by: z.guid().optional(), acquisition_method: text(3, 300),
  source_id: z.guid().optional(), observation_id: z.guid().optional(),
});
const CustodyCreate = z.strictObject({
  action: z.enum(CUSTODY), reason: text(1, 2000), to_custodian: z.guid().optional(),
  observed_sha256: hash.optional().describe('A hash the handler computed; the server also re-computes the stored object\'s'),
}).refine((b) => b.action !== 'transferred' || b.to_custodian !== undefined, { path: ['to_custodian'], message: 'a transfer names the receiving custodian' });
const ExportCreate = z.strictObject({ purpose: text(5, 2000) });
const RedactionCreate = z.strictObject({
  evidence_number: text(1, 100), description: text(3, 2000), reason: text(5, 2000), redaction: RedactionSpec,
});
/** The court bundle's printable report is written in one of these languages (custody-report-pdf.ts); the default is the request's own. */
const PackageQuery = z.strictObject({ report_language: z.enum(['en', 'fr']).optional() });

const CASE = `c.id, c.workspace_id, c.case_number, c.case_type, c.title, c.classification, c.authorisation_id, c.lead_investigator, c.status, c.status_reason,
  c.opened_at, c.closed_at, c.closed_by, c.updated_at, security.case_access_level(c.id) AS my_access, c.template_id,
  (SELECT count(*)::int FROM intelligence.case_checklist_items k WHERE k.case_id = c.id AND k.required AND k.status = 'open') AS checklist_open_required`;
const GRANT = 'g.id, g.case_id, g.user_id, g.access_level, g.reason, g.granted_by, g.granted_at, g.expires_at, g.revoked_at, g.revoked_by, g.revoke_reason';
const FINDING = `f.id, f.case_id, f.statement, f.confidence, f.consequential, f.ai_assisted, f.ai_task_id, f.status, f.created_by, f.created_at, f.submitted_at,
  f.reviewed_by, f.reviewed_at, f.withdrawn_by, f.withdrawn_at, f.withdraw_reason, f.updated_at`;
const EVIDENCE = `e.id, e.case_id, e.evidence_number, e.description, e.source_id, e.observation_id, e.storage_ref, e.storage_version_id, e.sha256, e.size_bytes,
  e.acquired_at, e.acquired_by, e.acquisition_method, e.registered_by, e.created_at, e.media_type, e.derived_from, e.derivation, e.derivation_detail, e.capture_id`;
const CUSTODY_COLS = `x.seq, x.evidence_id, x.action, x.actor_id, x.from_custodian, x.to_custodian, x.observed_sha256, x.reason,
  to_char(x.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS occurred_at, x.prev_hash, x.row_hash`;
const EXPORT = 'x.id, x.case_id, x.purpose, x.manifest_sha256, x.item_count, x.exported_by, x.created_at';

/** Everyone who may hold a case grant. Which case material they see is the database's need-to-know rule. */
const CASE_ROLES = ['case_investigator', 'evidence_custodian', 'analyst', 'incident_coordinator'];
const CUSTODIANS = ['evidence_custodian'];

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}
/** 404 when the row does not exist or the caller has no access, so a case's existence is not disclosed. */
async function one(c: PoolClient, sql: string, ...args: unknown[]) {
  const r = (await c.query(sql, args)).rows[0];
  if (!r) throw Problems.notFound();
  return r;
}
const integrityFailure = (incidentId: string | null) => new ApiProblem(422, 'evidence.integrity_failure',
  'The evidence does not match its registered hash', incidentId ? `incident ${incidentId} was declared` : 'an incident must be declared');

/**
 * Cases, need-to-know grants, findings, evidence, chain of custody and court
 * exports (specification 19 §4, §6; ADR-0033; I-007 to I-012, I-016). Every
 * rule is the database's (migrations 0006, 0008, 0021): who opens, grants,
 * writes, releases, registers, records and exports; this layer validates,
 * stores evidence objects write-once, re-computes their hashes, audits and
 * emits events.
 */
@Controller('api/v1/intelligence')
export class CasesController {
  constructor(private readonly db: DbService, @Inject(EVIDENCE_STORE) private readonly store: EvidenceStore,
              @Inject(EVIDENCE_SETTINGS) private readonly settings: EvidenceSettings,
              @Optional() @Inject(METRICS) private readonly metrics: MetricsRegistry | null = null) {}

  // ---------------------------------------------------------------- cases
  @Post('cases')
  @Roles('case_investigator')
  async open(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(CaseCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO intelligence.cases (tenant_id, workspace_id, case_number, case_type, title, classification, authorisation_id, lead_investigator,
          template_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [p.tenantId, b.workspace_id, b.case_number, b.case_type, b.title, b.classification, b.authorisation_id ?? null, p.userId, b.template_id ?? null])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.case.opened', objectType: 'case', objectId: id, workspaceId: b.workspace_id,
        details: { case_number: b.case_number, case_type: b.case_type, classification: b.classification, authorisation_id: b.authorisation_id ?? null,
          template_id: b.template_id ?? null },
        event: { type: 'intelligence.case.opened', aggregateId: id, payload: { case_id: id, case_type: b.case_type, classification: b.classification,
          authorisation_id: b.authorisation_id ?? null } } });
      return one(c, `SELECT ${CASE} FROM intelligence.cases c WHERE c.id = $1`, id);
    }));
  }

  @Get('cases')
  @Roles(...CASE_ROLES)
  async cases(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['open', 'suspended', 'closed', 'archived'].includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a status' }]);
    const { from, to } = parseDateRange(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${CASE} FROM intelligence.cases c WHERE ($1::uuid IS NULL OR c.id > $1::uuid) AND ($2::text IS NULL OR c.status = $2)
         AND ($4::timestamptz IS NULL OR c.opened_at >= $4) AND ($5::timestamptz IS NULL OR c.opened_at < $5) ORDER BY c.id LIMIT $3`,
      [after, status, limit + 1, from, to])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('cases/:caseId')
  @Roles(...CASE_ROLES)
  async getCase(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') id: string) {
    uuidParam('caseId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${CASE} FROM intelligence.cases c WHERE c.id = $1`, id)));
  }

  /** Rename, reclassify, suspend, reopen (under an active authorisation), close or archive. The lead or a `manage` holder only. */
  @Patch('cases/:caseId')
  @Roles(...CASE_ROLES)
  async updateCase(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') id: string, @Body() body: unknown) {
    uuidParam('caseId', id);
    const b = parseBody(CaseUpdate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await one(c, `SELECT ${CASE} FROM intelligence.cases c WHERE c.id = $1`, id);
      await c.query(`UPDATE intelligence.cases SET title = COALESCE($2, title), classification = COALESCE($3, classification), status = COALESCE($4, status),
          status_reason = COALESCE($5, status_reason), authorisation_id = COALESCE($6, authorisation_id) WHERE id = $1`,
        [id, b.title ?? null, b.classification ?? null, b.status ?? null, b.status !== undefined ? b.reason ?? null : null, b.authorisation_id ?? null]);
      const after = await one(c, `SELECT ${CASE} FROM intelligence.cases c WHERE c.id = $1`, id);
      const changed = after.status !== cur.status;
      await auditCustomer(c, req, p, { action: changed ? `intelligence.case.${after.status === 'open' ? 'reopened' : after.status}` : 'intelligence.case.updated',
        objectType: 'case', objectId: id, workspaceId: cur.workspace_id,
        details: { from: cur.status, to: after.status, reason: b.reason ?? null, title: b.title ?? null, classification: b.classification ?? null,
          authorisation_id: b.authorisation_id ?? null },
        event: changed ? { type: 'intelligence.case.status_changed', aggregateId: id, payload: { case_id: id, from: cur.status, to: after.status,
          reason: b.reason ?? null } } : undefined });
      return after;
    }));
  }

  // ---------------------------------------------------------------- access grants
  @Post('cases/:caseId/access-grants')
  @Roles(...CASE_ROLES)
  async grant(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string, @Body() body: unknown) {
    uuidParam('caseId', caseId);
    const b = parseBody(GrantCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cs = await one(c, 'SELECT id, workspace_id FROM intelligence.cases WHERE id = $1', caseId);
      const id = (await c.query(`INSERT INTO intelligence.case_access_grants (tenant_id, workspace_id, case_id, user_id, access_level, reason, expires_at, granted_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [p.tenantId, cs.workspace_id, caseId, b.user_id, b.access_level, b.reason, b.expires_at ?? null, p.userId])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.case.access_granted', objectType: 'case_access_grant', objectId: id, workspaceId: cs.workspace_id,
        details: { case_id: caseId, user_id: b.user_id, access_level: b.access_level, reason: b.reason, expires_at: b.expires_at ?? null } });
      return one(c, `SELECT ${GRANT} FROM intelligence.case_access_grants g WHERE g.id = $1`, id);
    }));
  }

  @Get('cases/:caseId/access-grants')
  @Roles(...CASE_ROLES)
  async grants(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string, @Query() q: Record<string, unknown>) {
    uuidParam('caseId', caseId);
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.cases WHERE id = $1', caseId);
      return (await c.query(`SELECT ${GRANT} FROM intelligence.case_access_grants g WHERE g.case_id = $1 AND ($2::uuid IS NULL OR g.id > $2::uuid)
        ORDER BY g.id LIMIT $3`, [caseId, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('cases/:caseId/access-grants/:grantId/revoke')
  @HttpCode(200)
  @Roles(...CASE_ROLES)
  async revokeGrant(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string, @Param('grantId') id: string, @Body() body: unknown) {
    uuidParam('caseId', caseId); uuidParam('grantId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const g = await one(c, `SELECT ${GRANT}, g.workspace_id FROM intelligence.case_access_grants g WHERE g.id = $1 AND g.case_id = $2`, id, caseId);
      if (g.revoked_at) throw new ApiProblem(409, 'intelligence.grant_revoked', 'The grant is already revoked');
      await c.query('UPDATE intelligence.case_access_grants SET revoked_at = now(), revoke_reason = $2 WHERE id = $1', [id, b.reason]);
      await auditCustomer(c, req, p, { action: 'intelligence.case.access_revoked', objectType: 'case_access_grant', objectId: id, workspaceId: g.workspace_id,
        details: { case_id: caseId, user_id: g.user_id, reason: b.reason } });
      return one(c, `SELECT ${GRANT} FROM intelligence.case_access_grants g WHERE g.id = $1`, id);
    }));
  }

  // ---------------------------------------------------------------- findings
  @Post('cases/:caseId/findings')
  @Roles('case_investigator')
  async createFinding(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string, @Body() body: unknown) {
    uuidParam('caseId', caseId);
    const b = parseBody(FindingCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cs = await one(c, 'SELECT id, workspace_id FROM intelligence.cases WHERE id = $1', caseId);
      if (b.ai_task_id) {
        // The draft came from an AI task of this workspace whose result a person approved.
        const t = (await c.query(`SELECT status FROM ai.tasks WHERE id = $1 AND workspace_id = $2`, [b.ai_task_id, cs.workspace_id])).rows[0];
        if (!t || !['approved', 'completed'].includes(t.status)) {
          throw new ApiProblem(422, 'intelligence.ai_task_not_reviewed', 'The AI task\'s result has not been approved by a person');
        }
      }
      const id = (await c.query(`INSERT INTO intelligence.findings (tenant_id, workspace_id, case_id, statement, confidence, consequential, status, ai_task_id, ai_assisted, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [p.tenantId, cs.workspace_id, caseId, b.statement, b.confidence, b.consequential, b.status, b.ai_task_id ?? null, b.ai_task_id !== undefined, p.userId])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.finding.recorded', objectType: 'finding', objectId: id, workspaceId: cs.workspace_id,
        details: { case_id: caseId, confidence: b.confidence, consequential: b.consequential, status: b.status, ai_task_id: b.ai_task_id ?? null } });
      return one(c, `SELECT ${FINDING} FROM intelligence.findings f WHERE f.id = $1`, id);
    }));
  }

  @Get('cases/:caseId/findings')
  @Roles(...CASE_ROLES)
  async findings(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string, @Query() q: Record<string, unknown>) {
    uuidParam('caseId', caseId);
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.cases WHERE id = $1', caseId);
      return (await c.query(`SELECT ${FINDING} FROM intelligence.findings f WHERE f.case_id = $1 AND ($2::uuid IS NULL OR f.id > $2::uuid) ORDER BY f.id LIMIT $3`,
        [caseId, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** The author edits a draft; nothing else is ever edited. */
  @Patch('findings/:findingId')
  @Roles('case_investigator')
  async editFinding(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('findingId') id: string, @Body() body: unknown) {
    uuidParam('findingId', id);
    const b = parseBody(FindingEdit, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await one(c, `SELECT ${FINDING}, f.workspace_id FROM intelligence.findings f WHERE f.id = $1`, id);
      await c.query(`UPDATE intelligence.findings SET statement = COALESCE($2, statement), confidence = COALESCE($3, confidence),
        consequential = COALESCE($4, consequential) WHERE id = $1`, [id, b.statement ?? null, b.confidence ?? null, b.consequential ?? null]);
      await auditCustomer(c, req, p, { action: 'intelligence.finding.edited', objectType: 'finding', objectId: id, workspaceId: cur.workspace_id,
        details: { case_id: cur.case_id, fields: Object.keys(b) } });
      return one(c, `SELECT ${FINDING} FROM intelligence.findings f WHERE f.id = $1`, id);
    }));
  }

  /** Submit a draft (its author), release (a second person with case access; I-008, I-012) or withdraw with a reason. */
  @Post('findings/:findingId/review')
  @HttpCode(200)
  @Roles('case_investigator')
  async reviewFinding(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('findingId') id: string, @Body() body: unknown) {
    uuidParam('findingId', id);
    const b = parseBody(FindingReview, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await one(c, `SELECT ${FINDING}, f.workspace_id FROM intelligence.findings f WHERE f.id = $1`, id);
      const to = { submit: 'pending_review', release: 'released', withdraw: 'withdrawn' }[b.decision];
      await c.query(`UPDATE intelligence.findings SET status = $2, withdraw_reason = CASE WHEN $2 = 'withdrawn' THEN $3 ELSE withdraw_reason END WHERE id = $1`,
        [id, to, b.note ?? null]);
      const after = await one(c, `SELECT ${FINDING} FROM intelligence.findings f WHERE f.id = $1`, id);
      await auditCustomer(c, req, p, { action: `intelligence.finding.${{ submit: 'submitted', release: 'released', withdraw: 'withdrawn' }[b.decision]}`,
        objectType: 'finding', objectId: id, workspaceId: cur.workspace_id, details: { case_id: cur.case_id, from: cur.status, note: b.note ?? null },
        event: b.decision === 'release' ? { type: 'intelligence.finding.released', aggregateId: id, payload: { finding_id: id, case_id: cur.case_id,
          consequential: after.consequential, reviewed_by: after.reviewed_by } }
          : b.decision === 'withdraw' ? { type: 'intelligence.finding.withdrawn', aggregateId: id, payload: { finding_id: id, case_id: cur.case_id, from: cur.status } }
          : undefined });
      return after;
    }));
  }

  // ---------------------------------------------------------------- evidence
  /**
   * Stores an evidence object write-once and returns its reference and hash,
   * for the registration that follows. The body is the object's bytes
   * (`application/octet-stream`). Only a custodian with contribute access to
   * the case uploads. On object-locked storage the object is kept in
   * compliance mode for the evidence retention period, and under an object
   * legal hold when a legal hold in force covers the case; the response gives
   * the object version and retention the store reported.
   */
  @Post('cases/:caseId/evidence-uploads')
  @Roles(...CUSTODIANS)
  async upload(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string) {
    uuidParam('caseId', caseId);
    const held = await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.cases WHERE id = $1', caseId);
      const ok = (await c.query(`SELECT security.case_access_at_least($1, 'contribute') AND identity.actor_has_permission($2, c.workspace_id, 'evidence.register') AS ok
        FROM intelligence.cases c WHERE c.id = $1`, [caseId, p.tenantId])).rows[0].ok;
      if (!ok) throw new ApiProblem(403, 'intelligence.not_permitted', 'Only an evidence custodian who contributes to the case uploads evidence');
      return (await c.query('SELECT compliance.case_under_hold($1) AS held', [caseId])).rows[0].held as boolean;
    });
    const bytes = await readUpload(req, this.settings.maxBytes);
    // The licence's storage limit, before the write-once object exists (migration 0036).
    await this.db.withContext(ctxOf(p), (c) => checkCapacity(c, req.res ?? null, p.tenantId, 'storage_gb', bytes.length / 1e9));
    const o = await this.store.put(p.tenantId, bytes, { purpose: 'evidence', legalHold: held });
    await this.db.withContext(ctxOf(p), (c) => recordStoredObject(c, p.tenantId, this.store.backend, 'evidence', o));
    return envelope(req, { upload_ref: o.ref, sha256: o.sha256, size_bytes: o.size, version_id: o.versionId, retain_until: o.retainUntil, legal_hold: o.legalHold });
  }

  /**
   * Registers an uploaded object as evidence. The server re-reads the object
   * and refuses a hash that differs from the submitter's; registration is the
   * item's first custody event. The evidence number is the natural key: a
   * retry with the same number, case and hash returns the item.
   */
  @Post('cases/:caseId/evidence')
  @Roles(...CUSTODIANS)
  async register(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string, @Body() body: unknown) {
    uuidParam('caseId', caseId);
    const b = parseBody(EvidenceCreate, body);
    const stored = parseRef(p.tenantId, b.upload_ref);
    if (!stored) throw Problems.validation([{ field: '/upload_ref', message: 'is not an evidence upload of this customer' }]);
    const state = await this.store.head(p.tenantId, b.upload_ref);
    const read = state ? await readObject(this.store, p.tenantId, b.upload_ref, state.versionId) : { bytes: null, sha256: null };
    if (!read.bytes && !read.sha256) throw new ApiProblem(422, 'evidence.upload_missing', 'No uploaded object has this reference');
    const actual = read.sha256!;
    const bytes = read.bytes ?? Buffer.alloc(0);
    if (!read.bytes || actual !== b.sha256 || actual !== stored) throw new ApiProblem(422, 'evidence.hash_mismatch', 'The object does not match the hash you gave',
      `the stored object's SHA-256 is ${actual}`);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cs = await one(c, 'SELECT id, workspace_id FROM intelligence.cases WHERE id = $1', caseId);
      const existing = (await c.query(`SELECT ${EVIDENCE} FROM intelligence.evidence_items e WHERE e.evidence_number = $1`, [b.evidence_number])).rows[0];
      if (existing) {
        if (existing.case_id === caseId && existing.sha256 === actual) return existing;
        throw new ApiProblem(409, 'evidence.number_taken', 'Another item has this evidence number');
      }
      const id = (await c.query(`INSERT INTO intelligence.evidence_items (tenant_id, workspace_id, case_id, evidence_number, description, source_id, observation_id,
          storage_ref, storage_version_id, sha256, size_bytes, acquired_at, acquired_by, acquisition_method, media_type)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
        [p.tenantId, cs.workspace_id, caseId, b.evidence_number, b.description, b.source_id ?? null, b.observation_id ?? null, b.upload_ref, state!.versionId, actual,
         bytes.length, b.acquired_at, b.acquired_by ?? p.userId, b.acquisition_method, sniffMediaType(bytes)])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.evidence.registered', objectType: 'evidence_item', objectId: id, workspaceId: cs.workspace_id,
        details: { case_id: caseId, evidence_number: b.evidence_number, sha256: actual, size_bytes: bytes.length, acquisition_method: b.acquisition_method,
          object_version_id: state!.versionId },
        event: { type: 'intelligence.evidence.registered', aggregateId: id, payload: { evidence_id: id, case_id: caseId, sha256: actual } } });
      return one(c, `SELECT ${EVIDENCE} FROM intelligence.evidence_items e WHERE e.id = $1`, id);
    }));
  }

  @Get('cases/:caseId/evidence')
  @Roles(...CASE_ROLES)
  async evidence(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string, @Query() q: Record<string, unknown>) {
    uuidParam('caseId', caseId);
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.cases WHERE id = $1', caseId);
      return (await c.query(`SELECT ${EVIDENCE} FROM intelligence.evidence_items e WHERE e.case_id = $1 AND ($2::uuid IS NULL OR e.id > $2::uuid) ORDER BY e.id LIMIT $3`,
        [caseId, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('evidence/:evidenceId')
  @Roles(...CASE_ROLES)
  async getEvidence(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('evidenceId') id: string) {
    uuidParam('evidenceId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${EVIDENCE} FROM intelligence.evidence_items e WHERE e.id = $1`, id)));
  }

  /**
   * Records a handling of evidence. The server re-computes the stored
   * object's hash; if it, or the hash the handler gives, differs from the
   * registered hash, the event is refused and an integrity incident is
   * declared in a transaction of its own (I-010).
   */
  @Post('evidence/:evidenceId/custody-events')
  @Roles(...CASE_ROLES)
  async custody(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('evidenceId') id: string, @Body() body: unknown) {
    uuidParam('evidenceId', id);
    const b = parseBody(CustodyCreate, body);
    const item = await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${EVIDENCE}, e.workspace_id FROM intelligence.evidence_items e WHERE e.id = $1`, id));
    const computed = (await readObject(this.store, p.tenantId, item.storage_ref, item.storage_version_id)).sha256;
    const observed: string = computed !== item.sha256 ? (computed ?? '0'.repeat(64)) : (b.observed_sha256 ?? item.sha256);
    if (observed !== item.sha256) throw integrityFailure(await this.declareIntegrityFailure(req, p, item, observed));
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const from = (await c.query(`SELECT COALESCE((SELECT to_custodian FROM intelligence.custody_events WHERE evidence_id = $1 AND action = 'transferred'
        ORDER BY seq DESC LIMIT 1), (SELECT registered_by FROM intelligence.evidence_items WHERE id = $1)) AS who`, [id])).rows[0].who;
      const seq = (await c.query(`INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, from_custodian, to_custodian,
          observed_sha256, reason, seq, prev_hash, row_hash) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, '', '') RETURNING seq`,
        [p.tenantId, item.workspace_id, id, b.action, p.userId, b.action === 'transferred' ? from : null, b.to_custodian ?? null, observed, b.reason])).rows[0].seq;
      await auditCustomer(c, req, p, { action: `intelligence.custody.${b.action}`, objectType: 'evidence_item', objectId: id, workspaceId: item.workspace_id,
        details: { case_id: item.case_id, seq, to_custodian: b.to_custodian ?? null, reason: b.reason } });
      return one(c, `SELECT ${CUSTODY_COLS} FROM intelligence.custody_events x WHERE x.evidence_id = $1 AND x.seq = $2`, id, seq);
    }));
  }

  @Get('evidence/:evidenceId/custody-events')
  @Roles(...CASE_ROLES, 'auditor')
  async custodyLog(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('evidenceId') id: string) {
    uuidParam('evidenceId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.evidence_items WHERE id = $1', id);
      return (await c.query(`SELECT ${CUSTODY_COLS} FROM intelligence.custody_events x WHERE x.evidence_id = $1 ORDER BY x.seq`, [id])).rows;
    }));
  }

  /** Re-computes the custody chain and the stored object's hash. */
  @Post('evidence/:evidenceId/verification')
  @HttpCode(200)
  @Roles(...CASE_ROLES, 'auditor')
  async verify(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('evidenceId') id: string) {
    uuidParam('evidenceId', id);
    const r = await this.db.withContext(ctxOf(p), async (c) => {
      const item = await one(c, `SELECT ${EVIDENCE}, e.workspace_id FROM intelligence.evidence_items e WHERE e.id = $1`, id);
      const v = (await c.query(`SELECT intelligence.verify_custody_chain($1) AS broken, (SELECT count(*)::int FROM intelligence.custody_events WHERE evidence_id = $1) AS events`,
        [id])).rows[0];
      return { item, broken: v.broken as number | null, events: v.events as number };
    });
    const read = await readObject(this.store, p.tenantId, r.item.storage_ref, r.item.storage_version_id).catch((e: unknown) => {
      // The store could not be read: the item's integrity cannot be confirmed (THY-MON-53).
      this.metrics?.counter('thyron_evidence_verifications_total', 'Evidence verifications on demand, by outcome (THY-MON-53)', { outcome: 'unreadable' }).inc();
      throw e;
    });
    const objectIntact = read.sha256 === r.item.sha256;
    this.metrics?.counter('thyron_evidence_verifications_total', 'Evidence verifications on demand, by outcome (THY-MON-53)',
      { outcome: r.broken === null && objectIntact ? 'intact' : objectIntact ? 'chain_broken' : 'object_mismatch' }).inc();
    await this.db.withContext(ctxOf(p), (c) => auditCustomer(c, req, p, { action: 'intelligence.custody.verified', objectType: 'evidence_item', objectId: id,
      workspaceId: r.item.workspace_id, details: { intact: r.broken === null && objectIntact, first_broken_seq: r.broken, object_intact: objectIntact } }));
    return envelope(req, { intact: r.broken === null && objectIntact, first_broken_seq: r.broken, events: r.events, object_intact: objectIntact,
      verified_at: new Date().toISOString() });
  }

  // ---------------------------------------------------------------- evidence viewer (M21)
  /**
   * What the viewer needs to show an item: how it is shown (from the media
   * type the server sniffed, never the uploader's word), its hash, and for a
   * web capture the WARC's records (headers only: a captured page is never
   * rendered). Reading a capture's records is recorded in custody.
   */
  @Get('evidence/:evidenceId/view')
  @Roles(...CASE_ROLES, 'auditor')
  async view(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('evidenceId') id: string) {
    uuidParam('evidenceId', id);
    const item = await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${EVIDENCE}, e.workspace_id FROM intelligence.evidence_items e WHERE e.id = $1`, id));
    const kind = viewKind(item.media_type);
    let records: ReturnType<typeof listWarcRecords> | null = null;
    let badRecords: string[] = [];
    if (kind === 'web_capture') {
      const bytes = await this.intactBytes(req, p, item);
      records = listWarcRecords(bytes);
      badRecords = verifyWarcDigests(bytes);
      await this.recordAccess(p, item, 'Web capture records listed in the evidence viewer');
    }
    const derived = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT e.id, e.evidence_number, e.derivation, e.created_at FROM intelligence.evidence_items e WHERE e.derived_from = $1 ORDER BY e.created_at, e.id`, [id])).rows);
    return envelope(req, { evidence_id: id, view_kind: kind, media_type: item.media_type, sha256: item.sha256, size_bytes: Number(item.size_bytes),
      file_name: `${item.evidence_number}.${extensionOf(item.media_type)}`, derived_from: item.derived_from, derivation: item.derivation,
      derivation_detail: item.derivation_detail, derived_copies: derived, warc_records: records, warc_digest_failures: badRecords });
  }

  /**
   * The item's bytes, for the viewer or as a download. The hash is checked
   * first (a mismatch declares an integrity incident and nothing is served),
   * and the access is recorded in custody. Served with a restrictive type:
   * images, audio, video, PDF and plain text inline; anything else, HTML and
   * SVG included, only as an `application/octet-stream` attachment; always
   * with nosniff and a sandboxing Content-Security-Policy.
   */
  @Get('evidence/:evidenceId/content')
  @Roles(...CASE_ROLES, 'auditor')
  async content(@Req() req: Request, @Res() res: Response, @CurrentPrincipal() p: Principal, @Param('evidenceId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('evidenceId', id);
    const download = q.download === 'true' || q.download === '1';
    const item = await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${EVIDENCE}, e.workspace_id FROM intelligence.evidence_items e WHERE e.id = $1`, id));
    const bytes = await this.intactBytes(req, p, item);
    await this.recordAccess(p, item, download ? 'Downloaded from the evidence viewer' : 'Viewed in the evidence viewer');
    for (const [k, v] of Object.entries(contentHeaders(item.media_type, `${item.evidence_number}.${extensionOf(item.media_type)}`, download))) res.setHeader(k, v);
    res.setHeader('X-Evidence-SHA256', item.sha256);
    res.status(200).end(bytes);
  }

  /**
   * A redacted copy for disclosure (review item 139): a new evidence item
   * derived from the original, with its own hash and custody. The original
   * is never altered; its custody records the redaction (migration 0046).
   */
  @Post('evidence/:evidenceId/redactions')
  @Roles(...CUSTODIANS)
  async redactEvidence(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('evidenceId') id: string, @Body() body: unknown) {
    uuidParam('evidenceId', id);
    const b = parseBody(RedactionCreate, body);
    const item = await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${EVIDENCE}, e.workspace_id FROM intelligence.evidence_items e WHERE e.id = $1`, id));
    const original = await this.intactBytes(req, p, item);
    const { bytes, mediaType } = redact(Buffer.from(original), parseBody(RedactionSpec, b.redaction));
    if (sha256Of(bytes) === item.sha256) throw new ApiProblem(422, 'evidence.redaction_invalid', 'The redaction changes nothing');
    const held = await this.db.withContext(ctxOf(p), async (c) => (await c.query('SELECT compliance.case_under_hold($1) AS held', [item.case_id])).rows[0].held as boolean);
    await this.db.withContext(ctxOf(p), (c) => checkCapacity(c, req.res ?? null, p.tenantId, 'storage_gb', bytes.length / 1e9));
    const o = await this.store.put(p.tenantId, bytes, { purpose: 'evidence', legalHold: held });
    const detail = { ...redactionDetail(b.redaction, item.sha256), reason: b.reason };
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await recordStoredObject(c, p.tenantId, this.store.backend, 'evidence', o);
      if ((await c.query('SELECT 1 FROM intelligence.evidence_items WHERE evidence_number = $1', [b.evidence_number])).rowCount) {
        throw new ApiProblem(409, 'evidence.number_taken', 'Another item has this evidence number');
      }
      const newId = (await c.query(`INSERT INTO intelligence.evidence_items (tenant_id, workspace_id, case_id, evidence_number, description, storage_ref, storage_version_id,
          sha256, size_bytes, acquired_at, acquired_by, acquisition_method, media_type, derived_from, derivation, derivation_detail)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), $10, $11, $12, $13, 'redaction', $14) RETURNING id`,
        [p.tenantId, item.workspace_id, item.case_id, b.evidence_number, b.description, o.ref, o.versionId, o.sha256, o.size, p.userId,
         `Redacted copy of ${item.evidence_number}: ${b.reason}`.slice(0, 300), mediaType, id, JSON.stringify(detail)])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.evidence.redacted', objectType: 'evidence_item', objectId: newId, workspaceId: item.workspace_id,
        details: { case_id: item.case_id, original_id: id, original_sha256: item.sha256, sha256: o.sha256, kind: b.redaction.kind,
          regions: b.redaction.kind === 'text' ? b.redaction.spans.length : b.redaction.regions.length },
        event: { type: 'intelligence.evidence.registered', aggregateId: newId, payload: { evidence_id: newId, case_id: item.case_id, sha256: o.sha256, derived_from: id } } });
      return one(c, `SELECT ${EVIDENCE} FROM intelligence.evidence_items e WHERE e.id = $1`, newId);
    }));
  }

  /** The item's bytes once their hash matches the registered one; otherwise an integrity incident is declared and nothing is returned. */
  private async intactBytes(req: Request, p: Principal, item: { id: string; case_id: string; workspace_id: string; sha256: string; storage_ref: string;
                            storage_version_id: string | null }): Promise<Buffer> {
    const read = await readObject(this.store, p.tenantId, item.storage_ref, item.storage_version_id);
    const got = read.sha256 ?? '0'.repeat(64);
    if (got !== item.sha256 || !read.bytes) throw integrityFailure(await this.declareIntegrityFailure(req, p, item, got));
    return read.bytes;
  }

  private recordAccess(p: Principal, item: { id: string; workspace_id: string; sha256: string }, reason: string) {
    return this.db.withContext(ctxOf(p), (c) => c.query(`INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256,
        reason, seq, prev_hash, row_hash) VALUES ($1, $2, $3, 'accessed', $4, $5, $6, 0, '', '')`, [p.tenantId, item.workspace_id, item.id, p.userId, item.sha256, reason]));
  }

  // ---------------------------------------------------------------- court exports
  /**
   * Builds a disclosure package (I-016): every evidence item of the case is
   * re-read and its hash re-computed, an `exported` custody event is
   * appended for each, every chain must verify, and the manifest (case,
   * authorisation, released findings, items with hashes and full custody
   * logs) is hashed and recorded, all in one transaction.
   */
  @Post('cases/:caseId/exports')
  @Roles(...CUSTODIANS)
  async export(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string, @Body() body: unknown) {
    uuidParam('caseId', caseId);
    const b = parseBody(ExportCreate, body);
    // Hashes first, outside the transaction: a mismatch declares an incident and nothing is exported.
    const items = await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.cases WHERE id = $1', caseId);
      return (await c.query(`SELECT ${EVIDENCE}, e.workspace_id FROM intelligence.evidence_items e WHERE e.case_id = $1 ORDER BY e.evidence_number, e.id`, [caseId])).rows;
    });
    let total = 0;
    for (const it of items) {
      total += Number(it.size_bytes);
      if (total > this.settings.exportMaxBytes) throw new ApiProblem(413, 'evidence.export_too_large', 'The case\'s evidence is too large for one package');
      const got = (await readObject(this.store, p.tenantId, it.storage_ref, it.storage_version_id)).sha256 ?? '0'.repeat(64);
      if (got !== it.sha256) throw integrityFailure(await this.declareIntegrityFailure(req, p, it, got));
    }
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cs = await one(c, `SELECT c.id, c.workspace_id, c.case_number, c.case_type, c.title, c.classification, c.status, c.opened_at::text AS opened_at,
        c.lead_investigator, c.authorisation_id FROM intelligence.cases c WHERE c.id = $1 FOR UPDATE`, caseId);
      const exportId = randomUUID();
      const out: Record<string, unknown>[] = [];
      for (const it of items) {
        await c.query(`INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
          VALUES ($1, $2, $3, 'exported', $4, $5, $6, 0, '', '')`, [p.tenantId, it.workspace_id, it.id, p.userId, it.sha256, `Export ${exportId}: ${b.purpose}`]);
        const custody = (await c.query(`SELECT ${CUSTODY_COLS} FROM intelligence.custody_events x WHERE x.evidence_id = $1 ORDER BY x.seq`, [it.id])).rows as CustodyRow[];
        const rows = custody.map(({ seq, action, actor_id, from_custodian, to_custodian, observed_sha256, reason, occurred_at, prev_hash, row_hash }) =>
          ({ seq, action, actor_id, from_custodian, to_custodian, observed_sha256, reason, occurred_at, prev_hash, row_hash }));
        if (firstBrokenSeq(p.tenantId, it.id, rows) !== null) throw new ApiProblem(409, 'intelligence.custody_broken', `The custody chain of ${it.evidence_number} does not verify`);
        out.push({ evidence_id: it.id, evidence_number: it.evidence_number, description: it.description, sha256: it.sha256, size_bytes: Number(it.size_bytes),
          acquired_at: new Date(it.acquired_at).toISOString(), acquired_by: it.acquired_by, acquisition_method: it.acquisition_method, file: `items/${it.id}`,
          ...(it.media_type ? { media_type: it.media_type } : {}), ...(it.derived_from ? { derived_from: it.derived_from, derivation: it.derivation } : {}),
          custody: rows, chain: { intact: true, events: rows.length, head: rows[rows.length - 1].row_hash } });
      }
      const auth = cs.authorisation_id ? (await c.query(`SELECT id, reference, legal_basis, issuing_authority, valid_from::text AS valid_from, valid_until::text AS valid_until,
        status FROM intelligence.legal_authorisations WHERE id = $1`, [cs.authorisation_id])).rows[0] ?? null : null;
      const released = (await c.query(`SELECT id, statement, confidence, ai_assisted, created_by, reviewed_by, reviewed_at::text AS reviewed_at
        FROM intelligence.findings WHERE case_id = $1 AND status = 'released' ORDER BY reviewed_at, id`, [caseId])).rows;
      const { authorisation_id: _a, ...caseFields } = cs;
      const manifest = { format: EXPORT_FORMAT, export_id: exportId, tenant_id: p.tenantId, exported_by: p.userId, exported_at: new Date().toISOString(), purpose: b.purpose,
        case: caseFields, authorisation: auth, released_findings: released, items: out,
        hashing: 'Files: SHA-256 of the bytes. Custody rows: SHA-256 of tenant_id|evidence_id|seq|action|actor_id|from_custodian|to_custodian|observed_sha256|reason|occurred_at|prev_hash, absent values left out. Manifest: SHA-256 of its canonical JSON (keys sorted, no whitespace, UTF-8).' };
      const mh = manifestHash(manifest);
      await c.query(`INSERT INTO intelligence.case_exports (id, tenant_id, workspace_id, case_id, purpose, manifest_sha256, item_count, bundle, exported_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [exportId, p.tenantId, cs.workspace_id, caseId, b.purpose, mh, items.length, JSON.stringify(manifest), p.userId]);
      await auditCustomer(c, req, p, { action: 'intelligence.case.exported', objectType: 'case_export', objectId: exportId, workspaceId: cs.workspace_id,
        details: { case_id: caseId, purpose: b.purpose, item_count: items.length, manifest_sha256: mh },
        event: { type: 'intelligence.case.exported', aggregateId: exportId, payload: { export_id: exportId, case_id: caseId, item_count: items.length, manifest_sha256: mh } } });
      return { ...(await one(c, `SELECT ${EXPORT} FROM intelligence.case_exports x WHERE x.id = $1`, exportId)), manifest };
    }));
  }

  @Get('cases/:caseId/exports')
  @Roles(...CASE_ROLES, 'auditor')
  async exports(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string) {
    uuidParam('caseId', caseId);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.cases WHERE id = $1', caseId);
      return (await c.query(`SELECT ${EXPORT} FROM intelligence.case_exports x WHERE x.case_id = $1 ORDER BY x.created_at, x.id`, [caseId])).rows;
    }));
  }

  /** The package: the recorded manifest, its hash and the files (base64), each re-checked against its hash. */
  @Get('case-exports/:exportId/package')
  @Roles(...CUSTODIANS)
  async package(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('exportId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('exportId', id);
    const pq = parseBody(PackageQuery, q ?? {});
    const x = await this.db.withContext(ctxOf(p), (c) => one(c, 'SELECT x.id, x.case_id, x.workspace_id, x.manifest_sha256, x.bundle FROM intelligence.case_exports x WHERE x.id = $1', id));
    const files: Record<string, string> = {};
    for (const it of x.bundle.items as { evidence_id: string; sha256: string; file: string }[]) {
      const item = await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${EVIDENCE}, e.workspace_id FROM intelligence.evidence_items e WHERE e.id = $1`, it.evidence_id));
      const read = await readObject(this.store, p.tenantId, item.storage_ref, item.storage_version_id);
      const got = read.sha256 ?? '0'.repeat(64);
      if (got !== it.sha256 || !read.bytes) throw integrityFailure(await this.declareIntegrityFailure(req, p, item, got));
      files[it.file] = read.bytes.toString('base64');
    }
    // The printable custody report and the verification instructions with the hash list (M21, review item 140).
    // Both are derived from the recorded manifest, so they never change what the manifest says.
    const m = x.bundle;
    const report: CustodyReport = {
      language: pq.report_language ?? (String(req.headers['accept-language'] ?? '').toLowerCase().startsWith('fr') ? 'fr' : 'en'),
      case: m.case, export_id: m.export_id, exported_at: m.exported_at, exported_by: m.exported_by, purpose: m.purpose, manifest_sha256: x.manifest_sha256,
      authorisation: m.authorisation, files: [],
      items: (m.items as Record<string, unknown>[]).map((it) => ({ evidence_number: String(it.evidence_number), description: String(it.description), sha256: String(it.sha256),
        size_bytes: Number(it.size_bytes), media_type: (it.media_type as string | undefined) ?? null, acquired_at: String(it.acquired_at), acquired_by: String(it.acquired_by),
        acquisition_method: String(it.acquisition_method), derived_from: (it.derived_from as string | undefined) ?? null,
        custody: (it.custody as CustodyReport['items'][number]['custody']) })),
    };
    report.files = [{ path: 'manifest.json', sha256: x.manifest_sha256 },
      ...(m.items as { file: string; sha256: string }[]).map((it) => ({ path: it.file, sha256: it.sha256 }))];
    const pdf = custodyReportPdf(report);
    files['custody-report.pdf'] = pdf.toString('base64');
    report.files.push({ path: 'custody-report.pdf', sha256: sha256Of(pdf) });
    files['VERIFY.txt'] = Buffer.from(verificationText(report), 'utf8').toString('base64');
    files['SHA256SUMS'] = Buffer.from(hashList(report), 'utf8').toString('base64');
    await this.db.withContext(ctxOf(p), (c) => auditCustomer(c, req, p, { action: 'intelligence.case_export.downloaded', objectType: 'case_export', objectId: id,
      workspaceId: x.workspace_id, details: { case_id: x.case_id, manifest_sha256: x.manifest_sha256 } }));
    return envelope(req, { format: EXPORT_FORMAT, manifest: x.bundle, manifest_sha256: x.manifest_sha256, files,
      report: { file: 'custody-report.pdf', sha256: sha256Of(pdf), language: report.language }, verification: { file: 'VERIFY.txt', hash_list: 'SHA256SUMS' } });
  }

  // ---------------------------------------------------------------- integrity
  /** Declares the SEV2 integrity incident and announces it, in a transaction of its own. Returns the incident, or null if it could not be recorded. */
  private async declareIntegrityFailure(req: Request, p: Principal, item: { id: string; case_id: string; workspace_id: string; sha256: string },
                                        observed: string): Promise<string | null> {
    this.metrics?.counter('thyron_evidence_integrity_failures_total', 'Evidence objects found not to match their registered hash (THY-MON-53)').inc();
    return this.db.withContext(ctxOf(p), async (c) => {
      const inc = (await c.query('SELECT intelligence.declare_integrity_failure($1, $2) AS id', [item.id, observed])).rows[0].id as string;
      await auditCustomer(c, req, p, { action: 'intelligence.evidence.integrity_failed', objectType: 'evidence_item', objectId: item.id, workspaceId: item.workspace_id,
        details: { case_id: item.case_id, expected_sha256: item.sha256, observed_sha256: observed, incident_id: inc },
        event: { type: 'intelligence.evidence.integrity_failed', aggregateId: item.id, payload: { evidence_id: item.id, case_id: item.case_id,
          expected_sha256: item.sha256, observed_sha256: observed, incident_id: inc } } });
      return inc;
    }).catch(() => null);
  }
}
