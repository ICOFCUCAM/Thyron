import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentStaff, Staff } from '../auth/decorators';
import type { StaffPrincipal } from '../auth/staff';
import { StaffDbService } from '../db/staff-db.service';
import { auditStaff } from '../global/staff-actions';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';

const reason = z.string().trim().min(5).max(500);
const host = z.string().trim().toLowerCase().regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/, 'must be a host name');
const SOURCE_TYPES = ['public_web', 'news_media', 'official_platform_api', 'public_social_post', 'licensed_feed', 'partner_feed'] as const;
const limits = {
  min_interval_seconds: z.number().int().min(60).max(604800),
  max_requests_per_hour: z.number().int().min(1).max(120),
  max_bytes: z.number().int().min(1024).max(52428800).nullable(),
};
const PublicSourceCreate = z.strictObject({
  code: z.string().regex(/^[a-z0-9][a-z0-9_.-]{1,62}$/, 'must be a short code (lower-case letters, digits, . _ -)'),
  name: z.string().trim().min(2).max(200),
  publisher: z.string().trim().min(2).max(200),
  source_type: z.enum(SOURCE_TYPES),
  collector_type: z.enum(['feed', 'web_page', 'platform_api']),
  endpoint_url: z.url({ protocol: /^https?$/ }).max(2000),
  allowed_hosts: z.array(host).min(1).max(10),
  platform_code: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/).nullable().optional(),
  legal_basis: z.string().trim().min(5).max(1000),
  terms_reference: z.string().trim().min(5).max(1000),
  terms_permit_automated: z.boolean(),
  terms_reviewed_on: z.iso.date(),
  language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,4}$/, 'must be a BCP 47 language tag').nullable().optional(),
  reliability: z.enum(['A', 'B', 'C', 'D', 'E', 'F']),
  credibility_baseline: z.number().int().min(1).max(6),
  min_interval_seconds: limits.min_interval_seconds,
  max_requests_per_hour: limits.max_requests_per_hour,
  max_bytes: limits.max_bytes.optional(),
  reason,
});
const PublicSourceUpdate = z.strictObject({
  name: z.string().trim().min(2).max(200).optional(),
  publisher: z.string().trim().min(2).max(200).optional(),
  endpoint_url: z.url({ protocol: /^https?$/ }).max(2000).optional(),
  allowed_hosts: z.array(host).min(1).max(10).optional(),
  legal_basis: z.string().trim().min(5).max(1000).optional(),
  terms_reference: z.string().trim().min(5).max(1000).optional(),
  terms_permit_automated: z.boolean().optional(),
  terms_reviewed_on: z.iso.date().optional(),
  language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,4}$/).nullable().optional(),
  reliability: z.enum(['A', 'B', 'C', 'D', 'E', 'F']).optional(),
  credibility_baseline: z.number().int().min(1).max(6).optional(),
  min_interval_seconds: limits.min_interval_seconds.optional(),
  max_requests_per_hour: limits.max_requests_per_hour.optional(),
  max_bytes: limits.max_bytes.optional(),
  reason,
});
const Review = z.strictObject({ decision: z.enum(['approve', 'suspend', 'resume', 'withdraw']), reason });

const UPDATABLE = ['name', 'publisher', 'endpoint_url', 'allowed_hosts', 'legal_basis', 'terms_reference', 'terms_permit_automated', 'terms_reviewed_on',
  'language', 'reliability', 'credibility_baseline', 'min_interval_seconds', 'max_requests_per_hour', 'max_bytes'] as const;
const COLUMNS = `p.id, p.environment_id, p.code, p.name, p.publisher, p.source_type, p.collector_type, p.endpoint_url, p.allowed_hosts, p.platform_code,
  p.legal_basis, p.terms_reference, p.terms_permit_automated, to_char(p.terms_reviewed_on, 'YYYY-MM-DD') AS terms_reviewed_on, p.language, p.reliability,
  p.credibility_baseline, p.min_interval_seconds, p.max_requests_per_hour, p.max_bytes, p.status, p.status_reason, p.created_by, p.approved_by, p.approved_at,
  p.created_at, p.updated_at`;
const READERS = ['platform_super_admin', 'platform_operator', 'national_admin'];
const EDITORS = ['platform_super_admin', 'national_admin'];
const STATUS = ['draft', 'approved', 'suspended', 'withdrawn'];

function uuidParam(name: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field: name, message: 'must be a UUID' }]);
  return v;
}

/**
 * The national registry of public sources (migration 0034; specification
 * 19 §2 step 1, §14). Each national environment lists the public sources
 * that may be collected automatically there, with the legal basis, the
 * terms of use and their review, the collection method, the hosts and the
 * rate limits. A national administrator (or a super administrator) drafts
 * an entry; a THYRON super administrator who did not draft it approves it,
 * and the database refuses approval where the terms do not permit
 * automated collection. A reviewed entry is never edited (a change is a new
 * entry), only made stricter, suspended (by its national administrator too,
 * at once) or withdrawn. Every change is audited in the platform chain and
 * announced.
 */
@Controller('api/v1/national/environments/:environmentId/public-sources')
export class PublicSourcesController {
  constructor(private readonly db: StaffDbService) {}

  @Get()
  @Staff(...READERS)
  async list(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') env: string, @Query() q: Record<string, unknown>) {
    uuidParam('environmentId', env);
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !STATUS.includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a registry status' }]);
    const rows = await this.db.tx(s, async (c) => {
      await this.environment(c, env);
      return (await c.query(`SELECT ${COLUMNS} FROM national.public_sources p WHERE p.environment_id = $1 AND ($2::text IS NULL OR p.status = $2)
        AND ($3::uuid IS NULL OR p.id > $3::uuid) ORDER BY p.id LIMIT $4`, [env, status, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get(':publicSourceId')
  @Staff(...READERS)
  async get(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') env: string, @Param('publicSourceId') id: string) {
    uuidParam('environmentId', env);
    uuidParam('publicSourceId', id);
    return envelope(req, await this.db.tx(s, (c) => this.entry(c, env, id)));
  }

  @Post()
  @Staff(...EDITORS)
  async create(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') env: string,
               @Body() body: unknown) {
    uuidParam('environmentId', env);
    const b = parseBody(PublicSourceCreate, body);
    const row = await this.db.tx(s, async (c) => {
      await this.environment(c, env);
      const id = (await c.query(`INSERT INTO national.public_sources (environment_id, code, name, publisher, source_type, collector_type, endpoint_url,
          allowed_hosts, platform_code, legal_basis, terms_reference, terms_permit_automated, terms_reviewed_on, language, reliability, credibility_baseline,
          min_interval_seconds, max_requests_per_hour, max_bytes)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING id`,
      [env, b.code, b.name, b.publisher, b.source_type, b.collector_type, b.endpoint_url, b.allowed_hosts, b.platform_code ?? null, b.legal_basis,
        b.terms_reference, b.terms_permit_automated, b.terms_reviewed_on, b.language ?? null, b.reliability, b.credibility_baseline, b.min_interval_seconds,
        b.max_requests_per_hour, b.max_bytes ?? null])).rows[0].id as string;
      const r = await this.entry(c, env, id);
      await auditStaff(c, req, s, { action: 'national.public_source.drafted', objectType: 'public_source', objectId: id, reason: b.reason,
        details: { environment_id: env, code: r.code, collector_type: r.collector_type, terms_permit_automated: r.terms_permit_automated },
        event: { type: 'national.public_source.drafted', aggregateId: id, payload: this.payload(r) } });
      return r;
    }, b.reason);
    res.status(201).setHeader('Location', `/api/v1/national/environments/${env}/public-sources/${row.id}`);
    return envelope(req, row);
  }

  /** A draft may change in full; a reviewed entry only gets stricter limits (the database decides). */
  @Patch(':publicSourceId')
  @Staff(...EDITORS)
  async update(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') env: string, @Param('publicSourceId') id: string,
               @Body() body: unknown) {
    uuidParam('environmentId', env);
    uuidParam('publicSourceId', id);
    const b = parseBody(PublicSourceUpdate, body) as Record<string, unknown> & { reason: string };
    const cols = UPDATABLE.filter((k) => b[k] !== undefined);
    if (cols.length === 0) throw Problems.validation([{ field: '/', message: 'name at least one field to change' }]);
    const row = await this.db.tx(s, async (c) => {
      await this.entry(c, env, id);
      await c.query(`UPDATE national.public_sources SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...cols.map((k) => b[k])]);
      const r = await this.entry(c, env, id);
      await auditStaff(c, req, s, { action: 'national.public_source.updated', objectType: 'public_source', objectId: id, reason: b.reason, details: { fields: cols } });
      return r;
    }, b.reason);
    return envelope(req, row);
  }

  /** approve and resume: THYRON super administrators (approve: not the author); suspend and withdraw: the editors. */
  @Post(':publicSourceId/review')
  @Staff(...EDITORS)
  @HttpCode(200)
  async review(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') env: string, @Param('publicSourceId') id: string,
               @Body() body: unknown) {
    uuidParam('environmentId', env);
    uuidParam('publicSourceId', id);
    const b = parseBody(Review, body);
    if ((b.decision === 'approve' || b.decision === 'resume') && s.role !== 'platform_super_admin') throw Problems.roleRequired();
    const to = { approve: 'approved', resume: 'approved', suspend: 'suspended', withdraw: 'withdrawn' }[b.decision];
    const row = await this.db.tx(s, async (c) => {
      const before = await this.entry(c, env, id);
      const expected = { approve: ['draft'], resume: ['suspended'], suspend: ['approved'], withdraw: ['draft', 'approved', 'suspended'] }[b.decision];
      if (!expected.includes(before.status)) {
        throw Problems.validation([{ field: '/decision', message: `the entry is ${before.status}` }]);
      }
      await c.query('UPDATE national.public_sources SET status = $2, status_reason = $3 WHERE id = $1', [id, to, to === 'approved' ? null : b.reason]);
      const r = await this.entry(c, env, id);
      await auditStaff(c, req, s, { action: `national.public_source.${to}`, objectType: 'public_source', objectId: id, reason: b.reason,
        details: { environment_id: env, code: r.code, from: before.status, to },
        event: { type: `national.public_source.${to}`, aggregateId: id, payload: { ...this.payload(r), reason: b.reason } } });
      return r;
    }, b.reason);
    return envelope(req, row);
  }

  private payload(r: Record<string, unknown>) {
    return { public_source_id: r.id, environment_id: r.environment_id, code: r.code, collector_type: r.collector_type, source_type: r.source_type, status: r.status };
  }

  private async environment(c: PoolClient, id: string) {
    const r = (await c.query('SELECT id FROM national.environments WHERE id = $1', [id])).rows[0];
    if (!r) throw Problems.notFound();
  }

  private async entry(c: PoolClient, env: string, id: string) {
    const r = (await c.query(`SELECT ${COLUMNS} FROM national.public_sources p WHERE p.id = $1 AND p.environment_id = $2`, [id, env])).rows[0];
    if (!r) throw Problems.notFound();
    return r;
  }
}
