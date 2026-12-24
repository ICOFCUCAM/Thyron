import { Body, Controller, Get, HttpCode, Inject, Optional, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { isUuid } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { requireRecentSignIn } from '../studio/common';

const reason = z.string().trim().min(5).max(1000);
const ReviewRequestCreate = z.strictObject({ version_id: z.guid(), note: z.string().trim().min(1).max(2000).optional() });
const ApprovalCreate = z.strictObject({
  version_id: z.guid(), version_sha256: z.string().regex(/^[0-9a-f]{64}$/, 'must be a lowercase SHA-256'),
  decision: z.enum(['approved', 'rejected', 'changes_requested']), reviewer_comment: z.string().trim().min(1).max(2000).optional(),
}).refine((a) => a.decision === 'approved' || (a.reviewer_comment !== undefined && a.reviewer_comment.length >= 5),
  { message: 'a rejection or a request for changes says why (at least 5 characters)', path: ['reviewer_comment'] });
const Notice = z.strictObject({ reason, public_notice: reason });
const Archive = z.strictObject({ reason });

const REQUEST = 'r.id, r.asset_id, r.version_id, r.requested_by, r.note, r.status, r.created_at, r.decided_at, r.cancelled_by, r.cancelled_at';
const APPROVAL = 'p.id, p.review_request_id, p.version_id, p.version_sha256, p.reviewer_id, p.decision, p.reviewer_comment, p.created_at';
const CORRECTION = 'c.id, c.asset_id, c.reason, c.public_notice, c.from_status, c.status, c.opened_by, c.closed_approval_id, c.closed_at, c.created_at';
const WITHDRAWAL = 'w.id, w.asset_id, w.reason, w.public_notice, w.from_status, w.withdrawn_by, w.jobs_cancelled, w.created_at';
const WRITERS = ['tenant_owner', 'client_admin', 'editorial_manager', 'content_creator'];
const READERS = [...WRITERS, 'publishing_operator', 'auditor'];
/** The roles holding approval.decide (migration 0003). */
const DECIDERS = ['editorial_manager'];

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

/**
 * Editorial governance (specification 09 §1 B, 07 §3.5; ADR-0018, ADR-0030;
 * F-009). A review is asked for on an item's latest version; a person
 * holding approval.decide, never the author, decides on the exact text; an
 * approval needs every source verified. Corrections reopen approved or
 * published content with a public notice; a withdrawal is final and stops
 * queued publishing. The database enforces every rule (migration 0018); the
 * item's status follows the workflow and is never written directly.
 */
@Controller('api/v1/content/:contentId')
export class EditorialController {
  constructor(private readonly db: DbService, @Optional() @Inject(APP_CONFIG) private readonly cfg: AppConfig | null = null) {}

  /** Step-up (M21): a decision that binds the institution needs a recent sign-in, on any device. */
  private stepUp(p: Principal) {
    if (this.cfg) requireRecentSignIn(p, this.cfg.APPROVAL_STEP_UP_MAX_AGE_SECONDS ?? 0, this.cfg.REQUIRE_MFA);
  }

  @Post('review-requests')
  @Roles(...WRITERS)
  async requestReview(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal,
                      @Param('contentId') id: string, @Body() body: unknown) {
    uuidParam('contentId', id);
    const b = parseBody(ReviewRequestCreate, body);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const ws = await this.workspace(c, id);
      await this.versionOf(c, id, b.version_id);
      const rid = (await c.query(`INSERT INTO editorial.review_requests (tenant_id, workspace_id, version_id, note) VALUES ($1, $2, $3, $4) RETURNING id`,
        [p.tenantId, ws, b.version_id, b.note ?? null])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'content.review.requested', objectType: 'content_asset', objectId: id, workspaceId: ws,
        details: { review_request_id: rid, version_id: b.version_id },
        event: { type: 'content.review.requested', aggregateId: id, payload: { review_request_id: rid, asset_id: id, version_id: b.version_id, requested_by: p.userId } } });
      return this.request(c, rid);
    });
    res.status(201);
    return envelope(req, row);
  }

  @Get('review-requests')
  @Roles(...READERS)
  async reviewRequests(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string) {
    uuidParam('contentId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await this.workspace(c, id);
      return (await c.query(`SELECT ${REQUEST} FROM editorial.review_requests r WHERE r.asset_id = $1 ORDER BY r.created_at, r.id`, [id])).rows;
    }));
  }

  /** The requester or a workspace manager; the item returns to draft. */
  @Post('review-requests/:requestId/cancel')
  @HttpCode(200)
  @Roles(...WRITERS)
  async cancelReview(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Param('requestId') rid: string) {
    uuidParam('contentId', id);
    uuidParam('requestId', rid);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await c.query('SELECT status, workspace_id FROM editorial.review_requests WHERE id = $1 AND asset_id = $2', [rid, id]);
      if (cur.rowCount === 0) throw Problems.notFound();
      if (cur.rows[0].status !== 'open') throw new ApiProblem(409, 'editorial.request_closed', 'The review request is closed', `it is ${cur.rows[0].status}`);
      await c.query(`UPDATE editorial.review_requests SET status = 'cancelled' WHERE id = $1`, [rid]);
      await auditCustomer(c, req, p, { action: 'content.review.cancelled', objectType: 'content_asset', objectId: id, workspaceId: cur.rows[0].workspace_id,
        details: { review_request_id: rid },
        event: { type: 'content.review.cancelled', aggregateId: id, payload: { review_request_id: rid, asset_id: id, cancelled_by: p.userId } } });
      return this.request(c, rid);
    });
    return envelope(req, row);
  }

  /**
   * Records a decision on the open review of this version (C §3.5, R-18).
   * The hash is of the text the reviewer read; a different hash is refused.
   */
  @Post('approvals')
  @Roles(...DECIDERS)
  async decide(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal,
               @Param('contentId') id: string, @Body() body: unknown) {
    uuidParam('contentId', id);
    const b = parseBody(ApprovalCreate, body);
    this.stepUp(p);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const ws = await this.workspace(c, id);
      await this.versionOf(c, id, b.version_id);
      const open = await c.query(`SELECT id FROM editorial.review_requests WHERE asset_id = $1 AND version_id = $2 AND status = 'open'`, [id, b.version_id]);
      if (open.rowCount === 0) throw new ApiProblem(409, 'editorial.no_open_request', 'No open review', 'a decision answers an open review request of this version');
      const rid = open.rows[0].id;
      const aid = (await c.query(`INSERT INTO editorial.approvals (tenant_id, workspace_id, version_id, version_sha256, decision, reviewer_comment, review_request_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [p.tenantId, ws, b.version_id, b.version_sha256, b.decision, b.reviewer_comment ?? null, rid])).rows[0].id;
      const approved = b.decision === 'approved';
      await auditCustomer(c, req, p, { action: `content.${approved ? 'approved' : 'rejected'}`, objectType: 'content_asset', objectId: id, workspaceId: ws,
        details: { approval_id: aid, review_request_id: rid, version_id: b.version_id, decision: b.decision },
        event: approved
          ? { type: 'content.approved', aggregateId: id, payload: { approval_id: aid, asset_id: id, version_id: b.version_id, version_sha256: b.version_sha256, reviewer_id: p.userId } }
          : { type: 'content.rejected', aggregateId: id, payload: { approval_id: aid, asset_id: id, version_id: b.version_id, decision: b.decision, reviewer_id: p.userId } } });
      return (await c.query(`SELECT ${APPROVAL} FROM editorial.approvals p WHERE p.id = $1`, [aid])).rows[0];
    });
    res.status(201);
    return envelope(req, row);
  }

  @Get('approvals')
  @Roles(...READERS)
  async approvals(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string) {
    uuidParam('contentId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await this.workspace(c, id);
      return (await c.query(`SELECT ${APPROVAL} FROM editorial.approvals p JOIN content.versions v ON v.id = p.version_id
        WHERE v.asset_id = $1 ORDER BY p.created_at, p.id`, [id])).rows;
    }));
  }

  /** Reopens approved or published content as a draft; the next approval closes it. */
  @Post('corrections')
  @Roles(...WRITERS)
  async correct(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal,
                @Param('contentId') id: string, @Body() body: unknown) {
    uuidParam('contentId', id);
    const b = parseBody(Notice, body);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const ws = await this.workspace(c, id);
      const cid = (await c.query(`INSERT INTO editorial.corrections (tenant_id, workspace_id, asset_id, reason, public_notice) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [p.tenantId, ws, id, b.reason, b.public_notice])).rows[0].id;
      const r = (await c.query(`SELECT ${CORRECTION} FROM editorial.corrections c WHERE c.id = $1`, [cid])).rows[0];
      await auditCustomer(c, req, p, { action: 'content.correction.opened', objectType: 'content_asset', objectId: id, workspaceId: ws,
        details: { correction_id: cid, from_status: r.from_status, reason: b.reason },
        event: { type: 'content.correction.opened', aggregateId: id, payload: { correction_id: cid, asset_id: id, from_status: r.from_status, public_notice: b.public_notice } } });
      return r;
    });
    res.status(201);
    return envelope(req, row);
  }

  @Get('corrections')
  @Roles(...READERS)
  async corrections(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string) {
    uuidParam('contentId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await this.workspace(c, id);
      return (await c.query(`SELECT ${CORRECTION} FROM editorial.corrections c WHERE c.asset_id = $1 ORDER BY c.created_at, c.id`, [id])).rows;
    }));
  }

  /** Final: the item is withdrawn and its queued publishing jobs are cancelled. */
  @Post('withdrawal')
  @Roles(...DECIDERS)
  async withdraw(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal,
                 @Param('contentId') id: string, @Body() body: unknown) {
    uuidParam('contentId', id);
    const b = parseBody(Notice, body);
    this.stepUp(p);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const ws = await this.workspace(c, id);
      const wid = (await c.query(`INSERT INTO editorial.withdrawals (tenant_id, workspace_id, asset_id, reason, public_notice) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [p.tenantId, ws, id, b.reason, b.public_notice])).rows[0].id;
      const r = (await c.query(`SELECT ${WITHDRAWAL} FROM editorial.withdrawals w WHERE w.id = $1`, [wid])).rows[0];
      await auditCustomer(c, req, p, { action: 'content.withdrawn', objectType: 'content_asset', objectId: id, workspaceId: ws,
        details: { withdrawal_id: wid, from_status: r.from_status, jobs_cancelled: r.jobs_cancelled, reason: b.reason },
        event: { type: 'content.withdrawn', aggregateId: id,
          payload: { withdrawal_id: wid, asset_id: id, from_status: r.from_status, jobs_cancelled: r.jobs_cancelled, public_notice: b.public_notice } } });
      return r;
    });
    res.status(201);
    return envelope(req, row);
  }

  @Get('withdrawal')
  @Roles(...READERS)
  async withdrawal(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string) {
    uuidParam('contentId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await this.workspace(c, id);
      const r = await c.query(`SELECT ${WITHDRAWAL} FROM editorial.withdrawals w WHERE w.asset_id = $1`, [id]);
      if (r.rowCount === 0) throw Problems.notFound();
      return r.rows[0];
    }));
  }

  /** A draft, an approved item never published, or withdrawn content. Final. */
  @Post('archive')
  @HttpCode(200)
  @Roles(...WRITERS)
  async archive(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Body() body: unknown) {
    uuidParam('contentId', id);
    const b = parseBody(Archive, body);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const ws = await this.workspace(c, id);
      const from = (await c.query('SELECT content.archive_item($1, $2) AS from', [id, b.reason])).rows[0].from;
      await auditCustomer(c, req, p, { action: 'content.archived', objectType: 'content_asset', objectId: id, workspaceId: ws,
        details: { from_status: from, reason: b.reason },
        event: { type: 'content.archived', aggregateId: id, payload: { asset_id: id, from_status: from } } });
      return (await c.query(`SELECT id, workspace_id, content_type, responsible_organisation_id, status, status_reason, status_changed_at, status_changed_by,
        created_by, created_at FROM content.assets WHERE id = $1`, [id])).rows[0];
    });
    return envelope(req, row);
  }

  /** Every change of status, oldest first, with who made it and why. */
  @Get('history')
  @Roles(...READERS)
  async history(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string) {
    uuidParam('contentId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await this.workspace(c, id);
      return (await c.query(`SELECT h.id, h.from_status, h.to_status, h.reason, h.changed_by, h.created_at FROM content.status_history h
        WHERE h.asset_id = $1 ORDER BY h.id`, [id])).rows.map((r) => ({ ...r, id: Number(r.id) }));
    }));
  }

  private async workspace(c: PoolClient, id: string): Promise<string> {
    const r = await c.query('SELECT workspace_id FROM content.assets WHERE id = $1', [id]);
    if (r.rowCount === 0) throw Problems.notFound();
    return r.rows[0].workspace_id;
  }

  private async versionOf(c: PoolClient, id: string, versionId: string) {
    const r = await c.query('SELECT 1 FROM content.versions WHERE id = $1 AND asset_id = $2', [versionId, id]);
    if (r.rowCount === 0) throw Problems.validation([{ field: '/version_id', message: 'is not a version of this content item' }]);
  }

  private async request(c: PoolClient, id: string) {
    return (await c.query(`SELECT ${REQUEST} FROM editorial.review_requests r WHERE r.id = $1`, [id])).rows[0];
  }
}
