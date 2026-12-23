import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { CurrentStaff, Staff } from '../auth/decorators';
import type { StaffPrincipal } from '../auth/staff';
import { StaffDbService } from '../db/staff-db.service';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditStaff } from './staff-actions';

const reason = z.string().trim().min(5).max(500);
export const ACCESS_SCOPES = ['support_read', 'event_replay', 'tenant_deletion'] as const;
const AccessRequest = z.strictObject({
  tenant_id: z.guid(), scopes: z.array(z.enum(ACCESS_SCOPES)).min(1).max(3), reason: z.string().trim().min(10).max(1000),
  duration_minutes: z.number().int().min(15).max(240),
});
const AccessDecision = z.strictObject({ approve: z.boolean(), reason });
const Reason = z.strictObject({ reason });
const Suspension = z.strictObject({ suspended: z.boolean(), reason });

const PLATFORM = ['platform_super_admin', 'platform_operator'];

function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

/** The grant's state now: requested, approved (live), expired, lapsed (undecided for 24 hours), refused or revoked. */
const GRANT = `g.id, g.tenant_id, t.legal_name AS tenant_name, g.requested_by, g.scopes, g.reason, g.duration_minutes, g.requested_at, g.decided_by, g.decided_at,
  g.decision_reason, g.starts_at, g.expires_at, g.revoked_by, g.revoked_at, g.revoke_reason,
  CASE WHEN g.status = 'approved' AND now() >= g.expires_at THEN 'expired'
       WHEN g.status = 'requested' AND g.requested_at < now() - interval '24 hours' THEN 'lapsed' ELSE g.status END AS status`;
const DEAD = `d.id, d.event_id, d.tenant_id, d.event_type, d.aggregate_type, d.aggregate_id, d.attempts, d.last_error, d.dead_at, d.status, d.resolved_by,
  d.resolved_at, d.resolution_reason`;

/**
 * Platform operations for THYRON staff (migration 0038):
 *  - just-in-time access to one customer (NFR-SE-09, THR-054, RSK-027): an
 *    operator asks, with purposes, a reason and at most 4 hours; a second
 *    super administrator decides; the grant ends by itself and is visible to
 *    the customer. The support view of a customer, a customer's dead letters
 *    and scheduling a customer's deletion each need a live grant, which the
 *    database checks;
 *  - dead letters of the outbox relay (NFR-RL-05, ALR-04): listed by
 *    metadata, replayed or discarded with a reason;
 *  - the tenant-wide publishing kill switch, which stops activity and reads
 *    nothing, so containment (19 §9) is not delayed by a grant.
 */
@Controller('api/v1/global')
export class PlatformOperationsController {
  constructor(private readonly staffDb: StaffDbService) {}

  // ---------------------------------------------------------------- just-in-time access
  @Post('access-grants')
  @Staff(...PLATFORM)
  async request(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(AccessRequest, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const id = (await c.query<{ id: string }>('SELECT global.request_staff_access($1, $2, $3, $4) AS id', [b.tenant_id, b.scopes, b.reason, b.duration_minutes])).rows[0]!.id;
      await auditStaff(c, req, s, { action: 'global.staff_access.requested', objectType: 'staff_access_grant', objectId: id, reason: b.reason,
        details: { tenant_id: b.tenant_id, scopes: b.scopes, duration_minutes: b.duration_minutes } });
      return (await c.query(`SELECT ${GRANT} FROM compliance.staff_access_grants g JOIN organisation.tenants t ON t.id = g.tenant_id WHERE g.id = $1`, [id])).rows[0];
    }));
  }

  @Get('access-grants')
  @Staff(...PLATFORM)
  async grants(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['requested', 'approved', 'expired', 'lapsed', 'refused', 'revoked'].includes(status)) {
      throw Problems.validation([{ field: '/status', message: 'is not a grant status' }]);
    }
    const tenant = q.tenant_id === undefined ? null : uuidParam('/tenant_id', String(q.tenant_id));
    const rows = await this.staffDb.tx(s, async (c) => (await c.query(
      `SELECT * FROM (SELECT ${GRANT} FROM compliance.staff_access_grants g JOIN organisation.tenants t ON t.id = g.tenant_id) g
        WHERE ($1::uuid IS NULL OR (g.requested_at, g.id) < (SELECT x.requested_at, x.id FROM compliance.staff_access_grants x WHERE x.id = $1::uuid))
          AND ($2::text IS NULL OR g.status = $2) AND ($3::uuid IS NULL OR g.tenant_id = $3)
        ORDER BY g.requested_at DESC, g.id DESC LIMIT $4`, [after, status, tenant, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('access-grants/:grantId/decision')
  @HttpCode(200)
  @Staff('platform_super_admin')
  async decide(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('grantId') id: string, @Body() body: unknown) {
    uuidParam('grantId', id);
    const b = parseBody(AccessDecision, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      await c.query('SELECT global.decide_staff_access($1, $2, $3)', [id, b.approve, b.reason]);
      const g = (await c.query(`SELECT ${GRANT} FROM compliance.staff_access_grants g JOIN organisation.tenants t ON t.id = g.tenant_id WHERE g.id = $1`, [id])).rows[0];
      await auditStaff(c, req, s, { action: b.approve ? 'global.staff_access.approved' : 'global.staff_access.refused', objectType: 'staff_access_grant', objectId: id,
        reason: b.reason, details: { tenant_id: g.tenant_id, requested_by: g.requested_by, scopes: g.scopes, expires_at: g.expires_at } });
      return g;
    }));
  }

  @Post('access-grants/:grantId/revocation')
  @HttpCode(200)
  @Staff(...PLATFORM)
  async revoke(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('grantId') id: string, @Body() body: unknown) {
    uuidParam('grantId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      await c.query('SELECT global.revoke_staff_access($1, $2)', [id, b.reason]);
      const g = (await c.query(`SELECT ${GRANT} FROM compliance.staff_access_grants g JOIN organisation.tenants t ON t.id = g.tenant_id WHERE g.id = $1`, [id])).rows[0];
      await auditStaff(c, req, s, { action: 'global.staff_access.revoked', objectType: 'staff_access_grant', objectId: id, reason: b.reason,
        details: { tenant_id: g.tenant_id } });
      return g;
    }));
  }

  /** Counts and states of one customer, under a live support_read grant. Reading it is audited. */
  @Get('tenants/:tenantId/support')
  @Staff(...PLATFORM)
  async support(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('tenantId') tenantId: string) {
    uuidParam('tenantId', tenantId);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const summary = (await c.query('SELECT global.tenant_support_summary($1) AS s', [tenantId])).rows[0].s;
      await auditStaff(c, req, s, { action: 'global.tenant.support_viewed', objectType: 'tenant', objectId: tenantId, details: { grant_scope: 'support_read' } });
      return { tenant_id: tenantId, ...summary };
    }));
  }

  // ---------------------------------------------------------------- dead letters
  @Get('dead-letters')
  @Staff(...PLATFORM)
  async deadLetters(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['open', 'replayed', 'discarded'].includes(status)) throw Problems.validation([{ field: '/status', message: 'must be open, replayed or discarded' }]);
    const rows = await this.staffDb.tx(s, async (c) => (await c.query(
      `SELECT ${DEAD} FROM events.dead_letters d
        WHERE ($1::uuid IS NULL OR (d.dead_at, d.id) < (SELECT x.dead_at, x.id FROM events.dead_letters x WHERE x.id = $1::uuid)) AND ($2::text IS NULL OR d.status = $2)
        ORDER BY d.dead_at DESC, d.id DESC LIMIT $3`, [after, status, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** The event's payload: a customer's only under a live event_replay grant. Audited. */
  @Get('dead-letters/:deadLetterId/payload')
  @Staff(...PLATFORM)
  async payload(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('deadLetterId') id: string) {
    uuidParam('deadLetterId', id);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const payload = (await c.query('SELECT events.dead_letter_payload($1) AS p', [id])).rows[0].p;
      await auditStaff(c, req, s, { action: 'global.dead_letter.read', objectType: 'dead_letter', objectId: id });
      return { id, payload: payload ?? {} };
    }));
  }

  @Post('dead-letters/:deadLetterId/replay')
  @HttpCode(200)
  @Staff(...PLATFORM)
  async replay(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('deadLetterId') id: string, @Body() body: unknown) {
    return this.resolve(req, s, id, 'replay', parseBody(Reason, body).reason);
  }

  @Post('dead-letters/:deadLetterId/discard')
  @HttpCode(200)
  @Staff(...PLATFORM)
  async discard(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('deadLetterId') id: string, @Body() body: unknown) {
    return this.resolve(req, s, id, 'discard', parseBody(Reason, body).reason);
  }

  private async resolve(req: Request, s: StaffPrincipal, id: string, action: 'replay' | 'discard', why: string) {
    uuidParam('deadLetterId', id);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      await c.query('SELECT events.resolve_dead_letter($1, $2, $3)', [id, action, why]);
      const d = (await c.query(`SELECT ${DEAD} FROM events.dead_letters d WHERE d.id = $1`, [id])).rows[0];
      await auditStaff(c, req, s, { action: action === 'replay' ? 'global.dead_letter.replayed' : 'global.dead_letter.discarded', objectType: 'dead_letter', objectId: id,
        reason: why, details: { event_id: d.event_id, event_type: d.event_type, tenant_id: d.tenant_id } });
      return d;
    }));
  }

  // ---------------------------------------------------------------- the tenant-wide publishing kill switch
  @Put('tenants/:tenantId/publishing-suspension')
  @Staff(...PLATFORM)
  async suspendPublishing(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    uuidParam('tenantId', tenantId);
    const b = parseBody(Suspension, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      await c.query('SELECT global.set_tenant_publishing_suspension($1, $2, $3)', [tenantId, b.suspended, b.reason]);
      await auditStaff(c, req, s, { action: b.suspended ? 'global.tenant.publishing_suspended' : 'global.tenant.publishing_resumed', objectType: 'tenant',
        objectId: tenantId, reason: b.reason });
      return { tenant_id: tenantId, suspended: b.suspended, reason: b.reason, by_staff: b.suspended };
    }));
  }
}
