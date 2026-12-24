import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, CurrentStaff, Staff } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import type { StaffPrincipal } from '../auth/staff';
import { DbService, type DbContext } from '../db/db.service';
import { StaffDbService } from '../db/staff-db.service';
import { auditStaff } from '../global/staff-actions';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';

export const PRIORITIES = ['sev1', 'sev2', 'sev3', 'sev4'] as const;
export const TICKET_STATUSES = ['new', 'open', 'pending_customer', 'resolved', 'closed'] as const;
export const CATEGORIES = ['outage', 'defect', 'question', 'access', 'data_request', 'security'] as const;
const PLATFORM = ['platform_super_admin', 'platform_operator'];

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
const uuidParam = (field: string, v: string) => {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
};

const Open = z.strictObject({
  subject: z.string().trim().min(5).max(200), description: z.string().trim().min(10).max(10000), priority: z.enum(PRIORITIES),
  category: z.enum(CATEGORIES).default('question'), contains_personal_data: z.boolean().default(false),
});
const StaffOpen = Open.extend({ tenant_id: z.guid() });
const Message = z.strictObject({ body: z.string().trim().min(1).max(10000) });
const StaffMessage = Message.extend({ internal: z.boolean().default(false) });
const Change = z.strictObject({
  status: z.enum(TICKET_STATUSES).optional(), priority: z.enum(PRIORITIES).optional(), assigned_to: z.guid().nullable().optional(),
}).refine((b) => b.status !== undefined || b.priority !== undefined || b.assigned_to !== undefined, 'change at least one of status, priority and assigned_to');
const Escalation = z.strictObject({ reason: z.string().trim().min(5).max(500) });
const IncidentLink = z.strictObject({ status_incident_id: z.guid().nullable() });

/** What a customer reads of a ticket: never THYRON's internal timers of a placeholder level, nor the assignee. */
const CUSTOMER_TICKET = `t.id, t.number, 'TKT-' || lpad(t.number::text, 6, '0') AS reference, t.workspace_id, t.subject, t.description, t.priority, t.status,
  t.category, t.channel, t.opened_by_user, t.contains_personal_data, t.edition, t.service_level_status, t.first_response_at, t.escalation_level,
  t.status_incident_id, t.created_at, t.updated_at, t.resolved_at, t.closed_at`;
/** What staff read: the whole ticket, with its customer and timers. */
const STAFF_TICKET = `t.*, 'TKT-' || lpad(t.number::text, 6, '0') AS reference, tn.legal_name AS tenant_name,
  CASE WHEN t.status IN ('resolved', 'closed') THEN 'stopped'
       WHEN t.first_response_at IS NULL AND now() > t.response_due_at THEN 'response_breached'
       WHEN t.first_response_at IS NULL THEN 'response_running'
       WHEN t.next_update_due_at IS NOT NULL AND now() > t.next_update_due_at THEN 'update_breached'
       WHEN t.next_update_due_at IS NOT NULL THEN 'update_running'
       ELSE 'met' END AS sla_state`;

async function customerTicket(c: PoolClient, id: string) {
  const t = (await c.query(`SELECT ${CUSTOMER_TICKET} FROM organisation.support_tickets t WHERE t.id = $1`, [id])).rows[0];
  if (!t) throw Problems.notFound();
  const timers = (await c.query('SELECT * FROM organisation.support_ticket_timers($1)', [id])).rows[0] ?? {};
  const events = (await c.query(`SELECT id, kind, body, from_value, to_value, actor_type, created_at FROM organisation.support_ticket_events
                                  WHERE ticket_id = $1 AND kind NOT IN ('assignment') ORDER BY created_at, id`, [id])).rows;
  return { ...t, response_due_at: timers.response_due_at ?? null, next_update_due_at: timers.next_update_due_at ?? null,
    response_breached: timers.response_breached ?? null, events };
}

/**
 * Support tickets (M22, migration 0068), for the customer: any person of
 * the customer opens a ticket; who opened it, the tenant owners and the
 * workspace's client administrators follow it. The due times are shown
 * only once the owner approved the edition's service level. Every change is
 * in the customer's audit chain.
 */
@Controller('api/v1/support')
export class SupportController {
  constructor(private readonly db: DbService) {}

  @Get('tickets')
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !(TICKET_STATUSES as readonly string[]).includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a ticket status' }]);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${CUSTOMER_TICKET} FROM organisation.support_tickets t
        WHERE ($1::uuid IS NULL OR (t.created_at, t.id) < (SELECT x.created_at, x.id FROM organisation.support_tickets x WHERE x.id = $1::uuid))
          AND ($2::text IS NULL OR t.status = $2)
        ORDER BY t.created_at DESC, t.id DESC LIMIT $3`, [after, status, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('tickets')
  async open(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(Open, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query<{ id: string }>('SELECT organisation.open_support_ticket($1, $2, $3, $4, $5) AS id',
        [b.subject, b.description, b.priority, b.category, b.contains_personal_data])).rows[0]!.id;
      await auditCustomer(c, req, p, { action: 'support.ticket.opened', objectType: 'support_ticket', objectId: id, workspaceId: p.scope === 'tenant' ? null : p.workspaceId,
        details: { priority: b.priority, category: b.category, contains_personal_data: b.contains_personal_data } });
      return customerTicket(c, id);
    }));
  }

  @Get('tickets/:ticketId')
  async get(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('ticketId') id: string) {
    uuidParam('ticketId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => customerTicket(c, id)));
  }

  @Post('tickets/:ticketId/messages')
  async message(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('ticketId') id: string, @Body() body: unknown) {
    uuidParam('ticketId', id);
    const b = parseBody(Message, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await c.query('SELECT organisation.support_customer_message($1, $2)', [id, b.body]);
      await auditCustomer(c, req, p, { action: 'support.ticket.message_added', objectType: 'support_ticket', objectId: id, details: { length: b.body.length } });
      return customerTicket(c, id);
    }));
  }

  @Post('tickets/:ticketId/closure')
  @HttpCode(200)
  async close(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('ticketId') id: string) {
    uuidParam('ticketId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await c.query('SELECT organisation.support_customer_close($1)', [id]);
      await auditCustomer(c, req, p, { action: 'support.ticket.closed', objectType: 'support_ticket', objectId: id });
      return customerTicket(c, id);
    }));
  }
}

async function staffTicket(c: PoolClient, id: string, withNotes: boolean) {
  const t = (await c.query(`SELECT ${STAFF_TICKET} FROM organisation.support_tickets t JOIN organisation.tenants tn ON tn.id = t.tenant_id WHERE t.id = $1`, [id])).rows[0];
  if (!t) throw Problems.notFound();
  const events = (await c.query(`SELECT id, kind, body, from_value, to_value, actor_type, actor_id, created_at FROM organisation.support_ticket_events
                                  WHERE ticket_id = $1 ORDER BY created_at, id`, [id])).rows;
  const notes = withNotes ? (await c.query('SELECT id, body, operator_id, created_at FROM organisation.support_ticket_notes WHERE ticket_id = $1 ORDER BY created_at, id', [id])).rows : [];
  return { ...t, events, notes };
}

/**
 * Support tickets for THYRON staff (M22, migration 0068): every customer's
 * tickets with their SLA timers (from the edition's service level; a
 * placeholder level is marked as such), assignment, priority and status,
 * messages to the customer and internal notes, escalation and links to
 * status-page incidents. Every change is in the platform audit chain.
 */
@Controller('api/v1/global/support')
export class StaffSupportController {
  constructor(private readonly staffDb: StaffDbService) {}

  @Get('tickets')
  @Staff(...PLATFORM)
  async list(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['active', ...TICKET_STATUSES].includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a ticket status' }]);
    const priority = q.priority === undefined ? null : String(q.priority);
    if (priority !== null && !(PRIORITIES as readonly string[]).includes(priority)) throw Problems.validation([{ field: '/priority', message: 'is not a priority' }]);
    const tenant = q.tenant_id === undefined ? null : uuidParam('/tenant_id', String(q.tenant_id));
    const assignee = q.assigned_to === undefined ? null : uuidParam('/assigned_to', String(q.assigned_to));
    const rows = await this.staffDb.tx(s, async (c) => (await c.query(
      `SELECT ${STAFF_TICKET} FROM organisation.support_tickets t JOIN organisation.tenants tn ON tn.id = t.tenant_id
        WHERE ($1::uuid IS NULL OR (t.created_at, t.id) < (SELECT x.created_at, x.id FROM organisation.support_tickets x WHERE x.id = $1::uuid))
          AND ($2::text IS NULL OR ($2 = 'active' AND t.status NOT IN ('resolved', 'closed')) OR t.status = $2)
          AND ($3::text IS NULL OR t.priority = $3) AND ($4::uuid IS NULL OR t.tenant_id = $4) AND ($5::uuid IS NULL OR t.assigned_to = $5)
        ORDER BY t.created_at DESC, t.id DESC LIMIT $6`, [after, status, priority, tenant, assignee, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('tickets')
  @Staff(...PLATFORM)
  async open(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(StaffOpen, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const id = (await c.query<{ id: string }>('SELECT organisation.staff_open_support_ticket($1, $2, $3, $4, $5, $6) AS id',
        [b.tenant_id, b.subject, b.description, b.priority, b.category, b.contains_personal_data])).rows[0]!.id;
      await auditStaff(c, req, s, { action: 'global.support.ticket_opened', objectType: 'support_ticket', objectId: id,
        details: { tenant_id: b.tenant_id, priority: b.priority, category: b.category } });
      return staffTicket(c, id, true);
    }));
  }

  @Get('assignees')
  @Staff(...PLATFORM)
  async assignees(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.staffDb.tx(s, async (c) => (await c.query('SELECT * FROM organisation.support_assignees()')).rows));
  }

  @Get('tickets/:ticketId')
  @Staff(...PLATFORM)
  async get(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('ticketId') id: string) {
    uuidParam('ticketId', id);
    return envelope(req, await this.staffDb.tx(s, (c) => staffTicket(c, id, true)));
  }

  @Post('tickets/:ticketId/changes')
  @HttpCode(200)
  @Staff(...PLATFORM)
  async change(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('ticketId') id: string, @Body() body: unknown) {
    uuidParam('ticketId', id);
    const b = parseBody(Change, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const before = (await c.query('SELECT tenant_id, status, priority, assigned_to FROM organisation.support_tickets WHERE id = $1', [id])).rows[0];
      if (!before) throw Problems.notFound();
      await c.query('SELECT organisation.staff_update_support_ticket($1, $2, $3, $4, $5)',
        [id, b.status ?? null, b.priority ?? null, b.assigned_to ?? null, b.assigned_to === null]);
      await auditStaff(c, req, s, { action: 'global.support.ticket_changed', objectType: 'support_ticket', objectId: id,
        details: { tenant_id: before.tenant_id, from: { status: before.status, priority: before.priority, assigned_to: before.assigned_to },
          to: { status: b.status, priority: b.priority, assigned_to: b.assigned_to } } });
      return staffTicket(c, id, true);
    }));
  }

  @Post('tickets/:ticketId/messages')
  @Staff(...PLATFORM)
  async message(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('ticketId') id: string, @Body() body: unknown) {
    uuidParam('ticketId', id);
    const b = parseBody(StaffMessage, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      await c.query('SELECT organisation.staff_support_message($1, $2, $3)', [id, b.body, b.internal]);
      const t = (await c.query('SELECT tenant_id FROM organisation.support_tickets WHERE id = $1', [id])).rows[0];
      await auditStaff(c, req, s, { action: b.internal ? 'global.support.note_added' : 'global.support.message_sent', objectType: 'support_ticket', objectId: id,
        details: { tenant_id: t?.tenant_id, length: b.body.length } });
      return staffTicket(c, id, true);
    }));
  }

  @Post('tickets/:ticketId/escalation')
  @HttpCode(200)
  @Staff(...PLATFORM)
  async escalate(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('ticketId') id: string, @Body() body: unknown) {
    uuidParam('ticketId', id);
    const b = parseBody(Escalation, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const level = (await c.query<{ l: number }>('SELECT organisation.staff_escalate_support_ticket($1, $2) AS l', [id, b.reason])).rows[0]!.l;
      const t = (await c.query('SELECT tenant_id FROM organisation.support_tickets WHERE id = $1', [id])).rows[0];
      await auditStaff(c, req, s, { action: 'global.support.ticket_escalated', objectType: 'support_ticket', objectId: id, reason: b.reason,
        details: { tenant_id: t?.tenant_id, level } });
      return staffTicket(c, id, true);
    }));
  }

  @Put('tickets/:ticketId/status-incident')
  @Staff(...PLATFORM)
  async link(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('ticketId') id: string, @Body() body: unknown) {
    uuidParam('ticketId', id);
    const b = parseBody(IncidentLink, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      await c.query('SELECT organisation.staff_link_support_incident($1, $2)', [id, b.status_incident_id]);
      const t = (await c.query('SELECT tenant_id FROM organisation.support_tickets WHERE id = $1', [id])).rows[0];
      await auditStaff(c, req, s, { action: 'global.support.incident_linked', objectType: 'support_ticket', objectId: id,
        details: { tenant_id: t?.tenant_id, status_incident_id: b.status_incident_id } });
      return staffTicket(c, id, true);
    }));
  }
}
