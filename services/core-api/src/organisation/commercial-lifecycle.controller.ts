import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from './customer-actions';

const MILESTONE = `id, contract_id, sequence, name, payment_percentage::float8 AS payment_percentage, acceptance_criteria, payment_requires_acceptance,
  to_char(due_on, 'YYYY-MM-DD') AS due_on, accepted_at, accepted_by, acceptance_route, acceptance_evidence_ref, acceptance_note`;
const USAGE = `s.licence_id, s.metric, s.period, s.contracted_limit::float8 AS contracted_limit, s.alert_threshold_pct::float8 AS alert_threshold_pct, s.hard_limit,
  s.used::float8 AS used, s.limit_reached, s.alert`;

const Acceptance = z.strictObject({
  evidence_ref: z.string().trim().min(3).max(200).optional(),
  note: z.string().trim().min(1).max(2000).optional(),
});

const tenantWide = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: 'tenant' });

/**
 * The customer's side of its contract lifecycle (specification 11 §9.4,
 * §17; migration 0035): usage against the contracted limits, the programme
 * milestones and their acceptance. A milestone is accepted only by the
 * customer's tenant owner or contract manager, as themselves: the database
 * records the signed-in member and their role, never a name typed in.
 */
@Controller('api/v1/commercial')
export class CommercialLifecycleController {
  constructor(private readonly db: DbService) {}

  /** Usage against each contracted limit in the current period (commercial.usage_status). */
  @Get('usage')
  @Roles('tenant_owner', 'contract_manager', 'licence_admin')
  async usage(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    // Paged by the limit's own id: one row per contracted limit (licence, metric and period are unique).
    const rows = await this.db.withContext(tenantWide(p), async (c) => (await c.query(
      `SELECT l.id AS limit_id, ${USAGE}
         FROM commercial.usage_status s JOIN commercial.usage_limits l ON l.licence_id = s.licence_id AND l.metric = s.metric AND l.period = s.period
        WHERE ($1::uuid IS NULL OR l.id > $1::uuid) ORDER BY l.id LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.limit_id);
    return envelope(req, page, { nextCursor });
  }

  @Get('milestones')
  @Roles('tenant_owner', 'contract_manager', 'licence_admin')
  async milestones(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const contract = q.contract_id === undefined ? null : String(q.contract_id);
    if (contract !== null && !isUuid(contract)) throw Problems.validation([{ field: '/contract_id', message: 'must be a UUID' }]);
    const rows = await this.db.withContext(tenantWide(p), async (c) => (await c.query(
      `SELECT ${MILESTONE} FROM commercial.contract_milestones WHERE ($1::uuid IS NULL OR id > $1::uuid) AND ($2::uuid IS NULL OR contract_id = $2)
        ORDER BY id LIMIT $3`, [after, contract, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** Records the signed-in member's acceptance (tenant owner or contract manager only); milestone invoices wait for it. */
  @Post('milestones/:milestoneId/acceptance')
  @Roles('tenant_owner', 'contract_manager')
  @HttpCode(200)
  async accept(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('milestoneId') id: string, @Body() body: unknown) {
    if (!isUuid(id)) throw Problems.validation([{ field: 'milestoneId', message: 'must be a UUID' }]);
    const b = parseBody(Acceptance, body ?? {});
    const row = await this.db.withContext(tenantWide(p), async (c) => {
      if ((await c.query('SELECT 1 FROM commercial.contract_milestones WHERE id = $1', [id])).rowCount === 0) throw Problems.notFound();
      await c.query('SELECT * FROM commercial.accept_milestone($1, $2, $3)', [id, b.evidence_ref ?? null, b.note ?? null]);
      const r = (await c.query(`SELECT ${MILESTONE}, payment_percentage::float8 AS pct FROM commercial.contract_milestones WHERE id = $1`, [id])).rows[0];
      await auditCustomer(c, req, p, { action: 'commercial.milestone.accepted', objectType: 'contract_milestone', objectId: id,
        details: { contract_id: r.contract_id, evidence_ref: r.acceptance_evidence_ref },
        event: { type: 'milestone.accepted', aggregateId: id, payload: { milestone_id: id, contract_id: r.contract_id, route: 'customer', accepted_at: r.accepted_at,
          payment_percentage: r.pct } } });
      const { pct: _p, ...out } = r;
      return out;
    });
    return envelope(req, row);
  }
}
