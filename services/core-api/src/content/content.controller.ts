import { Body, Controller, Get, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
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
import { emitEvent } from '../events/outbox';
import { auditCustomer } from '../organisation/customer-actions';
import { DocumentSchema, normalise, renderPlain, type ContentDocument } from '../studio/document';

const CTYPES = ['policy_article', 'public_statement', 'press_release', 'infographic', 'educational_video', 'short_video', 'public_announcement',
  'event_notice', 'fact_sheet', 'faq', 'public_information', 'report'] as const;
const STATUS = ['draft', 'in_review', 'approved', 'published', 'withdrawn', 'archived'] as const;
const lang = z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/, 'must be a language tag such as en or fr-CA');
const url = z.string().url().max(2000).refine((u) => /^https?:\/\//.test(u), 'must be an http(s) address');
const disclosure = z.string().trim().min(5).max(200);

const VersionFields = {
  title: z.string().trim().min(1).max(500).optional(), body: z.string().min(1).max(200000).optional(), language: lang,
  ai_generated: z.boolean().default(false), ai_task_id: z.guid().optional(), disclosure_label: disclosure.optional(),
  /** The version as a structured document (M21): headings, lists, links, tables, media, footnotes; body is then its plain-text rendering. */
  document: DocumentSchema.optional(),
  /** The approved template, message block or holding statement the version starts from. */
  template_id: z.guid().optional(),
};
const aiRule = (v: { ai_generated: boolean; ai_task_id?: string; disclosure_label?: string; body?: string; document?: unknown }, ctx: z.RefinementCtx) => {
  if ((v.ai_generated || v.ai_task_id) && !v.disclosure_label) ctx.addIssue({ code: 'custom', path: ['disclosure_label'], message: 'is required for AI-assisted text' });
  if (v.document !== undefined && v.body !== undefined) ctx.addIssue({ code: 'custom', path: ['body'], message: 'is the document\'s rendering: send the document or the body, not both' });
};
const ContentCreate = z.strictObject({ workspace_id: z.guid(), content_type: z.enum(CTYPES), responsible_organisation_id: z.guid(), ...VersionFields })
  .superRefine(aiRule);
const VersionCreate = z.strictObject(VersionFields).superRefine(aiRule);
const SourceCreate = z.strictObject({ version_id: z.guid(), source_url: url.optional(), source_title: z.string().trim().min(1).max(500).optional(),
  publisher: z.string().trim().min(1).max(200).optional(), retrieved_at: z.iso.datetime({ offset: true }).optional() })
  .refine((s) => s.source_url !== undefined || s.source_title !== undefined, { message: 'give source_url or source_title', path: ['source_url'] });
const SourceDecision = z.strictObject({ verification_status: z.enum(['verified', 'disputed', 'rejected', 'pending']), note: z.string().trim().min(1).max(2000).optional() });

const ASSET = `a.id, a.workspace_id, a.content_type, a.responsible_organisation_id, a.status, a.status_reason, a.status_changed_at, a.status_changed_by,
  a.created_by, a.created_at`;
const VERSION = `v.id, v.asset_id, v.version_number, v.title, v.body, v.language, v.ai_generated, v.ai_task_id, v.disclosure_label, v.created_by, v.content_sha256,
  v.created_at, v.document, v.template_id`;
const SOURCE = `s.id, s.version_id, s.source_url, s.source_title, s.publisher, s.retrieved_at, s.verification_status, s.verified_by, s.verified_at,
  s.verification_note, s.ai_task_id, s.added_by, s.created_at`;
const WRITERS = ['tenant_owner', 'client_admin', 'editorial_manager', 'content_creator'];
const READERS = [...WRITERS, 'publishing_operator', 'auditor'];

/** content.version.created (F's catalogue), from a version row. */
export const versionEvent = (v: { asset_id: string; id: string; version_number: number; content_sha256: string; ai_generated: boolean }) =>
  ({ asset_id: v.asset_id, version_id: v.id, version_number: v.version_number, content_sha256: v.content_sha256, ai_generated: v.ai_generated });

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

/**
 * The content studio (specification 03 §5; F-008). Content items and their
 * versions: every change is a new, immutable version, numbered by the
 * database; AI-assisted text is always disclosed and tied to its task. Sources
 * start pending; only people verify them. Review, decisions, corrections and
 * withdrawal are in EditorialController (M7): nothing here publishes.
 */
@Controller('api/v1/content')
export class ContentController {
  constructor(private readonly db: DbService) {}

  /** Creates the item and its first version together. */
  @Post()
  @Roles(...WRITERS)
  async create(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(ContentCreate, body);
    const out = await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO content.assets (tenant_id, workspace_id, content_type, responsible_organisation_id) VALUES ($1, $2, $3, $4) RETURNING id`,
        [p.tenantId, b.workspace_id, b.content_type, b.responsible_organisation_id])).rows[0].id;
      const v = await this.insertVersion(c, p, id, b.workspace_id, b);
      await emitEvent(c, { tenantId: p.tenantId, workspaceId: b.workspace_id, eventType: 'content.version.created', aggregateType: 'content_asset',
        aggregateId: id, actorType: 'user', actorId: p.userId, payload: versionEvent(v), correlationId: req.requestId ?? null });
      await auditCustomer(c, req, p, { action: 'content.created', objectType: 'content_asset', objectId: id, workspaceId: b.workspace_id,
        details: { content_type: b.content_type, version_id: v.id, ai_generated: v.ai_generated },
        event: { type: 'content.created', aggregateId: id, payload: { asset_id: id, workspace_id: b.workspace_id, content_type: b.content_type, created_by: p.userId } } });
      return { id, version: v.version_number, version_id: v.id, status: 'draft', requires_review: true };
    });
    res.status(201).setHeader('Location', `/api/v1/content/${out.id}`);
    return envelope(req, out);
  }

  @Get()
  @Roles(...READERS)
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !(STATUS as readonly string[]).includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a content status' }]);
    const type = q.content_type === undefined ? null : String(q.content_type);
    if (type !== null && !(CTYPES as readonly string[]).includes(type)) throw Problems.validation([{ field: '/content_type', message: 'is not a content type' }]);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${ASSET} FROM content.assets a WHERE ($1::uuid IS NULL OR a.id > $1::uuid) AND ($2::text IS NULL OR a.status = $2)
          AND ($3::text IS NULL OR a.content_type = $3) ORDER BY a.id LIMIT $4`, [after, status, type, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get(':contentId')
  @Roles(...READERS)
  async get(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string) {
    uuidParam('contentId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => this.asset(c, id)));
  }

  @Post(':contentId/versions')
  @Roles(...WRITERS)
  async createVersion(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Param('contentId') id: string,
                      @Body() body: unknown) {
    uuidParam('contentId', id);
    const b = parseBody(VersionCreate, body);
    const v = await this.db.withContext(ctxOf(p), async (c) => {
      const a = await this.asset(c, id);
      const row = await this.insertVersion(c, p, id, a.workspace_id, b);
      await auditCustomer(c, req, p, { action: 'content.version.created', objectType: 'content_version', objectId: row.id, workspaceId: a.workspace_id,
        details: { asset_id: id, version: row.version_number, ai_generated: row.ai_generated, ai_task_id: row.ai_task_id },
        event: { type: 'content.version.created', aggregateId: id, payload: versionEvent(row) } });
      return row;
    });
    res.status(201).setHeader('Location', `/api/v1/content/${id}/versions`);
    return envelope(req, v);
  }

  @Get(':contentId/versions')
  @Roles(...READERS)
  async versions(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string) {
    uuidParam('contentId', id);
    const rows = await this.db.withContext(ctxOf(p), async (c) => {
      await this.asset(c, id);
      return (await c.query(`SELECT ${VERSION} FROM content.versions v WHERE v.asset_id = $1 ORDER BY v.version_number`, [id])).rows;
    });
    return envelope(req, rows);
  }

  @Get(':contentId/sources')
  @Roles(...READERS)
  async sources(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string) {
    uuidParam('contentId', id);
    const rows = await this.db.withContext(ctxOf(p), async (c) => {
      await this.asset(c, id);
      return (await c.query(`SELECT ${SOURCE} FROM content.sources s JOIN content.versions v ON v.id = s.version_id WHERE v.asset_id = $1
        ORDER BY v.version_number, s.created_at, s.id`, [id])).rows;
    });
    return envelope(req, rows);
  }

  @Post(':contentId/sources')
  @Roles(...WRITERS)
  async addSource(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Param('contentId') id: string,
                  @Body() body: unknown) {
    uuidParam('contentId', id);
    const b = parseBody(SourceCreate, body);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const a = await this.asset(c, id);
      const ok = await c.query('SELECT 1 FROM content.versions WHERE id = $1 AND asset_id = $2', [b.version_id, id]);
      if (ok.rowCount === 0) throw Problems.validation([{ field: '/version_id', message: 'is not a version of this content item' }]);
      const sid = (await c.query(`INSERT INTO content.sources (tenant_id, workspace_id, version_id, source_url, source_title, publisher, retrieved_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [p.tenantId, a.workspace_id, b.version_id, b.source_url ?? null, b.source_title ?? null, b.publisher ?? null, b.retrieved_at ?? null])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'content.source.added', objectType: 'content_source', objectId: sid, workspaceId: a.workspace_id,
        details: { asset_id: id, version_id: b.version_id } });
      return this.source(c, sid);
    });
    res.status(201);
    return envelope(req, row);
  }

  /** A person's decision on a source (AI never verifies one). */
  @Patch(':contentId/sources/:sourceId')
  @Roles(...WRITERS)
  async decideSource(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Param('sourceId') sid: string, @Body() body: unknown) {
    uuidParam('contentId', id);
    uuidParam('sourceId', sid);
    const b = parseBody(SourceDecision, body);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const r = await c.query(`UPDATE content.sources s SET verification_status = $3, verification_note = $4 FROM content.versions v
        WHERE s.id = $1 AND v.id = s.version_id AND v.asset_id = $2 RETURNING s.workspace_id`, [sid, id, b.verification_status, b.note ?? null]);
      if (r.rowCount === 0) throw Problems.notFound();
      await auditCustomer(c, req, p, { action: 'content.source.decided', objectType: 'content_source', objectId: sid, workspaceId: r.rows[0].workspace_id,
        details: { asset_id: id, verification_status: b.verification_status, note: b.note ?? null },
        event: { type: 'content.source.decided', aggregateId: id, payload: { source_id: sid, verification_status: b.verification_status } } });
      return this.source(c, sid);
    });
    return envelope(req, row);
  }

  private insertVersion(c: PoolClient, p: Principal, assetId: string, workspaceId: string, b: z.infer<typeof VersionCreate>) {
    return insertVersion(c, p, assetId, workspaceId, b);
  }

  private async asset(c: PoolClient, id: string) {
    const r = await c.query(`SELECT ${ASSET},
        (SELECT row_to_json(x) FROM (SELECT ${VERSION} FROM content.versions v WHERE v.asset_id = a.id ORDER BY v.version_number DESC LIMIT 1) x) AS current_version
      FROM content.assets a WHERE a.id = $1`, [id]);
    if (r.rowCount === 0) throw Problems.notFound();
    return r.rows[0];
  }

  private async source(c: PoolClient, id: string) {
    return (await c.query(`SELECT ${SOURCE} FROM content.sources s WHERE s.id = $1`, [id])).rows[0];
  }
}

export type VersionInput = {
  title?: string; body?: string; language: string; ai_generated: boolean; ai_task_id?: string; disclosure_label?: string;
  document?: ContentDocument; template_id?: string;
};

/**
 * Writes a new version (numbered by the database). A structured document is
 * stored in its canonical form and its plain-text rendering becomes the body;
 * the database records the media it places (content.version_media) and
 * refuses media that are not ready, out of rights or without alternative text.
 */
export async function insertVersion(c: PoolClient, p: Principal, assetId: string, workspaceId: string, b: VersionInput) {
  const doc = b.document ? normalise(b.document) : null;
  const body = doc ? renderPlain(doc) : b.body ?? null;
  return (await c.query(`INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, title, body, language, ai_generated, ai_task_id, disclosure_label,
      document, template_id)
    VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id, asset_id, version_number, title, body, language, ai_generated, ai_task_id, disclosure_label,
      created_by, content_sha256, created_at, document, template_id`,
    [p.tenantId, workspaceId, assetId, b.title ?? null, body && body.length > 0 ? body : null, b.language, b.ai_generated || b.ai_task_id !== undefined, b.ai_task_id ?? null,
      b.disclosure_label ?? null, doc ? JSON.stringify(doc) : null, b.template_id ?? null])).rows[0];
}
