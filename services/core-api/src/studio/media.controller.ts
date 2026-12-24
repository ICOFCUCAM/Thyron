import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Public, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { envelope } from '../http/envelope';
import { pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { EVIDENCE_STORE, EvidenceStoreError, readObject, readUpload, recordStoredObject, type EvidenceStore } from '../intelligence/evidence-store';
import { auditCustomer } from '../organisation/customer-actions';
import { ctxOf, READERS, uuidParam, WRITERS } from './common';
import { parseCaptions, pdfIsPassive, sniff, verifyDelivery } from './media';

const tagList = z.string().max(1000).transform((s) => s.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean))
  .refine((t) => t.length <= 30 && t.every((x) => x.length <= 50 && !/[\n]/.test(x)), 'at most 30 tags of 50 characters');
const UploadQuery = z.strictObject({
  workspace_id: z.guid(), title: z.string().trim().min(1).max(300), alt_text: z.string().trim().min(1).max(1000).optional(),
  rights_holder: z.string().trim().min(1).max(300), licence: z.string().trim().min(1).max(300), rights_expires_at: z.iso.datetime({ offset: true }).optional(),
  tags: tagList.optional(), contains_personal_data: z.enum(['true', 'false']).optional(),
  ai_generated: z.enum(['true', 'false']).optional(), disclosure_label: z.string().trim().min(5).max(200).optional(),
});
const MediaPatch = z.strictObject({
  title: z.string().trim().min(1).max(300).optional(), alt_text: z.string().trim().min(1).max(1000).optional(),
  tags: z.array(z.string().trim().toLowerCase().min(1).max(50)).max(30).optional(), rights_holder: z.string().trim().min(1).max(300).optional(),
  licence: z.string().trim().min(1).max(300).optional(), rights_expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
  contains_personal_data: z.boolean().optional(),
}).refine((b) => Object.keys(b).length > 0, { message: 'change at least one field' });
const Retire = z.strictObject({ reason: z.string().trim().min(5).max(500) });
const CaptionQuery = z.strictObject({ language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/), kind: z.enum(['captions', 'subtitles']).default('captions') });
const CAPTION_MAX = 2 * 1024 * 1024;

const MEDIA = `m.id, m.workspace_id, m.media_type, m.mime_type, m.title, m.alt_text, m.tags, m.rights_holder, m.licence, m.rights_expires_at, m.size_bytes,
  m.width, m.height, m.duration_ms, m.status, m.rejection_reason, m.retired_reason, m.content_sha256, m.contains_personal_data, m.ai_generated,
  m.disclosure_label, m.uploaded_by, m.created_at, m.updated_at,
  (m.rights_expires_at IS NOT NULL AND m.rights_expires_at <= now()) AS rights_expired,
  (SELECT COALESCE(json_agg(json_build_object('target', r.target, 'mime_type', r.mime_type, 'width', r.width, 'height', r.height, 'size_bytes', r.size_bytes)
     ORDER BY r.target), '[]') FROM content.media_renditions r WHERE r.media_id = m.id) AS renditions,
  (SELECT COALESCE(json_agg(json_build_object('id', k.id, 'language', k.language, 'kind', k.kind, 'cue_count', k.cue_count) ORDER BY k.language), '[]')
     FROM content.media_captions k WHERE k.media_id = m.id) AS captions`;

/** Response headers for a stored file: its sniffed type, never sniffed again by the browser, never run. */
function fileHeaders(res: Response, mime: string, bytes: number) {
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Length', String(bytes));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Cache-Control', 'private, max-age=300');
}

/**
 * The media library (M21; review items 153–156): tagged files with their
 * rights holder, licence and rights expiry, alternative text required for
 * images and videos, captions and subtitles, and per-platform renditions made
 * by the media worker. Files live in the tenant's own object store, in its
 * data region; a file is accepted only after its bytes are sniffed (see
 * media.ts) and never executed.
 */
@Controller('api/v1/media')
export class MediaController {
  constructor(private readonly db: DbService, @Inject(EVIDENCE_STORE) private readonly store: EvidenceStore,
              @Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  @Get()
  @Roles(...READERS)
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const tag = q.tag === undefined ? null : String(q.tag).trim().toLowerCase().slice(0, 50);
    const kind = q.media_type === undefined ? null : String(q.media_type);
    if (kind !== null && !['image', 'video', 'document'].includes(kind)) throw Problems.validation([{ field: '/media_type', message: 'is image, video or document' }]);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['processing', 'ready', 'rejected', 'retired'].includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a media status' }]);
    const text = q.q === undefined ? null : String(q.q).slice(0, 200);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${MEDIA} FROM content.media_assets m WHERE ($1::uuid IS NULL OR m.id > $1::uuid) AND ($2::text IS NULL OR $2 = ANY (m.tags))
          AND ($3::text IS NULL OR m.media_type = $3) AND ($4::text IS NULL OR m.status = $4)
          AND ($5::text IS NULL OR m.title ILIKE '%' || $5 || '%' OR m.alt_text ILIKE '%' || $5 || '%') AND m.mime_type IS NOT NULL
        ORDER BY m.id LIMIT $6`, [after, tag, kind, status, text, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get(':mediaId')
  @Roles(...READERS)
  async get(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('mediaId') id: string) {
    uuidParam('mediaId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => this.one(c, id)));
  }

  /** An upload: the file as application/octet-stream, its description in the query string. */
  @Post()
  @HttpCode(201)
  @Roles(...WRITERS)
  async upload(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const m = parseBody(UploadQuery, q);
    const bytes = await readUpload(req, this.cfg.MEDIA_MAX_BYTES).catch((e) => {
      if (e instanceof ApiProblem && e.getStatus() === 413) throw new ApiProblem(413, 'media.too_large', 'The file is too large', `at most ${this.cfg.MEDIA_MAX_BYTES} bytes`);
      if (e instanceof ApiProblem && e.getStatus() === 415) throw new ApiProblem(415, 'request.unsupported_media_type', 'Send the file as application/octet-stream');
      throw e;
    });
    const s = sniff(bytes);
    if (!s) throw new ApiProblem(415, 'media.type_not_accepted', 'This kind of file is not accepted', 'JPEG, PNG, WebP, MP4, WebM or PDF, recognised from the file itself.');
    if (s.kind === 'document' && !pdfIsPassive(bytes)) throw new ApiProblem(422, 'media.active_content', 'The PDF contains active content', 'PDFs with scripts, actions or embedded files are refused.');
    if (s.kind !== 'document' && m.alt_text === undefined) throw Problems.validation([{ field: '/alt_text', message: 'is required for images and videos' }]);
    if (m.ai_generated === 'true' && m.disclosure_label === undefined) throw Problems.validation([{ field: '/disclosure_label', message: 'is required for AI-generated media' }]);
    let obj;
    try {
      obj = await this.store.put(p.tenantId, bytes, { purpose: 'media' });
    } catch (e) {
      if (e instanceof EvidenceStoreError) throw new ApiProblem(503, 'media.store_unavailable', 'The media store is not available', 'Media need MEDIA_RETENTION_DAYS on this deployment.');
      throw e;
    }
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const dup = (await c.query(`SELECT id FROM content.media_assets WHERE workspace_id = $1 AND content_sha256 = $2 AND status <> 'retired'`, [m.workspace_id, obj.sha256])).rows[0];
      if (dup) throw new ApiProblem(409, 'media.duplicate', 'This file is already in the library', `media ${dup.id}`);
      await recordStoredObject(c, p.tenantId, this.store.backend, 'media', obj);
      const id = (await c.query(`INSERT INTO content.media_assets (tenant_id, workspace_id, storage_key, media_type, content_sha256, ai_generated, disclosure_label,
          title, alt_text, tags, rights_holder, licence, rights_expires_at, mime_type, size_bytes, storage_backend, contains_personal_data)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING id`,
        [p.tenantId, m.workspace_id, obj.ref, s.kind, obj.sha256, m.ai_generated === 'true', m.disclosure_label ?? null, m.title, m.alt_text ?? null,
          m.tags ?? [], m.rights_holder, m.licence, m.rights_expires_at ?? null, s.mime, bytes.length, this.store.backend,
          m.contains_personal_data === 'true'])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'content.media.uploaded', objectType: 'media_asset', objectId: id, workspaceId: m.workspace_id,
        details: { media_type: s.kind, mime_type: s.mime, size_bytes: bytes.length, content_sha256: obj.sha256, contains_personal_data: m.contains_personal_data === 'true' } });
      return this.one(c, id);
    }));
  }

  @Patch(':mediaId')
  @Roles(...WRITERS)
  async update(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('mediaId') id: string, @Body() body: unknown) {
    uuidParam('mediaId', id);
    const b = parseBody(MediaPatch, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await this.one(c, id);
      const sets: string[] = []; const vals: unknown[] = [id];
      for (const [k, v] of Object.entries(b)) { vals.push(v); sets.push(`${k} = $${vals.length}`); }
      await c.query(`UPDATE content.media_assets SET ${sets.join(', ')} WHERE id = $1`, vals);
      await auditCustomer(c, req, p, { action: 'content.media.described', objectType: 'media_asset', objectId: id, workspaceId: cur.workspace_id,
        details: { fields: Object.keys(b) } });
      return this.one(c, id);
    }));
  }

  @Post(':mediaId/retire')
  @HttpCode(200)
  @Roles(...WRITERS)
  async retire(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('mediaId') id: string, @Body() body: unknown) {
    uuidParam('mediaId', id);
    const b = parseBody(Retire, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await this.one(c, id);
      await c.query(`UPDATE content.media_assets SET status = 'retired', retired_reason = $2 WHERE id = $1`, [id, b.reason]);
      await auditCustomer(c, req, p, { action: 'content.media.retired', objectType: 'media_asset', objectId: id, workspaceId: cur.workspace_id, details: { reason: b.reason } });
      return this.one(c, id);
    }));
  }

  /** The file (or a rendition) for people signed in: the app shows it from here. */
  @Get(':mediaId/file')
  @Roles(...READERS)
  async file(@Res() res: Response, @CurrentPrincipal() p: Principal, @Param('mediaId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('mediaId', id);
    const target = q.rendition === undefined ? null : String(q.rendition);
    if (target !== null && !/^[a-z][a-z0-9_]{1,40}$/.test(target)) throw Problems.validation([{ field: '/rendition', message: 'is not a rendition' }]);
    const f = await this.db.withContext(ctxOf(p), async (c) => {
      const m = await this.one(c, id);
      if (target === null) return { ref: m.storage_key as string, mime: m.mime_type as string };
      const r = (await c.query('SELECT storage_key, mime_type FROM content.media_renditions WHERE media_id = $1 AND target = $2', [id, target])).rows[0];
      if (!r) throw Problems.notFound();
      return { ref: r.storage_key as string, mime: r.mime_type as string };
    });
    const { bytes } = await readObject(this.store, p.tenantId, f.ref);
    if (!bytes) throw Problems.notFound();
    fileHeaders(res, f.mime, bytes.length);
    res.status(200).end(bytes);
  }

  /** Captions or subtitles of a video (WebVTT or SubRip), cleaned to WebVTT; one file per language and kind. */
  @Post(':mediaId/captions')
  @HttpCode(201)
  @Roles(...WRITERS)
  async addCaptions(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('mediaId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('mediaId', id);
    const b = parseBody(CaptionQuery, q);
    const raw = await readUpload(req, CAPTION_MAX);
    const parsed = parseCaptions(raw);
    if ('error' in parsed) throw Problems.validation([{ field: '/captions', message: parsed.error }]);
    const bytes = Buffer.from(parsed.vtt, 'utf8');
    const obj = await this.store.put(p.tenantId, bytes, { purpose: 'media' });
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const m = await this.one(c, id);
      await recordStoredObject(c, p.tenantId, this.store.backend, 'media', obj);
      const row = (await c.query(`INSERT INTO content.media_captions (tenant_id, workspace_id, media_id, language, kind, cue_count, size_bytes, storage_key, content_sha256)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, media_id, language, kind, format, cue_count, size_bytes, content_sha256, created_by, created_at`,
        [p.tenantId, m.workspace_id, id, b.language, b.kind, parsed.cues, bytes.length, obj.ref, obj.sha256])).rows[0];
      await auditCustomer(c, req, p, { action: 'content.media.captions_added', objectType: 'media_asset', objectId: id, workspaceId: m.workspace_id,
        details: { language: b.language, kind: b.kind, cue_count: parsed.cues } });
      return row;
    }));
  }

  @Get(':mediaId/captions/:captionId/file')
  @Roles(...READERS)
  async captionFile(@Res() res: Response, @CurrentPrincipal() p: Principal, @Param('mediaId') id: string, @Param('captionId') cid: string) {
    uuidParam('mediaId', id);
    uuidParam('captionId', cid);
    const ref = await this.db.withContext(ctxOf(p), async (c) => {
      const r = (await c.query('SELECT storage_key FROM content.media_captions WHERE id = $1 AND media_id = $2', [cid, id])).rows[0];
      if (!r) throw Problems.notFound();
      return r.storage_key as string;
    });
    const { bytes } = await readObject(this.store, p.tenantId, ref);
    if (!bytes) throw Problems.notFound();
    fileHeaders(res, 'text/vtt; charset=utf-8', bytes.length);
    res.status(200).end(bytes);
  }

  private async one(c: PoolClient, id: string) {
    const r = await c.query(`SELECT ${MEDIA}, m.storage_key FROM content.media_assets m WHERE m.id = $1 AND m.mime_type IS NOT NULL`, [id]);
    if (r.rowCount === 0) throw Problems.notFound();
    return r.rows[0];
  }
}

/**
 * Signed, expiring addresses through which a platform fetches a version's
 * media at publication (outside /api/v1: the platform has no THYRON token).
 * The signature (HMAC with the deployment's MEDIA_DELIVERY_SIGNING_KEY)
 * names the tenant, the object and its type; nothing else is reachable.
 */
@Controller('media-delivery')
export class MediaDeliveryController {
  constructor(@Inject(EVIDENCE_STORE) private readonly store: EvidenceStore, @Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  @Get(':token')
  @Public()
  async deliver(@Res() res: Response, @Param('token') token: string) {
    const key = this.cfg.MEDIA_DELIVERY_SIGNING_KEY;
    const claim = key ? verifyDelivery(key, token, Math.floor(Date.now() / 1000)) : null;
    if (!claim || !/^(image\/jpeg|video\/mp4|image\/png|image\/webp|video\/webm)$/.test(claim.mime)) throw Problems.notFound();
    const { bytes } = await readObject(this.store, claim.tenant, claim.ref).catch(() => ({ bytes: null }));
    if (!bytes) throw Problems.notFound();
    fileHeaders(res, claim.mime, bytes.length);
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).end(bytes);
  }
}
