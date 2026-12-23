import { Body, Controller, Get, Param, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';

const SOURCE_ADMINS = ['client_admin', 'tenant_owner'];
const READERS = [...SOURCE_ADMINS, 'case_investigator', 'analyst', 'compliance_officer'];
const Collector = z.strictObject({
  public_source_id: z.guid().optional(),
  enabled: z.boolean(),
  reason: z.string().trim().min(5).max(500),
});

const ENTRY = `p.id, p.code, p.name, p.publisher, p.source_type, p.collector_type, p.endpoint_url, p.platform_code, p.legal_basis, p.terms_reference,
  to_char(p.terms_reviewed_on, 'YYYY-MM-DD') AS terms_reviewed_on, p.language, p.reliability, p.credibility_baseline, p.min_interval_seconds,
  p.max_requests_per_hour, p.status, p.approved_at`;
const SOURCE = `s.id, s.workspace_id, s.source_type, s.name, s.access_terms, s.reliability, s.status, s.created_by, s.created_at, s.updated_at,
  s.public_source_id, s.collection_enabled, s.collection_enabled_by, s.collection_enabled_at`;
const RUN = `r.id, r.source_id, r.public_source_id, r.collector_type, r.started_at, r.finished_at, r.outcome, r.reason_code, r.http_status, r.bytes,
  r.requests, r.items_seen, r.items_new, r.items_duplicate, r.items_unmatched, r.alerts_raised, r.detail`;

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}
async function source(c: PoolClient, id: string) {
  const r = (await c.query(`SELECT ${SOURCE} FROM intelligence.sources s WHERE s.id = $1`, [id])).rows[0];
  if (!r) throw Problems.notFound();
  return r;
}

/**
 * Collection from public sources (migration 0034). A workspace's
 * administrators link a source to an entry of the national registry of
 * their tenant's environment and turn its collection on or off; the
 * database checks that the entry is approved and of the source's type.
 * Collection is off on every source until turned on. Each change is
 * audited and announced; the collectors' runs are listed per source.
 */
@Controller('api/v1/intelligence')
export class CollectionController {
  constructor(private readonly db: DbService) {}

  /** The approved entries of the national registry of the tenant's environment. */
  @Get('public-sources')
  @Roles(...READERS)
  async publicSources(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${ENTRY} FROM national.public_sources p
        WHERE p.environment_id = (SELECT t.national_environment_id FROM organisation.tenants t WHERE t.id = $1) AND p.status = 'approved'
          AND ($2::uuid IS NULL OR p.id > $2::uuid) ORDER BY p.id LIMIT $3`, [p.tenantId, after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Put('sources/:sourceId/collector')
  @Roles(...SOURCE_ADMINS)
  async setCollector(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('sourceId') id: string, @Body() body: unknown) {
    uuidParam('sourceId', id);
    const b = parseBody(Collector, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await source(c, id);
      const link = b.public_source_id ?? cur.public_source_id;
      if (b.enabled && !link) throw Problems.validation([{ field: '/public_source_id', message: 'name the registry entry to collect from' }]);
      await c.query('UPDATE intelligence.sources SET public_source_id = $2, collection_enabled = $3 WHERE id = $1', [id, link, b.enabled]);
      const r = await source(c, id);
      const changed = r.collection_enabled !== cur.collection_enabled;
      await auditCustomer(c, req, p, { action: r.collection_enabled ? 'intelligence.source.collection_enabled' : 'intelligence.source.collection_disabled',
        objectType: 'intelligence_source', objectId: id, workspaceId: r.workspace_id,
        details: { public_source_id: r.public_source_id, collection_enabled: r.collection_enabled, reason: b.reason },
        event: changed ? { type: r.collection_enabled ? 'intelligence.source.collection_enabled' : 'intelligence.source.collection_disabled', aggregateId: id,
          payload: { source_id: id, public_source_id: r.public_source_id, collection_enabled: r.collection_enabled, reason: b.reason } } : undefined });
      return r;
    }));
  }

  @Get('sources/:sourceId/collection-runs')
  @Roles(...SOURCE_ADMINS, 'analyst', 'compliance_officer')
  async runs(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('sourceId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('sourceId', id);
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => {
      await source(c, id);
      return (await c.query(`SELECT ${RUN} FROM intelligence.collection_runs r WHERE r.source_id = $1 AND ($2::uuid IS NULL OR r.id > $2::uuid)
        ORDER BY r.id LIMIT $3`, [id, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }
}
