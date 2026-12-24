import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { versionEvent } from '../content/content.controller';
import { emitEvent } from '../events/outbox';
import { envelope } from '../http/envelope';
import { isUuid } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const NoteCreate = z.strictObject({
  title: text(3, 300), finding_ids: z.array(z.guid()).min(1).max(50).refine((a) => new Set(a).size === a.length, 'must not repeat a finding'),
  body: text(10, 60000), language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/),
  /** The approved briefing_note AI task the text was accepted from, if it was (migration 0047 checks it). */
  ai_task_id: z.guid().optional(),
});
const Submission = z.strictObject({ responsible_organisation_id: z.guid(), note: text(1, 2000).optional() });
const Withdrawal = z.strictObject({ reason: text(5, 2000) });

const NOTE = `b.id, b.case_id, b.title, b.finding_ids, b.body, b.body_sha256, b.language, b.ai_task_id, b.status, b.asset_id, b.version_id, b.review_request_id,
  b.created_by, b.created_at, b.submitted_by, b.submitted_at, b.withdrawn_by, b.withdrawn_at, b.withdraw_reason,
  (SELECT v.status FROM content.assets v WHERE v.id = b.asset_id) AS editorial_status`;
const CASE_ROLES = ['case_investigator', 'evidence_custodian', 'analyst', 'incident_coordinator'];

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

/**
 * Briefing notes drafted from a case's released findings (M21, review item
 * 147; migration 0047). A note stays inside the case until it is submitted:
 * submission makes it a `report` content item in the case's workspace and
 * asks for editorial review (M7), so nothing leaves the case without the
 * editorial approval every other publication needs. The note's text never
 * changes once written; a new note is written instead.
 */
@Controller('api/v1/intelligence')
export class BriefingNotesController {
  constructor(private readonly db: DbService) {}

  @Get('cases/:caseId/briefing-notes')
  @Roles(...CASE_ROLES, 'auditor')
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string) {
    uuidParam('caseId', caseId);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.cases WHERE id = $1', caseId);
      return (await c.query(`SELECT ${NOTE} FROM intelligence.briefing_notes b WHERE b.case_id = $1 ORDER BY b.created_at DESC, b.id`, [caseId])).rows;
    }));
  }

  @Post('cases/:caseId/briefing-notes')
  @Roles('case_investigator', 'analyst')
  async create(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string, @Body() body: unknown) {
    uuidParam('caseId', caseId);
    const b = parseBody(NoteCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cs = await one(c, 'SELECT id, workspace_id FROM intelligence.cases WHERE id = $1', caseId);
      const id = (await c.query(`INSERT INTO intelligence.briefing_notes (tenant_id, workspace_id, case_id, title, finding_ids, body, body_sha256, language, ai_task_id, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, '', $7, $8, $9) RETURNING id`,
        [p.tenantId, cs.workspace_id, caseId, b.title, b.finding_ids, b.body, b.language, b.ai_task_id ?? null, p.userId])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.briefing_note.created', objectType: 'briefing_note', objectId: id, workspaceId: cs.workspace_id,
        details: { case_id: caseId, findings: b.finding_ids.length, ai_task_id: b.ai_task_id ?? null } });
      return one(c, `SELECT ${NOTE} FROM intelligence.briefing_notes b WHERE b.id = $1`, id);
    }));
  }

  @Get('briefing-notes/:noteId')
  @Roles(...CASE_ROLES, 'auditor')
  async get(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('noteId') id: string) {
    uuidParam('noteId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${NOTE} FROM intelligence.briefing_notes b WHERE b.id = $1`, id)));
  }

  /**
   * Submits the note for editorial approval: a `report` content item with the
   * note's exact text as its first version, and a review request, in the
   * case's workspace. The caller needs a content role there as well as
   * access to the case; the database checks both.
   */
  @Post('briefing-notes/:noteId/submission')
  @HttpCode(200)
  @Roles('case_investigator', 'analyst', 'content_creator', 'editorial_manager')
  async submit(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('noteId') id: string, @Body() body: unknown) {
    uuidParam('noteId', id);
    const b = parseBody(Submission, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const n = await one(c, 'SELECT id, case_id, workspace_id, title, body, language, ai_task_id, status FROM intelligence.briefing_notes WHERE id = $1', id);
      const asset = (await c.query(`INSERT INTO content.assets (tenant_id, workspace_id, content_type, responsible_organisation_id) VALUES ($1, $2, 'report', $3) RETURNING id`,
        [p.tenantId, n.workspace_id, b.responsible_organisation_id])).rows[0].id;
      const v = (await c.query(`INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, title, body, language, ai_generated, ai_task_id)
        VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8) RETURNING id, asset_id, version_number, content_sha256, ai_generated, ai_task_id, language, title, created_by, created_at`,
        [p.tenantId, n.workspace_id, asset, n.title, n.body, n.language, n.ai_task_id !== null, n.ai_task_id])).rows[0];
      await emitEvent(c, { tenantId: p.tenantId, workspaceId: n.workspace_id, eventType: 'content.version.created', aggregateType: 'content_asset', aggregateId: asset,
        actorType: 'user', actorId: p.userId, correlationId: req.requestId ?? null,
        payload: versionEvent(v) });
      const rid = (await c.query(`INSERT INTO editorial.review_requests (tenant_id, workspace_id, version_id, note) VALUES ($1, $2, $3, $4) RETURNING id`,
        [p.tenantId, n.workspace_id, v.id, b.note ?? `Briefing note from a case: ${n.title}`.slice(0, 2000)])).rows[0].id;
      await c.query(`UPDATE intelligence.briefing_notes SET status = 'submitted', asset_id = $2, version_id = $3, review_request_id = $4 WHERE id = $1`, [id, asset, v.id, rid]);
      await auditCustomer(c, req, p, { action: 'content.review.requested', objectType: 'content_asset', objectId: asset, workspaceId: n.workspace_id,
        details: { review_request_id: rid, version_id: v.id, briefing_note_id: id },
        event: { type: 'content.review.requested', aggregateId: asset, payload: { review_request_id: rid, asset_id: asset, version_id: v.id, requested_by: p.userId } } });
      await auditCustomer(c, req, p, { action: 'intelligence.briefing_note.submitted', objectType: 'briefing_note', objectId: id, workspaceId: n.workspace_id,
        details: { case_id: n.case_id, asset_id: asset, version_id: v.id, review_request_id: rid } });
      return one(c, `SELECT ${NOTE} FROM intelligence.briefing_notes b WHERE b.id = $1`, id);
    }));
  }

  @Post('briefing-notes/:noteId/withdrawal')
  @HttpCode(200)
  @Roles('case_investigator', 'analyst')
  async withdraw(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('noteId') id: string, @Body() body: unknown) {
    uuidParam('noteId', id);
    const b = parseBody(Withdrawal, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const n = await one(c, 'SELECT id, case_id, workspace_id FROM intelligence.briefing_notes WHERE id = $1', id);
      await c.query(`UPDATE intelligence.briefing_notes SET status = 'withdrawn', withdraw_reason = $2 WHERE id = $1`, [id, b.reason]);
      await auditCustomer(c, req, p, { action: 'intelligence.briefing_note.withdrawn', objectType: 'briefing_note', objectId: id, workspaceId: n.workspace_id,
        details: { case_id: n.case_id, reason: b.reason } });
      return one(c, `SELECT ${NOTE} FROM intelligence.briefing_notes b WHERE b.id = $1`, id);
    }));
  }
}
