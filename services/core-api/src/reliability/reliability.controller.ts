import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { CurrentPrincipal, CurrentStaff, Roles, Staff } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import type { StaffPrincipal } from '../auth/staff';
import { DbService } from '../db/db.service';
import { StaffDbService } from '../db/staff-db.service';
import { auditStaff } from '../global/staff-actions';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';

export const RUN_KINDS = ['restore_test', 'chaos', 'synthetic', 'canary'] as const;
export const EDITIONS = ['institutional', 'enterprise', 'agency', 'national', 'sovereign'] as const;
const PLATFORM = ['platform_super_admin', 'platform_operator'];

const Minutes = z.number().int().min(1).max(100000);
const Proposal = z.strictObject({
  edition: z.enum(EDITIONS), availability_objective: z.number().gt(0.9).lt(1),
  response_minutes: z.strictObject({ sev1: Minutes, sev2: Minutes, sev3: Minutes, sev4: Minutes }),
  update_minutes: z.strictObject({ sev1: Minutes.optional(), sev2: Minutes.optional(), sev3: Minutes.optional(), sev4: Minutes.optional() }).default({}),
  support_coverage: z.enum(['business_hours', 'extended_hours', '24x7']), note: z.string().trim().max(1000).optional(), reason: z.string().trim().min(5).max(500),
});
const Decision = z.strictObject({ approve: z.boolean(), reason: z.string().trim().min(5).max(500) });

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const LEVEL = `id, edition, version, availability_objective, response_minutes, update_minutes, support_coverage, status, note, proposed_by, proposed_at,
  reason, approved_by, approved_at`;
const level = (r: Record<string, unknown>) => ({ ...r, availability_objective: num(r.availability_objective) });
const REPORT_STAFF = `r.id, r.tenant_id, tn.legal_name AS tenant_name, r.period_start::text AS period_start, r.edition, r.service_level_id, r.objective_status,
  r.availability_objective, r.published_objective, r.measured_availability, r.measurement_basis, r.synthetic_runs, r.api_availability, r.tickets_opened,
  r.tickets_responded, r.tickets_response_met, r.status_incidents, r.generated_at`;
const report = (r: Record<string, unknown>): Record<string, unknown> => ({
  ...r, availability_objective: num(r.availability_objective), published_objective: num(r.published_objective),
  measured_availability: num(r.measured_availability), api_availability: num(r.api_availability),
});
const period = (v: unknown) => {
  if (v === undefined) return null;
  const s = String(v);
  if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(s)) throw Problems.validation([{ field: '/period', message: 'is a month, YYYY-MM' }]);
  return `${s}-01`;
};

/**
 * Reliability for THYRON staff (M22, migration 0066): the recorded restore
 * tests, chaos experiments, synthetic journeys and canary analyses, and the
 * service levels per edition. Placeholder levels (from specification 20)
 * run THYRON's internal timers; a level reaches customers only when one
 * super administrator proposes it and another approves it (D-45).
 */
@Controller('api/v1/global')
export class ReliabilityController {
  constructor(private readonly staffDb: StaffDbService) {}

  @Get('reliability/summary')
  @Staff(...PLATFORM)
  async summary(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.staffDb.tx(s, async (c) => (await c.query('SELECT * FROM operations.reliability_summary()')).rows
      .map((r) => ({ ...r, runs_30d: Number(r.runs_30d), passed_30d: Number(r.passed_30d) }))));
  }

  @Get('reliability/runs')
  @Staff(...PLATFORM)
  async runs(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const kind = q.kind === undefined ? null : String(q.kind);
    if (kind !== null && !(RUN_KINDS as readonly string[]).includes(kind)) throw Problems.validation([{ field: '/kind', message: 'is not a kind of run' }]);
    const check = q.check === undefined ? null : String(q.check);
    if (check !== null && !/^[a-z][a-z_]{1,40}$/.test(check)) throw Problems.validation([{ field: '/check', message: 'is not a check name' }]);
    const result = q.result === undefined ? null : String(q.result);
    if (result !== null && !['passed', 'failed', 'aborted'].includes(result)) throw Problems.validation([{ field: '/result', message: 'is passed, failed or aborted' }]);
    const rows = await this.staffDb.tx(s, async (c) => (await c.query(
      `SELECT id, kind, check_name, environment, deployment_code, result, started_at, finished_at, duration_ms, measurements, detail, source, release, recorded_at
         FROM operations.reliability_runs r
        WHERE ($1::uuid IS NULL OR (r.finished_at, r.id) < (SELECT x.finished_at, x.id FROM operations.reliability_runs x WHERE x.id = $1::uuid))
          AND ($2::text IS NULL OR r.kind = $2) AND ($3::text IS NULL OR r.check_name = $3) AND ($4::text IS NULL OR r.result = $4)
        ORDER BY r.finished_at DESC, r.id DESC LIMIT $5`, [after, kind, check, result, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('service-levels')
  @Staff(...PLATFORM)
  async levels(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.staffDb.tx(s, async (c) => (await c.query(
      `SELECT ${LEVEL} FROM operations.edition_service_levels ORDER BY array_position(ARRAY['institutional','enterprise','agency','national','sovereign'], edition), version DESC`))
      .rows.map(level)));
  }

  @Post('service-levels')
  @Staff('platform_super_admin')
  async propose(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(Proposal, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const id = (await c.query<{ id: string }>('SELECT operations.propose_service_level($1, $2, $3, $4, $5, $6, $7) AS id',
        [b.edition, b.availability_objective, JSON.stringify(b.response_minutes), JSON.stringify(b.update_minutes), b.support_coverage, b.note ?? null, b.reason])).rows[0]!.id;
      await auditStaff(c, req, s, { action: 'global.service_level.proposed', objectType: 'edition_service_level', objectId: id, reason: b.reason,
        details: { edition: b.edition, availability_objective: b.availability_objective, response_minutes: b.response_minutes, update_minutes: b.update_minutes,
          support_coverage: b.support_coverage } });
      return level((await c.query(`SELECT ${LEVEL} FROM operations.edition_service_levels WHERE id = $1`, [id])).rows[0]);
    }));
  }

  @Post('service-levels/:levelId/decision')
  @HttpCode(200)
  @Staff('platform_super_admin')
  async decide(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('levelId') id: string, @Body() body: unknown) {
    if (!isUuid(id)) throw Problems.validation([{ field: 'levelId', message: 'must be a UUID' }]);
    const b = parseBody(Decision, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const status = (await c.query<{ s: string }>('SELECT operations.decide_service_level($1, $2, $3) AS s', [id, b.approve, b.reason])).rows[0]!.s;
      await auditStaff(c, req, s, { action: b.approve ? 'global.service_level.approved' : 'global.service_level.withdrawn', objectType: 'edition_service_level',
        objectId: id, reason: b.reason, details: { status } });
      return level((await c.query(`SELECT ${LEVEL} FROM operations.edition_service_levels WHERE id = $1`, [id])).rows[0]);
    }));
  }

  @Get('service-level-reports')
  @Staff(...PLATFORM)
  async reports(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const tenant = q.tenant_id === undefined ? null : String(q.tenant_id);
    if (tenant !== null && !isUuid(tenant)) throw Problems.validation([{ field: '/tenant_id', message: 'must be a UUID' }]);
    const p = period(q.period);
    const rows = await this.staffDb.tx(s, async (c) => (await c.query(
      `SELECT ${REPORT_STAFF} FROM commercial.service_level_reports r JOIN organisation.tenants tn ON tn.id = r.tenant_id
        WHERE ($1::uuid IS NULL OR (r.period_start, r.id) < (SELECT x.period_start, x.id FROM commercial.service_level_reports x WHERE x.id = $1::uuid))
          AND ($2::uuid IS NULL OR r.tenant_id = $2) AND ($3::date IS NULL OR r.period_start = $3)
        ORDER BY r.period_start DESC, r.id DESC LIMIT $4`, [after, tenant, p, limit + 1])).rows.map(report));
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id as string);
    return envelope(req, page, { nextCursor });
  }
}

/**
 * The customer's monthly service-level reports (M22): measured availability,
 * tickets and status-page incidents of each past month. The objective is
 * shown only once the owner approved the edition's level (until then it is
 * `null` and `objective_status` says `placeholder`).
 */
@Controller('api/v1/support')
export class ServiceLevelReportsController {
  constructor(private readonly db: DbService) {}

  @Get('service-level-reports')
  @Roles('tenant_owner', 'client_admin', 'contract_manager')
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope }, async (c) => (await c.query(
      `SELECT r.id, r.period_start::text AS period_start, r.edition, r.objective_status, r.published_objective, r.measured_availability, r.measurement_basis,
              r.synthetic_runs, r.api_availability, r.tickets_opened, r.tickets_responded, r.tickets_response_met, r.status_incidents, r.generated_at
         FROM commercial.service_level_reports r
        WHERE ($1::uuid IS NULL OR (r.period_start, r.id) < (SELECT x.period_start, x.id FROM commercial.service_level_reports x WHERE x.id = $1::uuid))
        ORDER BY r.period_start DESC, r.id DESC LIMIT $2`, [after, limit + 1])).rows
      .map((r) => ({ ...r, published_objective: num(r.published_objective), measured_availability: num(r.measured_availability), api_availability: num(r.api_availability) })));
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id as string);
    return envelope(req, page, { nextCursor });
  }
}
