import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';

const TERM = 'id, workspace_id, term, term_type, consent_ref, source_asset_id, status, created_by, approved_by, approved_at, created_at';
const TERM_TYPES = ['organisation_name', 'candidate_name', 'official_account', 'slogan', 'campaign_name', 'own_publication'] as const;
const TermCreate = z.strictObject({
  term: z.string().trim().min(2).max(200), term_type: z.enum(TERM_TYPES),
  consent_ref: z.string().trim().min(2).max(200).nullable().optional(),
  source_asset_id: z.guid().nullable().optional(),
}).refine((b) => (b.term_type === 'own_publication') === Boolean(b.source_asset_id), {
  message: 'an own_publication term names its published item, and only it does', path: ['source_asset_id'] });

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });

async function requireModule(c: PoolClient) {
  if (!(await c.query(`SELECT security.module_enabled('own_mention_monitoring') AS ok`)).rows[0].ok) {
    throw new ApiProblem(403, 'commercial.module_not_enabled', 'Own-mention monitoring is not enabled for this workspace');
  }
}

function workspaceOf(p: Principal): string {
  if (!p.workspaceId) throw Problems.validation([{ field: 'X-Workspace-Id', message: 'own terms belong to a workspace: name it' }]);
  return p.workspaceId;
}

/**
 * Own-mention terms of the political-organisation add-on (owner decision
 * D-14; migrations 0011 and 0012): the organisation's own names, consenting
 * candidates, official accounts, slogans, campaigns and published items, the
 * only terms the limited monitoring may follow. A term is added pending and
 * approved by a second person; a candidate's name needs their consent.
 */
@Controller('api/v1/intelligence/own-mention-terms')
export class OwnMentionController {
  constructor(private readonly db: DbService) {}

  @Post()
  @Roles('client_admin', 'tenant_owner')
  async add(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(TermCreate, body);
    const ws = workspaceOf(p);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      await requireModule(c);
      const r = (await c.query(`INSERT INTO intelligence.own_mention_terms (tenant_id, workspace_id, term, term_type, consent_ref, source_asset_id, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${TERM}`, [p.tenantId, ws, b.term, b.term_type, b.consent_ref ?? null, b.source_asset_id ?? null, p.userId])).rows[0];
      await auditCustomer(c, req, p, { action: 'intelligence.own_mention_term.added', objectType: 'own_mention_term', objectId: r.id, workspaceId: ws,
        details: { term_type: r.term_type } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/intelligence/own-mention-terms/${row.id}`);
    return envelope(req, row);
  }

  @Get()
  @Roles('client_admin', 'tenant_owner', 'analyst')
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const ws = workspaceOf(p);
    const rows = await this.db.withContext(ctxOf(p), async (c) => {
      await requireModule(c);
      return (await c.query(`SELECT ${TERM} FROM intelligence.own_mention_terms WHERE workspace_id = $1 AND ($2::uuid IS NULL OR id > $2::uuid) ORDER BY id LIMIT $3`,
        [ws, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** A second person approves a pending term; a candidate's name only with their recorded consent. */
  @Post(':termId/approval')
  @Roles('compliance_officer', 'tenant_owner')
  @HttpCode(200)
  async approve(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('termId') id: string) {
    if (!isUuid(id)) throw Problems.validation([{ field: 'termId', message: 'must be a UUID' }]);
    const ws = workspaceOf(p);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      await requireModule(c);
      const t = (await c.query(`SELECT ${TERM} FROM intelligence.own_mention_terms WHERE id = $1 AND workspace_id = $2 FOR UPDATE`, [id, ws])).rows[0];
      if (!t) throw Problems.notFound();
      if (t.status !== 'pending') throw new ApiProblem(409, 'intelligence.term_not_pending', `The term is ${t.status}`);
      if (t.created_by === p.userId) throw new ApiProblem(409, 'intelligence.self_approval', 'Whoever added a term does not approve it');
      if (t.term_type === 'candidate_name' && !t.consent_ref) throw new ApiProblem(409, 'intelligence.consent_required', 'A candidate\'s name is monitored only with their consent');
      const r = (await c.query(`UPDATE intelligence.own_mention_terms SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1 RETURNING ${TERM}`,
        [id, p.userId])).rows[0];
      await auditCustomer(c, req, p, { action: 'intelligence.own_mention_term.approved', objectType: 'own_mention_term', objectId: id, workspaceId: ws,
        details: { term_type: r.term_type } });
      return r;
    });
    return envelope(req, row);
  }
}
