import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { parseDateRange } from '../http/date-range';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';

const SEVERITIES = ['SEV1', 'SEV2', 'SEV3', 'SEV4'] as const;
const STATUSES = ['declared', 'responding', 'stabilised', 'resolved', 'closed'] as const;
const CATEGORIES = ['public_safety', 'disinformation', 'account_compromise', 'unauthorised_publication', 'data_breach', 'service_outage',
  'threat_to_staff', 'other'] as const;
/** The actions people log. The declaration and every change are logged by the database (migration 0022). */
const ACTIONS = ['containment', 'communication', 'escalation', 'decision', 'note'] as const;
const text = (min: number, max: number) => z.string().trim().min(min).max(max);

const IncidentCreate = z.strictObject({
  workspace_id: z.guid(), incident_number: text(1, 100), title: text(3, 300), severity: z.enum(SEVERITIES), category: z.enum(CATEGORIES),
  commander_id: z.guid(), case_id: z.guid().optional(),
});
const IncidentUpdate = z.strictObject({
  title: text(3, 300).optional(), severity: z.enum(SEVERITIES).optional(), status: z.enum(STATUSES).optional(), commander_id: z.guid().optional(),
  review_due: z.iso.date().optional(), reason: text(5, 2000),
}).refine((b) => Object.keys(b).some((k) => k !== 'reason'), 'names a change');
const ActionCreate = z.strictObject({ action_type: z.enum(ACTIONS), description: text(3, 4000) });

const INCIDENT = `i.id, i.workspace_id, i.incident_number, i.title, i.severity, i.category, i.case_id, i.commander_id, i.status, i.declared_at,
  i.declared_by, i.acknowledge_by, i.acknowledged_at, i.resolved_at, to_char(i.review_due, 'YYYY-MM-DD') AS review_due, i.closed_at, i.closed_by, i.updated_at,
  (i.status = 'declared' AND now() > i.acknowledge_by) AS acknowledge_overdue,
  (i.status = 'resolved' AND i.review_due IS NOT NULL AND current_date > i.review_due) AS review_overdue`;
const ACTION = 'a.id::text AS id, a.incident_id, a.action_type, a.description, a.actor_id, a.occurred_at';

/** Everyone who may follow an incident: coordinators, the analysts who feed it, auditors, and case investigators who command one on their case. */
const READERS = ['incident_coordinator', 'analyst', 'auditor', 'case_investigator'];
/** Who may change an incident or log an action: the database allows the commander or a coordinator. */
const RESPONDERS = ['incident_coordinator', 'case_investigator'];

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
const actionRow = (r: Record<string, unknown>) => ({ ...r, id: Number(r.id) });

/**
 * Incident management (specification 19 §7; ADR-0034; I-017). Who declares,
 * commands and changes an incident, its lifecycle, the acknowledgement
 * target and the review before closure are the database's rules
 * (migration 0022), which also writes the log of every change with the
 * reason given here. This layer validates, audits and emits events.
 */
@Controller('api/v1/intelligence')
export class IncidentsController {
  constructor(private readonly db: DbService) {}

  @Post('incidents')
  @Roles('incident_coordinator')
  async declare(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(IncidentCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO intelligence.incidents (tenant_id, workspace_id, incident_number, title, severity, category, commander_id, case_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [p.tenantId, b.workspace_id, b.incident_number, b.title, b.severity, b.category, b.commander_id, b.case_id ?? null])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.incident.declared', objectType: 'incident', objectId: id, workspaceId: b.workspace_id,
        details: { incident_number: b.incident_number, severity: b.severity, category: b.category, commander_id: b.commander_id, case_id: b.case_id ?? null },
        event: { type: 'incident.declared', aggregateId: id, payload: { incident_id: id, severity: b.severity, category: b.category, commander_id: b.commander_id } } });
      return one(c, `SELECT ${INCIDENT} FROM intelligence.incidents i WHERE i.id = $1`, id);
    }));
  }

  @Get('incidents')
  @Roles(...READERS)
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    const severity = q.severity === undefined ? null : String(q.severity);
    if (status !== null && !(STATUSES as readonly string[]).includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a status' }]);
    if (severity !== null && !(SEVERITIES as readonly string[]).includes(severity)) throw Problems.validation([{ field: '/severity', message: 'is not a severity' }]);
    const { from, to } = parseDateRange(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${INCIDENT} FROM intelligence.incidents i WHERE ($1::uuid IS NULL OR i.id > $1::uuid) AND ($2::text IS NULL OR i.status = $2)
         AND ($3::text IS NULL OR i.severity = $3) AND ($5::timestamptz IS NULL OR i.declared_at >= $5) AND ($6::timestamptz IS NULL OR i.declared_at < $6)
       ORDER BY i.id LIMIT $4`, [after, status, severity, limit + 1, from, to])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('incidents/:incidentId')
  @Roles(...READERS)
  async get(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('incidentId') id: string) {
    uuidParam('incidentId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${INCIDENT} FROM intelligence.incidents i WHERE i.id = $1`, id)));
  }

  /** Change severity, status, commander, title or the review date. Every change gives its reason, which the database logs. */
  @Patch('incidents/:incidentId')
  @Roles(...RESPONDERS)
  async update(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('incidentId') id: string, @Body() body: unknown) {
    uuidParam('incidentId', id);
    const b = parseBody(IncidentUpdate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await one(c, `SELECT ${INCIDENT} FROM intelligence.incidents i WHERE i.id = $1`, id);
      await c.query(`SELECT set_config('thyron.change_reason', $1, true)`, [b.reason]);
      await c.query(`UPDATE intelligence.incidents SET title = COALESCE($2, title), severity = COALESCE($3, severity), status = COALESCE($4, status),
          commander_id = COALESCE($5, commander_id), review_due = COALESCE($6::date, review_due) WHERE id = $1`,
        [id, b.title ?? null, b.severity ?? null, b.status ?? null, b.commander_id ?? null, b.review_due ?? null]);
      const now = await one(c, `SELECT ${INCIDENT} FROM intelligence.incidents i WHERE i.id = $1`, id);
      await auditCustomer(c, req, p, { action: now.status !== cur.status ? `intelligence.incident.${now.status}` : 'intelligence.incident.updated',
        objectType: 'incident', objectId: id, workspaceId: cur.workspace_id,
        details: { reason: b.reason, from: { severity: cur.severity, status: cur.status, commander_id: cur.commander_id, review_due: cur.review_due },
          to: { severity: now.severity, status: now.status, commander_id: now.commander_id, review_due: now.review_due } } });
      const emit = async (type: string, payload: Record<string, unknown>) => auditCustomer(c, req, p, {
        action: `intelligence.${type}`, objectType: 'incident', objectId: id, workspaceId: cur.workspace_id, details: payload,
        event: { type, aggregateId: id, payload } });
      if (now.severity !== cur.severity) await emit('incident.severity.changed', { incident_id: id, previous_severity: cur.severity, severity: now.severity });
      if (now.status === 'closed') await emit('incident.closed', { incident_id: id, resolved_at: now.resolved_at, review_due: now.review_due });
      return now;
    }));
  }

  @Post('incidents/:incidentId/actions')
  @Roles(...RESPONDERS)
  async act(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('incidentId') id: string, @Body() body: unknown) {
    uuidParam('incidentId', id);
    const b = parseBody(ActionCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const inc = await one(c, 'SELECT id, workspace_id FROM intelligence.incidents WHERE id = $1', id);
      const row = (await c.query(`INSERT INTO intelligence.incident_actions (tenant_id, workspace_id, incident_id, action_type, description, actor_id)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${ACTION.replaceAll('a.', '')}`,
        [p.tenantId, inc.workspace_id, id, b.action_type, b.description, p.userId])).rows[0];
      await auditCustomer(c, req, p, { action: 'intelligence.incident.action_logged', objectType: 'incident', objectId: id, workspaceId: inc.workspace_id,
        details: { action_id: Number(row.id), action_type: b.action_type } });
      return actionRow(row);
    }));
  }

  /** The append-only log: the declaration, every change with its reason, and the actions people logged. */
  @Get('incidents/:incidentId/actions')
  @Roles(...READERS)
  async actions(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('incidentId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('incidentId', id);
    const { limit, after } = parsePage(q, 'int');
    const rows = await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.incidents WHERE id = $1', id);
      return (await c.query(`SELECT ${ACTION} FROM intelligence.incident_actions a WHERE a.incident_id = $1 AND ($2::bigint IS NULL OR a.id > $2::bigint)
        ORDER BY a.id LIMIT $3`, [id, after, limit + 1])).rows.map(actionRow);
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => String(r.id));
    return envelope(req, page, { nextCursor });
  }
}
