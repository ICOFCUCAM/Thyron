import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CONNECTORS, type ConnectorRegistry } from '../accounts/connectors';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService } from '../db/db.service';
import { insertVersion, versionEvent } from '../content/content.controller';
import { envelope } from '../http/envelope';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { PublishingRunner } from '../publishing/runner';
import { COMPACT_AFTER, checkUpdate, docFrom, mergeState, readDocument, seedUpdate } from './collab';
import { assetWorkspace, ctxOf, idempotencyKey, latestVersion, OPERATORS, READERS, uuidParam, versionOfAsset, WRITERS } from './common';
import { DocumentSchema, claimsOf, fromPlain, normalise, type ContentDocument } from './document';
import { previewFor, type PreviewMedia } from './previews';
import { checkStyle, StyleRules } from './style';

const lang = z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/, 'must be a language tag such as en or fr-CA');
const clientId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'must be 8-64 letters, digits, - or _');
const b64 = z.string().max(400_000).regex(/^[A-Za-z0-9+/]*={0,2}$/, 'must be base64');
const UpdateIn = z.strictObject({ client_id: clientId, update: b64 });
const PresenceIn = z.strictObject({ client_id: clientId,
  cursor: z.strictObject({ block_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), offset: z.number().int().min(0).max(1_000_000) }).optional() });
const SaveIn = z.strictObject({
  title: z.string().trim().min(1).max(500).optional(), language: lang, ai_generated: z.boolean().default(false), ai_task_id: z.guid().optional(),
  disclosure_label: z.string().trim().min(5).max(200).optional(), template_id: z.guid().optional(),
  /** The update sequence the person saw when saving: the saved version is the draft up to there (later changes stay in the draft). */
  seq: z.number().int().min(0).optional(),
}).refine((v) => !(v.ai_generated || v.ai_task_id) || v.disclosure_label !== undefined, { path: ['disclosure_label'], message: 'is required for AI-assisted text' });
const Anchor = z.strictObject({ block_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), start: z.number().int().min(0).max(1_000_000),
  end: z.number().int().min(0).max(1_000_000), quote: z.string().max(1000) }).refine((a) => a.end >= a.start, { path: ['end'], message: 'is before start' });
const CommentIn = z.strictObject({
  kind: z.enum(['comment', 'suggestion']).default('comment'), version_id: z.guid().optional(), parent_id: z.guid().optional(), anchor: Anchor.optional(),
  body: z.string().trim().min(1).max(4000), suggested_text: z.string().max(20000).optional(),
}).refine((c) => c.kind === 'comment' || (c.anchor !== undefined && c.suggested_text !== undefined), { path: ['suggested_text'], message: 'a suggestion replaces anchored text' });
const CommentDecision = z.strictObject({ status: z.enum(['resolved', 'accepted', 'rejected']), resolution_note: z.string().trim().min(1).max(2000).optional() });
const ClaimSourceIn = z.strictObject({ version_id: z.guid(), source_id: z.guid() });
const VersionRef = z.strictObject({ version_id: z.guid().optional() });
const Republish = z.strictObject({
  account_ids: z.array(z.guid()).min(1).max(50).refine((a) => new Set(a).size === a.length, 'must not repeat an account').optional(),
  take_down_earlier: z.boolean().default(true),
});

const COMMENT = `c.id, c.asset_id, c.version_id, c.parent_id, c.kind, c.anchor, c.body, c.suggested_text, c.status, c.created_by, c.created_at,
  c.resolved_by, c.resolved_at, c.resolution_note, (SELECT u.display_name FROM identity.users u WHERE u.id = c.created_by) AS author_name`;
const PRESENCE_SECONDS = 60;

const fromB64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
const toB64 = (u: Uint8Array) => Buffer.from(u).toString('base64');

/** The document a draft starts from: the latest version's (or its text, for versions written before structured documents). */
function startingDocument(v: { document: ContentDocument | null; body: string | null } | null): ContentDocument {
  if (!v) return { type: 'doc', schema: 1, blocks: [{ id: 'p1', type: 'paragraph', text: [] }] };
  return v.document ?? fromPlain(v.body ?? '');
}

/**
 * The working draft and co-editing (M21; review item 151): see collab.ts for
 * the design. Every replica serves the draft from PostgreSQL, so co-editing
 * works through any proxy without sticky sessions; a client polls for the
 * updates after the last sequence number it has.
 */
@Controller('api/v1/content/:contentId/draft')
export class DraftController {
  constructor(private readonly db: DbService) {}

  @Get()
  @Roles(...READERS)
  async get(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('contentId', id);
    const after = q.after === undefined ? null : Number(q.after);
    if (after !== null && (!Number.isInteger(after) || after < 0)) throw Problems.validation([{ field: '/after', message: 'must be a sequence number' }]);
    const writer = p.roles.some((r) => WRITERS.includes(r));
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const a = await assetWorkspace(c, id);
      const presence = await this.presence(c, id);
      const snap = (await c.query('SELECT state, state_seq FROM content.drafts WHERE asset_id = $1', [id])).rows[0] ?? null;
      if (after !== null) {
        if (snap && after < Number(snap.state_seq)) return { reset: true, seq: Number(snap.state_seq), updates: [], presence };
        const ups = (await c.query(`SELECT seq, update_data, client_id, author_id FROM content.draft_updates WHERE asset_id = $1 AND seq > $2 ORDER BY seq LIMIT 500`,
          [id, after])).rows;
        return { reset: false, seq: ups.length ? Number(ups[ups.length - 1].seq) : after,
          updates: ups.map((u) => ({ seq: Number(u.seq), update: toB64(u.update_data), client_id: u.client_id, author_id: u.author_id })), presence };
      }
      let { state, seq } = await this.state(c, id, snap);
      if (seq === 0 && !snap && writer && a.status === 'draft') {
        // The first person to open the draft seeds it from the latest version; the lock makes it once.
        await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('draft:' || $1::text, 0))`, [id]);
        const again = await this.state(c, id, null);
        if (again.seq === 0) {
          const v = await latestVersion(c, id);
          await c.query(`INSERT INTO content.draft_updates (tenant_id, workspace_id, asset_id, update_data, client_id) VALUES ($1, $2, $3, $4, 'seed-from-version')`,
            [p.tenantId, a.workspace_id, id, Buffer.from(seedUpdate(startingDocument(v)))]);
        }
        ({ state, seq } = await this.state(c, id, null));
      } else if (seq === 0 && !snap) {
        // Someone who does not edit sees the latest version, without writing a draft.
        state = seedUpdate(startingDocument(await latestVersion(c, id)));
      }
      return { reset: false, seq, state: toB64(state), document: readDocument(docFrom(state)), status: a.status, presence };
    }));
  }

  @Post('updates')
  @HttpCode(201)
  @Roles(...WRITERS)
  async update(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Body() body: unknown) {
    uuidParam('contentId', id);
    const b = parseBody(UpdateIn, body);
    const update = fromB64(b.update);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const a = await assetWorkspace(c, id);
      const { state } = await this.state(c, id, null);
      const ok = checkUpdate(state, update);
      if (!ok.ok) throw Problems.validation([{ field: '/update', message: ok.reason }]);
      const seq = Number((await c.query(`INSERT INTO content.draft_updates (tenant_id, workspace_id, asset_id, update_data, client_id) VALUES ($1, $2, $3, $4, $5) RETURNING seq`,
        [p.tenantId, a.workspace_id, id, Buffer.from(update), b.client_id])).rows[0].seq);
      const pending = Number((await c.query('SELECT count(*) AS n FROM content.draft_updates WHERE asset_id = $1', [id])).rows[0].n);
      if (pending > COMPACT_AFTER) {
        const merged = await this.state(c, id, null);
        await c.query('SELECT content.compact_draft($1, $2, $3)', [id, merged.seq, Buffer.from(merged.state)]);
      }
      return { seq };
    }));
  }

  @Put('presence')
  @Roles(...WRITERS)
  async heartbeat(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Body() body: unknown) {
    uuidParam('contentId', id);
    const b = parseBody(PresenceIn, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const a = await assetWorkspace(c, id);
      await c.query(`INSERT INTO content.draft_presence (asset_id, user_id, tenant_id, workspace_id, client_id, cursor) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (asset_id, user_id, client_id) DO UPDATE SET cursor = EXCLUDED.cursor, seen_at = now()`,
        [id, p.userId, p.tenantId, a.workspace_id, b.client_id, b.cursor ? JSON.stringify(b.cursor) : null]);
      return this.presence(c, id);
    }));
  }

  /** Saves the draft as a new, immutable version (the only way a draft is ever approved). */
  @Post('versions')
  @Roles(...WRITERS)
  async save(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Body() body: unknown) {
    uuidParam('contentId', id);
    const b = parseBody(SaveIn, body);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const a = await assetWorkspace(c, id);
      const { state } = await this.state(c, id, null, b.seq);
      const parsed = DocumentSchema.safeParse(readDocument(docFrom(state)));
      if (!parsed.success) {
        throw Problems.validation(parsed.error.issues.map((i) => ({ field: '/document/' + i.path.join('/'), message: i.message, code: i.code })));
      }
      const v = await insertVersion(c, p, id, a.workspace_id, { ...b, document: normalise(parsed.data) });
      await auditCustomer(c, req, p, { action: 'content.version.created', objectType: 'content_version', objectId: v.id, workspaceId: a.workspace_id,
        details: { asset_id: id, version: v.version_number, from_draft: true, ai_generated: v.ai_generated, template_id: v.template_id },
        event: { type: 'content.version.created', aggregateId: id, payload: versionEvent(v) } });
      return v;
    });
    res.status(201).setHeader('Location', `/api/v1/content/${id}/versions`);
    return envelope(req, row);
  }

  /** The draft's state: the snapshot and every update after it (up to `upto`, when given). */
  private async state(c: PoolClient, id: string, snap: { state: Buffer; state_seq: string } | null, upto?: number) {
    const s = snap ?? (await c.query('SELECT state, state_seq FROM content.drafts WHERE asset_id = $1', [id])).rows[0] ?? null;
    const ups = (await c.query(`SELECT seq, update_data FROM content.draft_updates WHERE asset_id = $1 AND ($2::bigint IS NULL OR seq <= $2) ORDER BY seq`,
      [id, upto ?? null])).rows;
    const state = mergeState(s ? new Uint8Array(s.state) : null, ups.map((u) => new Uint8Array(u.update_data)));
    const seq = ups.length ? Number(ups[ups.length - 1].seq) : s ? Number(s.state_seq) : 0;
    return { state, seq };
  }

  private async presence(c: PoolClient, id: string) {
    return (await c.query(`SELECT pr.user_id, u.display_name, pr.client_id, pr.cursor, pr.seen_at FROM content.draft_presence pr
        JOIN identity.users u ON u.id = pr.user_id
       WHERE pr.asset_id = $1 AND pr.seen_at > now() - make_interval(secs => $2) ORDER BY pr.seen_at DESC LIMIT 50`, [id, PRESENCE_SECONDS])).rows;
  }
}

/** Comments and suggestions anchored to text (review item 151): all are resolved before a review can be asked for (the database checks it). */
@Controller('api/v1/content/:contentId/comments')
export class CommentsController {
  constructor(private readonly db: DbService) {}

  @Get()
  @Roles(...READERS)
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('contentId', id);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['open', 'resolved', 'accepted', 'rejected'].includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a comment status' }]);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await assetWorkspace(c, id);
      return (await c.query(`SELECT ${COMMENT} FROM content.comments c WHERE c.asset_id = $1 AND ($2::text IS NULL OR c.status = $2)
        ORDER BY c.created_at, c.id LIMIT 1000`, [id, status])).rows;
    }));
  }

  @Post()
  @Roles(...WRITERS)
  async create(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Body() body: unknown) {
    uuidParam('contentId', id);
    const b = parseBody(CommentIn, body);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const a = await assetWorkspace(c, id);
      const cid = (await c.query(`INSERT INTO content.comments (tenant_id, workspace_id, asset_id, version_id, parent_id, kind, anchor, body, suggested_text)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [p.tenantId, a.workspace_id, id, b.version_id ?? null, b.parent_id ?? null, b.kind, b.anchor ? JSON.stringify(b.anchor) : null, b.body, b.suggested_text ?? null])).rows[0].id;
      await auditCustomer(c, req, p, { action: `content.${b.kind}.added`, objectType: 'content_comment', objectId: cid, workspaceId: a.workspace_id,
        details: { asset_id: id, kind: b.kind, reply: b.parent_id !== undefined } });
      return (await c.query(`SELECT ${COMMENT} FROM content.comments c WHERE c.id = $1`, [cid])).rows[0];
    });
    res.status(201);
    return envelope(req, row);
  }

  @Patch(':commentId')
  @Roles(...WRITERS)
  async decide(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Param('commentId') cid: string, @Body() body: unknown) {
    uuidParam('contentId', id);
    uuidParam('commentId', cid);
    const b = parseBody(CommentDecision, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = await c.query(`UPDATE content.comments SET status = $3, resolution_note = $4 WHERE id = $1 AND asset_id = $2 RETURNING workspace_id, kind`,
        [cid, id, b.status, b.resolution_note ?? null]);
      if (r.rowCount === 0) throw Problems.notFound();
      await auditCustomer(c, req, p, { action: `content.${r.rows[0].kind}.${b.status}`, objectType: 'content_comment', objectId: cid, workspaceId: r.rows[0].workspace_id,
        details: { asset_id: id, status: b.status } });
      return (await c.query(`SELECT ${COMMENT} FROM content.comments c WHERE c.id = $1`, [cid])).rows[0];
    }));
  }
}

/**
 * Claims and sources, previews, the style check, results at the platforms
 * and corrections published everywhere at once (review items 152, 160–161,
 * 169).
 */
@Controller('api/v1/content/:contentId')
export class StudioController {
  constructor(private readonly db: DbService, @Inject(CONNECTORS) private readonly connectors: ConnectorRegistry, private readonly runner: PublishingRunner) {}

  /** Every claim the version marks, with the sources linked to it; a claim without a source blocks review and approval. */
  @Get('claims')
  @Roles(...READERS)
  async claims(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('contentId', id);
    const { version_id } = parseBody(VersionRef, q.version_id === undefined ? {} : { version_id: q.version_id });
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await assetWorkspace(c, id);
      const v = version_id ? await versionOfAsset(c, id, version_id) : await latestVersion(c, id);
      if (!v) return { version_id: null, claims: [] };
      const links = (await c.query(`SELECT cs.claim_id, s.id AS source_id, s.source_title, s.source_url, s.verification_status FROM content.claim_sources cs
        JOIN content.sources s ON s.id = cs.source_id WHERE cs.version_id = $1 ORDER BY cs.created_at`, [v.id])).rows;
      const claims = v.document ? claimsOf(v.document) : [];
      return { version_id: v.id, claims: claims.map((cl) => ({ ...cl, sources: links.filter((l) => l.claim_id === cl.claim_id).map(({ claim_id: _c, ...s }) => s) })) };
    }));
  }

  @Post('claims/:claimId/sources')
  @HttpCode(201)
  @Roles(...WRITERS)
  async linkClaim(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Param('claimId') claim: string, @Body() body: unknown) {
    uuidParam('contentId', id);
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(claim)) throw Problems.validation([{ field: 'claimId', message: 'is not a claim id' }]);
    const b = parseBody(ClaimSourceIn, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const a = await assetWorkspace(c, id);
      await versionOfAsset(c, id, b.version_id);
      const r = (await c.query(`INSERT INTO content.claim_sources (tenant_id, workspace_id, version_id, claim_id, source_id) VALUES ($1, $2, $3, $4, $5)
        RETURNING id, version_id, claim_id, source_id, linked_by, created_at`, [p.tenantId, a.workspace_id, b.version_id, claim, b.source_id])).rows[0];
      await auditCustomer(c, req, p, { action: 'content.claim.sourced', objectType: 'content_version', objectId: b.version_id, workspaceId: a.workspace_id,
        details: { asset_id: id, claim_id: claim, source_id: b.source_id } });
      return r;
    }));
  }

  @Delete('claims/:claimId/sources/:sourceId')
  @HttpCode(204)
  @Roles(...WRITERS)
  async unlinkClaim(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Param('claimId') claim: string,
                    @Param('sourceId') sid: string, @Query() q: Record<string, unknown>) {
    uuidParam('contentId', id);
    uuidParam('sourceId', sid);
    const { version_id } = parseBody(z.strictObject({ version_id: z.guid() }), { version_id: q.version_id });
    await this.db.withContext(ctxOf(p), async (c) => {
      const a = await assetWorkspace(c, id);
      await versionOfAsset(c, id, version_id);
      const r = await c.query('DELETE FROM content.claim_sources WHERE version_id = $1 AND claim_id = $2 AND source_id = $3', [version_id, claim, sid]);
      if (r.rowCount === 0) throw Problems.notFound();
      await auditCustomer(c, req, p, { action: 'content.claim.unsourced', objectType: 'content_version', objectId: version_id, workspaceId: a.workspace_id,
        details: { asset_id: id, claim_id: claim, source_id: sid } });
    });
  }

  /** How the version would look on each official account of the workspace, on a phone and a desktop (nothing is sent). */
  @Get('previews')
  @Roles(...READERS)
  async previews(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('contentId', id);
    const { version_id } = parseBody(VersionRef, q.version_id === undefined ? {} : { version_id: q.version_id });
    const campaignId = q.campaign_id === undefined ? null : uuidParam('/campaign_id', String(q.campaign_id));
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const a = await assetWorkspace(c, id);
      const v = version_id ? await versionOfAsset(c, id, version_id) : await latestVersion(c, id);
      if (!v) throw Problems.notFound();
      const media: PreviewMedia[] = (await c.query(`SELECT m.id AS media_id, m.media_type AS kind, vm.alt_text AS alt FROM content.version_media vm
        JOIN content.media_assets m ON m.id = vm.media_id WHERE vm.version_id = $1 ORDER BY vm.position`, [v.id])).rows;
      const campaign = campaignId ? (await c.query('SELECT attribution_statement, paid_advertising, sponsor_disclosure FROM publishing.campaigns WHERE id = $1', [campaignId])).rows[0] ?? null : null;
      const accounts = (await c.query(`SELECT s.id, p.code AS platform_code, s.account_name AS display_name, s.connection_status FROM accounts.social_accounts s
        JOIN global.platforms p ON p.id = s.platform_id WHERE s.workspace_id = $1 AND s.connection_status <> 'revoked' ORDER BY p.code, s.account_name`, [a.workspace_id])).rows;
      return { version_id: v.id, previews: accounts.map((acc) => {
        let capabilities = null;
        try { capabilities = this.connectors.get(acc.platform_code).publishing; } catch { capabilities = null; }
        return previewFor({ account: acc, version: v, media, campaign, capabilities });
      }) };
    }));
  }

  /** Runs the institution's style guide over a version (deterministic; no AI) and records the result. */
  @Post('style-checks')
  @HttpCode(201)
  @Roles(...WRITERS)
  async styleCheck(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Body() body: unknown) {
    uuidParam('contentId', id);
    const b = parseBody(VersionRef, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const a = await assetWorkspace(c, id);
      const v = b.version_id ? await versionOfAsset(c, id, b.version_id) : await latestVersion(c, id);
      if (!v) throw Problems.notFound();
      const guide = (await c.query(`SELECT id, revision, name, rules FROM content.style_guides WHERE workspace_id = $1 ORDER BY revision DESC LIMIT 1`, [a.workspace_id])).rows[0];
      if (!guide) throw new ApiProblem(409, 'studio.no_style_guide', 'The workspace has no style guide', 'An editorial manager adds the institution\'s style guide first.');
      const rules = StyleRules.parse(guide.rules);
      const result = checkStyle(v.document ?? fromPlain(v.body ?? ''), v.language, rules);
      const row = (await c.query(`INSERT INTO content.style_checks (tenant_id, workspace_id, version_id, style_guide_id, result, error_count, warning_count)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, version_id, style_guide_id, error_count, warning_count, checked_by, created_at`,
        [p.tenantId, a.workspace_id, v.id, guide.id, JSON.stringify(result), result.errors, result.warnings])).rows[0];
      return { ...row, style_guide: { id: guide.id, revision: guide.revision, name: guide.name }, issues: result.issues, metrics: result.metrics };
    }));
  }

  @Get('style-checks')
  @Roles(...READERS)
  async styleChecks(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string) {
    uuidParam('contentId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await assetWorkspace(c, id);
      return (await c.query(`SELECT k.id, k.version_id, k.style_guide_id, k.error_count, k.warning_count, k.checked_by, k.created_at,
          k.result->'issues' AS issues, k.result->'metrics' AS metrics
        FROM content.style_checks k JOIN content.versions v ON v.id = k.version_id WHERE v.asset_id = $1 ORDER BY k.created_at DESC LIMIT 50`, [id])).rows;
    }));
  }

  /** Per account: what was published, and where each post stands (taken down, removal pending or failed). */
  @Get('platform-results')
  @Roles(...READERS)
  async platformResults(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string) {
    uuidParam('contentId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await assetWorkspace(c, id);
      return (await c.query(`SELECT j.id AS job_id, j.account_id, p.code AS platform_code, s.account_name AS display_name, j.version_id, v.version_number, j.status AS job_status,
          j.last_error, j.correction_id, j.created_at, r.id AS receipt_id, r.external_post_id, r.external_url, r.published_at, r.takedown_status, r.takedown_error,
          r.withdrawn_at
        FROM publishing.jobs j JOIN content.versions v ON v.id = j.version_id JOIN accounts.social_accounts s ON s.id = j.account_id
        JOIN global.platforms p ON p.id = s.platform_id LEFT JOIN publishing.receipts r ON r.job_id = j.id
       WHERE v.asset_id = $1 ORDER BY j.created_at, j.id`, [id])).rows;
    }));
  }

  /**
   * Publishes an approved correction to every account where an earlier
   * version was published (or the accounts named), with the correction's
   * public notice, and marks the earlier posts for takedown where the
   * platform allows it: one action, a result per account. Retried with the
   * same Idempotency-Key it creates nothing new.
   */
  @Post('corrections/:correctionId/republish')
  @HttpCode(202)
  @Roles(...OPERATORS)
  async republish(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contentId') id: string, @Param('correctionId') cid: string, @Body() body: unknown) {
    uuidParam('contentId', id);
    uuidParam('correctionId', cid);
    const key = idempotencyKey(req.header('idempotency-key'));
    const b = parseBody(Republish, body);
    const out = await this.db.withContext(ctxOf(p), async (c) => {
      const a = await assetWorkspace(c, id);
      const corr = (await c.query(`SELECT c.id, c.status, c.closed_approval_id, ap.version_id FROM editorial.corrections c
        LEFT JOIN editorial.approvals ap ON ap.id = c.closed_approval_id WHERE c.id = $1 AND c.asset_id = $2`, [cid, id])).rows[0];
      if (!corr) throw Problems.notFound();
      if (corr.status !== 'closed') throw new ApiProblem(409, 'editorial.correction_not_closed', 'The correction is not approved yet', 'Approve the corrected version first.');
      const earlier = (await c.query(`SELECT r.id AS receipt_id, j.account_id, r.takedown_status FROM publishing.receipts r JOIN publishing.jobs j ON j.id = r.job_id
        JOIN content.versions v ON v.id = j.version_id WHERE v.asset_id = $1 AND j.version_id <> $2`, [id, corr.version_id])).rows;
      const accounts = b.account_ids ?? [...new Set(earlier.map((e) => e.account_id as string))];
      if (accounts.length === 0) throw new ApiProblem(409, 'publishing.nothing_to_correct', 'Nothing was published', 'No earlier version of this item was published; publish the corrected version as usual.');
      const results: Record<string, unknown>[] = [];
      for (const acc of accounts) {
        const r: Record<string, unknown> = { account_id: acc, job_id: null, job: 'not_created', takedowns: [] as unknown[] };
        await c.query('SAVEPOINT acc');
        try {
          const jk = `${key}:${acc}`;
          const existing = (await c.query('SELECT id FROM publishing.jobs WHERE idempotency_key = $1', [jk])).rows[0];
          if (existing) { r.job_id = existing.id; r.job = 'existing'; } else {
            r.job_id = (await c.query(`INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, correction_id)
              VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [p.tenantId, a.workspace_id, corr.version_id, acc, corr.closed_approval_id, jk, cid])).rows[0].id;
            r.job = 'queued';
          }
          await c.query('RELEASE SAVEPOINT acc');
        } catch (e) {
          await c.query('ROLLBACK TO SAVEPOINT acc');
          const err = e as { hint?: string; message?: string };
          r.job = 'refused';
          r.error = err.hint && /^[a-z_]+\.[a-z_.]+$/.test(err.hint) ? err.hint : 'publishing.refused';
        }
        if (b.take_down_earlier) {
          for (const e of earlier.filter((x) => x.account_id === acc)) {
            await c.query('SAVEPOINT td');
            try {
              const s = (await c.query('SELECT publishing.queue_correction_takedown($1, $2) AS s', [cid, e.receipt_id])).rows[0].s;
              (r.takedowns as unknown[]).push({ receipt_id: e.receipt_id, takedown_status: s });
              await c.query('RELEASE SAVEPOINT td');
            } catch (x) {
              await c.query('ROLLBACK TO SAVEPOINT td');
              const err = x as { hint?: string };
              (r.takedowns as unknown[]).push({ receipt_id: e.receipt_id, takedown_status: 'refused', error: err.hint ?? 'publishing.refused' });
            }
          }
        }
        results.push(r);
      }
      await auditCustomer(c, req, p, { action: 'content.correction.republished', objectType: 'content_asset', objectId: id, workspaceId: a.workspace_id,
        details: { correction_id: cid, version_id: corr.version_id, accounts: accounts.length, queued: results.filter((x) => x.job === 'queued').length,
          refused: results.filter((x) => x.job === 'refused').length, take_down_earlier: b.take_down_earlier } });
      return { correction_id: cid, version_id: corr.version_id, results };
    });
    this.runner.nudge();
    return envelope(req, out);
  }
}
