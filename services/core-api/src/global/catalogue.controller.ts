import { Controller, Get, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AllowStaff } from '../auth/decorators';
import { DbService } from '../db/db.service';
import { StaffDbService } from '../db/staff-db.service';
import { envelope } from '../http/envelope';
import { pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';

const COUNTRY_STATUS = ['pending', 'supported', 'suspended', 'withdrawn'];

/**
 * The public catalogue of the global control plane (specification 07 section
 * 2.1). Any signed-in customer may read it; staff may too. Customers see what
 * they can use (supported countries, released versions, modules not
 * withdrawn); staff see everything.
 */
@Controller('api/v1/global')
@AllowStaff()
export class CatalogueController {
  constructor(private readonly db: DbService, private readonly staffDb: StaffDbService) {}

  private async read<R extends Record<string, unknown>>(req: Request, sql: string, params: unknown[]): Promise<R[]> {
    if (req.staff) return this.staffDb.tx(req.staff, async (c) => (await c.query<R>(sql, params)).rows);
    return (await this.db.query<R>(sql, params)).rows;
  }

  @Get('countries')
  async countries(@Req() req: Request, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    let status: string | null = req.staff ? null : 'supported';
    if (q.status !== undefined) {
      if (!req.staff) throw Problems.validation([{ field: '/status', message: 'only staff may filter by status' }]);
      if (!COUNTRY_STATUS.includes(String(q.status))) throw Problems.validation([{ field: '/status', message: `must be one of ${COUNTRY_STATUS.join(', ')}` }]);
      status = String(q.status);
    }
    const rows = await this.read<{ id: string }>(req,
      `SELECT id, iso_code, name, status, created_at FROM global.countries
        WHERE ($1::uuid IS NULL OR id > $1::uuid) AND ($2::text IS NULL OR status = $2::text) ORDER BY id LIMIT $3`,
      [after, status, limit + 1]);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('modules')
  async modules(@Req() req: Request, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.read<{ id: string }>(req,
      `SELECT id, code, name, category, requires_legal_authorisation, version, status, barred_tenant_types,
              COALESCE(restricted_to_tenant_types, '{}') AS restricted_to_tenant_types, requires_platform_approval, billing_class
         FROM global.service_modules
        WHERE ($1::uuid IS NULL OR id > $1::uuid) AND ($2::boolean OR status <> 'withdrawn') ORDER BY id LIMIT $3`,
      [after, Boolean(req.staff), limit + 1]);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** The rate-limit registry (M5): each platform's published limits. */
  @Get('rate-limits')
  async rateLimits(@Req() req: Request, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.read<{ id: string }>(req,
      `SELECT r.id, r.platform_id, p.code AS platform_code, r.scope, r.operation, r.window_seconds, r.max_requests, r.source, r.updated_at
         FROM global.platform_rate_limits r JOIN global.platforms p ON p.id = r.platform_id
        WHERE ($1::uuid IS NULL OR r.id > $1::uuid) ORDER BY r.id LIMIT $2`, [after, limit + 1]);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('platforms')
  async platforms(@Req() req: Request, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.read<{ id: string }>(req,
      `SELECT id, code, name, capabilities, condition, status FROM global.platforms
        WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id LIMIT $2`, [after, limit + 1]);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('versions')
  async versions(@Req() req: Request, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.read<{ id: string }>(req,
      `SELECT id, version, channel, released_at, to_char(end_of_support, 'YYYY-MM-DD') AS end_of_support, notes FROM global.product_versions
        WHERE ($1::uuid IS NULL OR id > $1::uuid) AND ($2::boolean OR released_at IS NOT NULL) ORDER BY id LIMIT $3`,
      [after, Boolean(req.staff), limit + 1]);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('agents')
  async agents(@Req() req: Request, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q, 'code');
    const rows = await this.read<{ code: string }>(req,
      `SELECT code, name, responsibility, allowed_tools, may_publish, status FROM global.ai_agents
        WHERE ($1::text IS NULL OR code > $1::text) ORDER BY code LIMIT $2`, [after, limit + 1]);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.code);
    return envelope(req, page, { nextCursor });
  }

  /** What customers may ask AI for, which agent does it and its largest budget (M6). */
  @Get('ai-task-types')
  async aiTaskTypes(@Req() req: Request, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q, 'code');
    const rows = await this.read<{ code: string }>(req,
      `SELECT code, name, agent_code, module_code, output_kind, requester_roles, requires_asset, requires_review, max_tokens, status FROM global.ai_task_types
        WHERE ($1::text IS NULL OR code > $1::text) ORDER BY code LIMIT $2`, [after, limit + 1]);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.code);
    return envelope(req, page, { nextCursor });
  }

  /** Language packs (specification 02 section 1.2): customers see those not withdrawn. */
  @Get('language-packs')
  async languagePacks(@Req() req: Request, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q, 'lang');
    const rows = await this.read<{ code: string }>(req,
      `SELECT code, name, direction, completeness, status FROM global.language_packs
        WHERE ($1::text IS NULL OR code > $1::text) AND ($2::boolean OR status <> 'withdrawn') ORDER BY code LIMIT $3`,
      [after, Boolean(req.staff), limit + 1]);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.code);
    return envelope(req, page, { nextCursor });
  }
}
