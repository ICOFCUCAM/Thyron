import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { ApiKey } from '../auth/decorators';
import { DbService } from '../db/db.service';
import { envelope } from '../http/envelope';
import { pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';

/** The public API's version and status, sent on every response (docs/api/PUBLIC-API.md). */
export const PUBLIC_API_VERSION = '1.0.0-preview';
const STATUS_FILTERS: Record<string, readonly string[]> = {
  alerts: ['open', 'acknowledged', 'escalated', 'dismissed', 'closed'],
  incidents: ['declared', 'responding', 'stabilised', 'resolved', 'closed'],
  publications: ['queued', 'started', 'completed', 'failed', 'ambiguous', 'cancelled'],
};

/**
 * The public REST API, v1 preview (M21; review item 193; D-43): a small,
 * read-only first scope for a workspace API key — alerts, incidents,
 * cases' metadata (never titles or contents) and publications' status.
 * Off until the country's configuration switches `public_api` on; the
 * licence's rate limit applies, and a key's own lower limit too. The
 * versioning policy is in docs/api/PUBLIC-API.md.
 */
@Controller('api/v1/public')
export class PublicApiController {
  constructor(private readonly db: DbService) {}

  private async read<T extends { id: string }>(req: Request, res: Response, q: Record<string, unknown>, fn: (c: PoolClient, after: string | null, limit: number) => Promise<T[]>) {
    const { limit, after } = parsePage(q);
    const k = req.apiKey!; const p = req.principal!;
    const rows = await this.db.withContext({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: k.keyId, scope: 'workspace' }, async (c) => {
      await c.query(`SELECT set_config('app.api_key_id', $1, true)`, [k.keyId]);
      return fn(c, after, limit + 1);
    });
    res.setHeader('Thyron-Api-Version', PUBLIC_API_VERSION);
    const page = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page.page, page);
  }

  private status(kind: string, q: Record<string, unknown>): string | null {
    if (q.status === undefined) return null;
    if (typeof q.status !== 'string' || !STATUS_FILTERS[kind]!.includes(q.status)) throw Problems.validation([{ field: '/status', message: `one of ${STATUS_FILTERS[kind]!.join(', ')}` }]);
    return q.status;
  }

  @Get('alerts')
  @ApiKey('alerts:read')
  alerts(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Query() q: Record<string, unknown>) {
    this.need(req, 'alerts:read');
    const status = this.status('alerts', q);
    return this.read(req, res, q, async (c, after, limit) => (await c.query(`SELECT a.id, a.module_code, a.severity, a.title, a.status, a.created_at, a.updated_at
      FROM intelligence.alerts a WHERE ($1::uuid IS NULL OR a.id > $1) AND ($2::text IS NULL OR a.status = $2) ORDER BY a.id LIMIT $3`, [after, status, limit])).rows);
  }

  @Get('incidents')
  @ApiKey('incidents:read')
  incidents(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Query() q: Record<string, unknown>) {
    this.need(req, 'incidents:read');
    const status = this.status('incidents', q);
    return this.read(req, res, q, async (c, after, limit) => (await c.query(`SELECT i.id, i.incident_number, i.title, i.severity, i.category, i.status,
      i.declared_at, i.acknowledged_at, i.resolved_at, i.closed_at, i.updated_at
      FROM intelligence.incidents i WHERE ($1::uuid IS NULL OR i.id > $1) AND ($2::text IS NULL OR i.status = $2) ORDER BY i.id LIMIT $3`, [after, status, limit])).rows);
  }

  /** Cases' metadata only, and only internal or restricted cases (the database decides; never titles, parties or evidence). */
  @Get('cases')
  @ApiKey('cases:read')
  cases(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Query() q: Record<string, unknown>) {
    this.need(req, 'cases:read');
    return this.read(req, res, q, async (c, after, limit) => (await c.query('SELECT * FROM intelligence.api_case_metadata($1, $2)', [after, limit])).rows);
  }

  @Get('publications')
  @ApiKey('publications:read')
  publications(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Query() q: Record<string, unknown>) {
    this.need(req, 'publications:read');
    const status = this.status('publications', q);
    return this.read(req, res, q, async (c, after, limit) => (await c.query(`SELECT j.id, j.campaign_id, j.status, j.scheduled_at, j.started_at, j.finished_at,
      j.attempts_made, j.updated_at FROM publishing.jobs j WHERE ($1::uuid IS NULL OR j.id > $1) AND ($2::text IS NULL OR j.status = $2) ORDER BY j.id LIMIT $3`,
      [after, status, limit])).rows);
  }

  private need(req: Request, scope: string) {
    if (!req.apiKey?.scopes.includes(scope)) throw Problems.roleRequired();
  }
}
