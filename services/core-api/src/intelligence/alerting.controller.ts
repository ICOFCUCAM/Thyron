import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { isUuid } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const TRIAGE = ['analyst', 'case_investigator', 'incident_coordinator'];
/** Who plans on-call duty and escalation: incident coordinators and the workspace's administrators (the database's rule). */
const PLANNERS = ['incident_coordinator', 'client_admin', 'tenant_owner'];
const ONCALL_READERS = [...new Set([...TRIAGE, ...PLANNERS, 'auditor'])];
const RULE_WRITERS = ['analyst', 'client_admin', 'tenant_owner'];

const Snooze = z.strictObject({ until: z.iso.datetime({ offset: true }).nullable(), reason: text(5, 2000).optional() })
  .refine((b) => b.until === null || b.reason !== undefined, { path: ['reason'], message: 'snoozing an alert gives a reason' });
const ScheduleCreate = z.strictObject({ name: text(3, 200), time_zone: z.string().min(1).max(64) });
const ShiftCreate = z.strictObject({ user_id: z.guid(), starts_at: z.iso.datetime({ offset: true }), ends_at: z.iso.datetime({ offset: true }) })
  .refine((b) => Date.parse(b.ends_at) > Date.parse(b.starts_at), { path: ['ends_at'], message: 'must come after starts_at' });
const PolicyCreate = z.strictObject({
  name: text(3, 200), min_severity: z.enum(['info', 'low', 'medium', 'high', 'critical']),
  steps: z.array(z.strictObject({ after_minutes: z.number().int().min(1).max(10080), schedule_id: z.guid() })).min(1).max(5),
}).refine((b) => b.steps.every((s, i) => i === 0 || s.after_minutes > b.steps[i - 1]!.after_minutes),
  { path: ['steps'], message: 'each step waits longer than the one before' });
const Reason = z.strictObject({ reason: text(5, 2000) });
const DryRun = z.strictObject({
  match_kind: z.enum(['keywords', 'pattern']), keywords: z.array(text(1, 200)).min(1).max(50).optional(), pattern: z.string().min(1).max(200).optional(),
  max_credibility: z.number().int().min(1).max(6).optional(), min_sightings: z.number().int().min(1).max(100_000).default(1),
  window_minutes: z.number().int().min(5).max(43_200).default(1440), days: z.number().int().min(1).max(30).default(30),
}).refine((b) => (b.match_kind === 'keywords') === (b.keywords !== undefined), { path: ['keywords'], message: 'a keyword rule lists its keywords, and only it' })
  .refine((b) => (b.match_kind === 'pattern') === (b.pattern !== undefined), { path: ['pattern'], message: 'a pattern rule gives its pattern, and only it' });

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}
async function one(c: PoolClient, sql: string, ...args: unknown[]) {
  const r = (await c.query(sql, args)).rows[0];
  if (!r) throw Problems.notFound();
  return r;
}
function needWorkspace(p: Principal): string {
  if (!p.workspaceId) throw Problems.validation([{ field: 'X-Workspace-Id', message: 'name the workspace' }]);
  return p.workspaceId;
}

const ALERT = `l.id, l.workspace_id, l.severity, l.title, l.status, l.rule_code, l.group_id, l.snoozed_until, l.snoozed_by, l.snooze_reason, l.created_at,
  (SELECT g.suppressed_count FROM intelligence.alert_groups g WHERE g.id = l.group_id) AS duplicates_suppressed`;
const SCHEDULE = `s.id, s.workspace_id, s.name, s.time_zone, s.status, s.created_by, s.created_at, intelligence.on_call_now(s.id) AS on_call_now`;
const SHIFT = 'h.id, h.schedule_id, h.user_id, h.starts_at, h.ends_at, h.created_by, h.created_at, h.cancelled_by, h.cancelled_at';
const POLICY = 'x.id, x.workspace_id, x.name, x.min_severity, x.steps, x.status, x.created_by, x.created_at, x.retired_by, x.retired_at';

/**
 * Alerting (M21 workstream A; migration 0044): snooze, on-call schedules
 * and shifts, escalation policies (the worker pages the person on call
 * through the notifications service), the escalation history of an alert,
 * and the 30-day dry run of a detection rule. Grouping and deduplication are
 * the database's, when an alert is raised.
 */
@Controller('api/v1/intelligence')
export class AlertingController {
  constructor(private readonly db: DbService) {}

  @Post('alerts/:alertId/snooze')
  @HttpCode(200)
  @Roles(...TRIAGE)
  async snooze(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('alertId') id: string, @Body() body: unknown) {
    uuidParam('alertId', id);
    const b = parseBody(Snooze, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const a = await one(c, `SELECT ${ALERT} FROM intelligence.alerts l WHERE l.id = $1`, id);
      await c.query('UPDATE intelligence.alerts SET snoozed_until = $2, snooze_reason = $3 WHERE id = $1', [id, b.until, b.until === null ? null : b.reason]);
      await auditCustomer(c, req, p, { action: b.until === null ? 'intelligence.alert.unsnoozed' : 'intelligence.alert.snoozed', objectType: 'intelligence_alert',
        objectId: id, workspaceId: a.workspace_id, details: { until: b.until, reason: b.reason ?? null } });
      return one(c, `SELECT ${ALERT} FROM intelligence.alerts l WHERE l.id = $1`, id);
    }));
  }

  @Get('alerts/:alertId/escalations')
  @Roles(...TRIAGE, 'auditor')
  async alertEscalations(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('alertId') id: string) {
    uuidParam('alertId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.alerts WHERE id = $1', id);
      return (await c.query(`SELECT e.id, e.alert_id, e.policy_id, e.step_no, e.schedule_id, e.user_id, e.notified_at FROM intelligence.alert_escalations e
        WHERE e.alert_id = $1 ORDER BY e.step_no`, [id])).rows;
    }), { nextCursor: null });
  }

  // ---------------------------------------------------------------- on call
  @Get('on-call-schedules')
  @Roles(...ONCALL_READERS)
  async schedules(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${SCHEDULE} FROM intelligence.on_call_schedules s ORDER BY s.status, s.name LIMIT 200`)).rows), { nextCursor: null });
  }

  @Post('on-call-schedules')
  @Roles(...PLANNERS)
  async createSchedule(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(ScheduleCreate, body);
    const ws = needWorkspace(p);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO intelligence.on_call_schedules (tenant_id, workspace_id, name, time_zone) VALUES ($1, $2, $3, $4) RETURNING id`,
        [p.tenantId, ws, b.name, b.time_zone])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.on_call_schedule.created', objectType: 'on_call_schedule', objectId: id, workspaceId: ws,
        details: { time_zone: b.time_zone } });
      return one(c, `SELECT ${SCHEDULE} FROM intelligence.on_call_schedules s WHERE s.id = $1`, id);
    }));
  }

  @Post('on-call-schedules/:scheduleId/retirement')
  @HttpCode(200)
  @Roles(...PLANNERS)
  async retireSchedule(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('scheduleId') id: string, @Body() body: unknown) {
    uuidParam('scheduleId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const s = await one(c, `SELECT ${SCHEDULE} FROM intelligence.on_call_schedules s WHERE s.id = $1`, id);
      if (s.status === 'retired') throw new ApiProblem(409, 'intelligence.invalid_transition', 'The schedule is retired already');
      const used = (await c.query(`SELECT 1 FROM intelligence.escalation_policies x WHERE x.status = 'active' AND x.steps @> jsonb_build_array(jsonb_build_object('schedule_id', $1::text))`,
        [id])).rowCount;
      if (used) throw new ApiProblem(409, 'intelligence.schedule_in_use', 'An active escalation policy pages this schedule: retire the policy first');
      await c.query(`UPDATE intelligence.on_call_schedules SET status = 'retired' WHERE id = $1`, [id]);
      await auditCustomer(c, req, p, { action: 'intelligence.on_call_schedule.retired', objectType: 'on_call_schedule', objectId: id, workspaceId: s.workspace_id,
        details: { reason: b.reason } });
      return one(c, `SELECT ${SCHEDULE} FROM intelligence.on_call_schedules s WHERE s.id = $1`, id);
    }));
  }

  @Get('on-call-schedules/:scheduleId/shifts')
  @Roles(...ONCALL_READERS)
  async shifts(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('scheduleId') id: string) {
    uuidParam('scheduleId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.on_call_schedules WHERE id = $1', id);
      return (await c.query(`SELECT ${SHIFT} FROM intelligence.on_call_shifts h WHERE h.schedule_id = $1 AND h.ends_at > now() - interval '7 days'
        ORDER BY h.starts_at LIMIT 500`, [id])).rows;
    }), { nextCursor: null });
  }

  @Post('on-call-schedules/:scheduleId/shifts')
  @Roles(...PLANNERS)
  async addShift(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('scheduleId') id: string, @Body() body: unknown) {
    uuidParam('scheduleId', id);
    const b = parseBody(ShiftCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const s = await one(c, 'SELECT id, workspace_id FROM intelligence.on_call_schedules WHERE id = $1', id);
      const sid = (await c.query(`INSERT INTO intelligence.on_call_shifts (tenant_id, workspace_id, schedule_id, user_id, starts_at, ends_at) VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id`, [p.tenantId, s.workspace_id, id, b.user_id, b.starts_at, b.ends_at])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.on_call_shift.planned', objectType: 'on_call_schedule', objectId: id, workspaceId: s.workspace_id,
        details: { shift_id: sid, user_id: b.user_id, starts_at: b.starts_at, ends_at: b.ends_at } });
      return one(c, `SELECT ${SHIFT} FROM intelligence.on_call_shifts h WHERE h.id = $1`, sid);
    }));
  }

  @Post('on-call-shifts/:shiftId/cancellation')
  @HttpCode(200)
  @Roles(...PLANNERS)
  async cancelShift(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('shiftId') id: string) {
    uuidParam('shiftId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const h = await one(c, 'SELECT id, workspace_id, schedule_id, cancelled_at FROM intelligence.on_call_shifts WHERE id = $1', id);
      if (h.cancelled_at) throw new ApiProblem(409, 'intelligence.invalid_transition', 'The shift is cancelled already');
      await c.query('UPDATE intelligence.on_call_shifts SET cancelled_at = now() WHERE id = $1', [id]);
      await auditCustomer(c, req, p, { action: 'intelligence.on_call_shift.cancelled', objectType: 'on_call_schedule', objectId: h.schedule_id, workspaceId: h.workspace_id,
        details: { shift_id: id } });
      return one(c, `SELECT ${SHIFT} FROM intelligence.on_call_shifts h WHERE h.id = $1`, id);
    }));
  }

  // ---------------------------------------------------------------- escalation policies
  @Get('escalation-policies')
  @Roles(...ONCALL_READERS)
  async policies(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${POLICY} FROM intelligence.escalation_policies x ORDER BY x.status, x.created_at DESC LIMIT 200`)).rows), { nextCursor: null });
  }

  @Post('escalation-policies')
  @Roles(...PLANNERS)
  async createPolicy(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(PolicyCreate, body);
    const ws = needWorkspace(p);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      if ((await c.query(`SELECT 1 FROM intelligence.escalation_policies WHERE workspace_id = $1 AND status = 'active'`, [ws])).rowCount) {
        throw new ApiProblem(409, 'intelligence.policy_active', 'The workspace has an active escalation policy: retire it first');
      }
      const id = (await c.query(`INSERT INTO intelligence.escalation_policies (tenant_id, workspace_id, name, min_severity, steps) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [p.tenantId, ws, b.name, b.min_severity, JSON.stringify(b.steps)])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.escalation_policy.created', objectType: 'escalation_policy', objectId: id, workspaceId: ws,
        details: { min_severity: b.min_severity, steps: b.steps } });
      return one(c, `SELECT ${POLICY} FROM intelligence.escalation_policies x WHERE x.id = $1`, id);
    }));
  }

  @Post('escalation-policies/:policyId/retirement')
  @HttpCode(200)
  @Roles(...PLANNERS)
  async retirePolicy(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('policyId') id: string, @Body() body: unknown) {
    uuidParam('policyId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const x = await one(c, `SELECT ${POLICY} FROM intelligence.escalation_policies x WHERE x.id = $1`, id);
      if (x.status === 'retired') throw new ApiProblem(409, 'intelligence.invalid_transition', 'The policy is retired already');
      await c.query(`UPDATE intelligence.escalation_policies SET status = 'retired' WHERE id = $1`, [id]);
      await auditCustomer(c, req, p, { action: 'intelligence.escalation_policy.retired', objectType: 'escalation_policy', objectId: id, workspaceId: x.workspace_id,
        details: { reason: b.reason } });
      return one(c, `SELECT ${POLICY} FROM intelligence.escalation_policies x WHERE x.id = $1`, id);
    }));
  }

  // ---------------------------------------------------------------- the dry run
  /** What a detection rule would have found over the last days (at most 30) of the workspace's topic-level observations. Nothing is written but the audit. */
  @Post('threat-rules/dry-run')
  @HttpCode(200)
  @Roles(...RULE_WRITERS)
  async dryRun(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(DryRun, body);
    const ws = needWorkspace(p);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = (await c.query('SELECT intelligence.dry_run_threat_rule($1, $2, $3, $4, $5, $6, $7) AS r',
        [b.match_kind, b.keywords ?? null, b.pattern ?? null, b.max_credibility ?? null, b.min_sightings, b.window_minutes, b.days])).rows[0].r;
      const byDay: Record<string, number> = {};
      for (const t of r.alert_times as string[]) { const d = t.slice(0, 10); byDay[d] = (byDay[d] ?? 0) + 1; }
      await auditCustomer(c, req, p, { action: 'intelligence.threat_rule.dry_run', objectType: 'threat_rule', objectId: null, workspaceId: ws,
        details: { match_kind: b.match_kind, days: b.days, matched: r.observations_matched, alerts: r.alerts } });
      return { ...r, alerts_by_day: Object.entries(byDay).map(([day, alerts]) => ({ day, alerts })) };
    }));
  }
}
