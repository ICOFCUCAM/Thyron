import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService } from '../db/db.service';
import { envelope } from '../http/envelope';
import { pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { ctxOf, DECIDERS, READERS, uuidParam, WRITERS } from './common';
import { DocumentSchema, normalise, renderPlain } from './document';
import { StyleRules } from './style';

const lang = z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/, 'must be a language tag such as en or fr-CA');
const CTYPES = ['policy_article', 'public_statement', 'press_release', 'infographic', 'educational_video', 'short_video', 'public_announcement',
  'event_notice', 'fact_sheet', 'faq', 'public_information', 'report'] as const;
const KINDS = ['template', 'message_block', 'holding_statement'] as const;
const TemplateIn = z.strictObject({
  workspace_id: z.guid(), kind: z.enum(KINDS), name: z.string().trim().min(1).max(200), scenario: z.string().trim().min(3).max(200).optional(),
  content_type: z.enum(CTYPES).optional(), language: lang, title: z.string().trim().min(1).max(500).optional(), document: DocumentSchema,
  supersedes_id: z.guid().optional(),
}).refine((t) => t.kind !== 'holding_statement' || t.scenario !== undefined, { path: ['scenario'], message: 'a holding statement names its scenario' });
const Reason = z.strictObject({ reason: z.string().trim().min(5).max(500) });
const GuideIn = z.strictObject({ workspace_id: z.guid(), name: z.string().trim().min(1).max(200), rules: StyleRules });
const GroupIn = z.strictObject({ workspace_id: z.guid(), name: z.string().trim().min(1).max(200) });
const VariantIn = z.strictObject({ asset_id: z.guid(), language: lang });

const TEMPLATE = `t.id, t.workspace_id, t.kind, t.name, t.scenario, t.content_type, t.language, t.title, t.document, t.body, t.status, t.supersedes_id,
  t.created_by, t.approved_by, t.approved_at, t.retired_by, t.retired_at, t.retired_reason, t.content_sha256, t.created_at`;

/**
 * Templates, approved message blocks and the crisis-communications kit of
 * pre-approved holding statements per scenario (review items 157–158). A
 * template is approved by a person holding approval.decide who did not
 * write it; content made from one is still a new version that goes through
 * review and approval before publication: a pre-approved statement saves
 * time, never the approval.
 */
@Controller('api/v1/content-templates')
export class TemplatesController {
  constructor(private readonly db: DbService) {}

  @Get()
  @Roles(...READERS)
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const kind = q.kind === undefined ? null : String(q.kind);
    if (kind !== null && !(KINDS as readonly string[]).includes(kind)) throw Problems.validation([{ field: '/kind', message: 'is not a template kind' }]);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['draft', 'approved', 'retired'].includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a template status' }]);
    const scenario = q.scenario === undefined ? null : String(q.scenario).slice(0, 200);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${TEMPLATE} FROM content.templates t WHERE ($1::uuid IS NULL OR t.id > $1::uuid) AND ($2::text IS NULL OR t.kind = $2)
          AND ($3::text IS NULL OR t.status = $3) AND ($4::text IS NULL OR t.scenario ILIKE '%' || $4 || '%') ORDER BY t.id LIMIT $5`,
      [after, kind, status, scenario, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get(':templateId')
  @Roles(...READERS)
  async get(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('templateId') id: string) {
    uuidParam('templateId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => this.one(c, id)));
  }

  @Post()
  @HttpCode(201)
  @Roles(...WRITERS)
  async create(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(TemplateIn, body);
    const doc = normalise(b.document);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO content.templates (tenant_id, workspace_id, kind, name, scenario, content_type, language, title, document, body, supersedes_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [p.tenantId, b.workspace_id, b.kind, b.name, b.scenario ?? null, b.content_type ?? null, b.language, b.title ?? null, JSON.stringify(doc),
          renderPlain(doc) || b.name, b.supersedes_id ?? null])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'content.template.created', objectType: 'content_template', objectId: id, workspaceId: b.workspace_id,
        details: { kind: b.kind, scenario: b.scenario ?? null, language: b.language, supersedes_id: b.supersedes_id ?? null } });
      return this.one(c, id);
    }));
  }

  @Post(':templateId/approve')
  @HttpCode(200)
  @Roles(...DECIDERS)
  async approve(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('templateId') id: string) {
    uuidParam('templateId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = await c.query(`UPDATE content.templates SET status = 'approved' WHERE id = $1 AND status = 'draft' RETURNING workspace_id, kind, content_sha256`, [id]);
      if (r.rowCount === 0) { await this.one(c, id); throw new ApiProblem(409, 'content.template_not_draft', 'Only a draft template is approved'); }
      await auditCustomer(c, req, p, { action: 'content.template.approved', objectType: 'content_template', objectId: id, workspaceId: r.rows[0].workspace_id,
        details: { kind: r.rows[0].kind, content_sha256: r.rows[0].content_sha256 } });
      return this.one(c, id);
    }));
  }

  @Post(':templateId/retire')
  @HttpCode(200)
  @Roles(...DECIDERS, 'client_admin', 'tenant_owner')
  async retire(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('templateId') id: string, @Body() body: unknown) {
    uuidParam('templateId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = await c.query(`UPDATE content.templates SET status = 'retired', retired_reason = $2 WHERE id = $1 AND status <> 'retired' RETURNING workspace_id`, [id, b.reason]);
      if (r.rowCount === 0) { await this.one(c, id); throw new ApiProblem(409, 'content.template_retired', 'The template is already retired'); }
      await auditCustomer(c, req, p, { action: 'content.template.retired', objectType: 'content_template', objectId: id, workspaceId: r.rows[0].workspace_id,
        details: { reason: b.reason } });
      return this.one(c, id);
    }));
  }

  private async one(c: PoolClient, id: string) {
    const r = await c.query(`SELECT ${TEMPLATE} FROM content.templates t WHERE t.id = $1`, [id]);
    if (r.rowCount === 0) throw Problems.notFound();
    return r.rows[0];
  }
}

/** The institution's style guide, per workspace, in numbered revisions (review item 160). */
@Controller('api/v1/style-guides')
export class StyleGuidesController {
  constructor(private readonly db: DbService) {}

  @Get()
  @Roles(...READERS)
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const ws = q.workspace_id === undefined ? null : uuidParam('/workspace_id', String(q.workspace_id));
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT DISTINCT ON (g.workspace_id) g.id, g.workspace_id, g.revision, g.name, g.rules, g.created_by, g.created_at FROM content.style_guides g
        WHERE ($1::uuid IS NULL OR g.workspace_id = $1) ORDER BY g.workspace_id, g.revision DESC`, [ws])).rows));
  }

  @Post()
  @HttpCode(201)
  @Roles('editorial_manager', 'client_admin', 'tenant_owner')
  async create(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(GuideIn, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const row = (await c.query(`INSERT INTO content.style_guides (tenant_id, workspace_id, name, rules) VALUES ($1, $2, $3, $4)
        RETURNING id, workspace_id, revision, name, rules, created_by, created_at`, [p.tenantId, b.workspace_id, b.name, JSON.stringify(b.rules)])).rows[0];
      await auditCustomer(c, req, p, { action: 'content.style_guide.revised', objectType: 'style_guide', objectId: row.id, workspaceId: b.workspace_id,
        details: { revision: row.revision, name: b.name } });
      return row;
    }));
  }
}

/**
 * Language variants (review item 159): items in the tenant's configured
 * languages, linked as one message and reviewed together (the database
 * refuses a review of one variant without the others). Nothing is
 * translated automatically: the translation provider is an open owner
 * decision (D-43), so each variant is written and reviewed by people.
 */
@Controller('api/v1/content-variants')
export class VariantsController {
  constructor(private readonly db: DbService) {}

  @Get()
  @Roles(...READERS)
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT g.id, g.workspace_id, g.name, g.created_by, g.created_at,
              (SELECT count(*) FROM content.variants v WHERE v.group_id = g.id)::int AS variants
         FROM content.variant_groups g WHERE ($1::uuid IS NULL OR g.id > $1::uuid) ORDER BY g.id LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('languages')
  @Roles(...READERS)
  async languages(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) =>
      ({ languages: (await c.query('SELECT content.tenant_languages($1) AS l', [p.tenantId])).rows[0].l ?? [] })));
  }

  @Get(':groupId')
  @Roles(...READERS)
  async get(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('groupId') id: string) {
    uuidParam('groupId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => this.group(c, id, p.tenantId)));
  }

  @Post()
  @HttpCode(201)
  @Roles(...WRITERS)
  async create(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(GroupIn, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query('INSERT INTO content.variant_groups (tenant_id, workspace_id, name) VALUES ($1, $2, $3) RETURNING id', [p.tenantId, b.workspace_id, b.name])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'content.variants.grouped', objectType: 'variant_group', objectId: id, workspaceId: b.workspace_id, details: { name: b.name } });
      return this.group(c, id, p.tenantId);
    }));
  }

  @Post(':groupId/variants')
  @HttpCode(201)
  @Roles(...WRITERS)
  async add(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('groupId') id: string, @Body() body: unknown) {
    uuidParam('groupId', id);
    const b = parseBody(VariantIn, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const g = (await c.query('SELECT workspace_id FROM content.variant_groups WHERE id = $1', [id])).rows[0];
      if (!g) throw Problems.notFound();
      await c.query('INSERT INTO content.variants (tenant_id, workspace_id, group_id, asset_id, language) VALUES ($1, $2, $3, $4, $5)',
        [p.tenantId, g.workspace_id, id, b.asset_id, b.language]);
      await auditCustomer(c, req, p, { action: 'content.variant.added', objectType: 'variant_group', objectId: id, workspaceId: g.workspace_id,
        details: { asset_id: b.asset_id, language: b.language } });
      return this.group(c, id, p.tenantId);
    }));
  }

  /** Asks for review of every variant's latest version at once (one transaction: all or none). */
  @Post(':groupId/review-requests')
  @HttpCode(201)
  @Roles(...WRITERS)
  async review(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('groupId') id: string) {
    uuidParam('groupId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const g = (await c.query('SELECT workspace_id FROM content.variant_groups WHERE id = $1', [id])).rows[0];
      if (!g) throw Problems.notFound();
      await c.query('SET CONSTRAINTS ALL DEFERRED');
      const vs = (await c.query(`SELECT v.asset_id, v.language, (SELECT x.id FROM content.versions x WHERE x.asset_id = v.asset_id ORDER BY x.version_number DESC LIMIT 1) AS version_id
        FROM content.variants v WHERE v.group_id = $1 ORDER BY v.language`, [id])).rows;
      if (vs.length < 2) throw new ApiProblem(409, 'editorial.variants_incomplete', 'A group of variants has at least two languages');
      const out = [];
      for (const v of vs) {
        if (!v.version_id) throw new ApiProblem(409, 'editorial.variant_empty', `The ${v.language} variant has no version yet`);
        const rid = (await c.query(`INSERT INTO editorial.review_requests (tenant_id, workspace_id, version_id) VALUES ($1, $2, $3) RETURNING id`,
          [p.tenantId, g.workspace_id, v.version_id])).rows[0].id;
        out.push({ asset_id: v.asset_id, language: v.language, version_id: v.version_id, review_request_id: rid });
      }
      await c.query('SET CONSTRAINTS ALL IMMEDIATE');
      await auditCustomer(c, req, p, { action: 'content.variants.review_requested', objectType: 'variant_group', objectId: id, workspaceId: g.workspace_id,
        details: { variants: out.length, languages: out.map((o) => o.language) } });
      return { group_id: id, review_requests: out };
    }));
  }

  private async group(c: PoolClient, id: string, tenantId: string) {
    const g = (await c.query('SELECT id, workspace_id, name, created_by, created_at FROM content.variant_groups WHERE id = $1', [id])).rows[0];
    if (!g) throw Problems.notFound();
    const variants = (await c.query(`SELECT v.asset_id, v.language, a.status, a.content_type,
        (SELECT row_to_json(x) FROM (SELECT y.id, y.version_number, y.title, y.content_sha256 FROM content.versions y WHERE y.asset_id = v.asset_id
          ORDER BY y.version_number DESC LIMIT 1) x) AS latest_version
      FROM content.variants v JOIN content.assets a ON a.id = v.asset_id WHERE v.group_id = $1 ORDER BY v.language`, [id])).rows;
    const languages: string[] = (await c.query('SELECT content.tenant_languages($1) AS l', [tenantId])).rows[0].l ?? [];
    return { ...g, variants, missing_languages: languages.filter((l) => !variants.some((v) => v.language === l)) };
  }
}
