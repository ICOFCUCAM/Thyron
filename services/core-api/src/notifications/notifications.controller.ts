import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { CurrentPrincipal, CurrentStaff, Staff } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import type { StaffPrincipal } from '../auth/staff';
import { DbService, type DbContext } from '../db/db.service';
import { StaffDbService } from '../db/staff-db.service';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
const KIND = /^[a-z][a-z_]*(\.[a-z_]+)+$/;
const Preference = z.strictObject({ in_app: z.boolean(), email: z.boolean() });

function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}
function unreadQuery(q: Record<string, unknown>): boolean | null {
  if (q.unread === undefined) return null;
  if (q.unread !== 'true' && q.unread !== 'false') throw Problems.validation([{ field: '/unread', message: 'must be true or false' }]);
  return q.unread === 'true';
}

const NOTICE = 'n.id, n.workspace_id, n.kind, n.severity, n.subject_type, n.subject_id, n.params, n.created_at, n.read_at';

/**
 * The notification centre (migration 0038): every signed-in person reads
 * their own notices (in the workspace they work in, and the tenant-wide
 * ones), marks them read and chooses, per kind, whether they arrive in the
 * application and by e-mail. A SEV1 or SEV2 incident always arrives in the
 * application. The text is the application's, in the reader's language.
 */
@Controller('api/v1/notifications')
export class NotificationsController {
  constructor(private readonly db: DbService) {}

  @Get()
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const unread = unreadQuery(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${NOTICE} FROM notifications.notifications n
        WHERE ($1::uuid IS NULL OR (n.created_at, n.id) < (SELECT x.created_at, x.id FROM notifications.notifications x WHERE x.id = $1::uuid))
          AND ($2::boolean IS NULL OR (n.read_at IS NULL) = $2)
        ORDER BY n.created_at DESC, n.id DESC LIMIT $3`, [after, unread, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('summary')
  async summary(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = (await c.query(`SELECT count(*) FILTER (WHERE read_at IS NULL)::int AS unread,
          count(*) FILTER (WHERE read_at IS NULL AND severity = 'critical')::int AS unread_critical FROM notifications.notifications`)).rows[0];
      return { unread: r.unread, unread_critical: r.unread_critical };
    }));
  }

  @Post(':notificationId/read')
  @HttpCode(200)
  async read(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('notificationId') id: string) {
    uuidParam('notificationId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await c.query('UPDATE notifications.notifications SET read_at = now() WHERE id = $1 AND read_at IS NULL', [id]);
      const r = (await c.query(`SELECT ${NOTICE} FROM notifications.notifications n WHERE n.id = $1`, [id])).rows[0];
      if (!r) throw Problems.notFound();
      return r;
    }));
  }

  @Post('read-all')
  @HttpCode(200)
  async readAll(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = await c.query('UPDATE notifications.notifications SET read_at = now() WHERE read_at IS NULL');
      return { marked: r.rowCount ?? 0 };
    }));
  }

  /** Every kind, with its default and the caller's choice. */
  @Get('preferences')
  async preferences(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT r.kind, (array_agg(r.severity ORDER BY CASE r.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END))[1] AS severity, bool_or(r.mandatory) AS mandatory, bool_or(r.email_default) AS email_default,
              COALESCE(bool_or(p.in_app), true) AS in_app, COALESCE(bool_or(p.email), bool_or(r.email_default)) AS email, (count(p.id) > 0) AS chosen
         FROM notifications.rules r LEFT JOIN notifications.preferences p ON p.kind = r.kind AND p.user_id = $1 AND p.tenant_id = $2
        GROUP BY r.kind ORDER BY r.kind`, [p.userId, p.tenantId])).rows));
  }

  @Put('preferences/:kind')
  async setPreference(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('kind') kind: string, @Body() body: unknown) {
    // The body first: a body naming the tenant or an actor is refused as such (S-007).
    const b = parseBody(Preference, body);
    if (!KIND.test(kind) || kind.length > 100) throw Problems.validation([{ field: 'kind', message: 'is not a notification kind' }]);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `INSERT INTO notifications.preferences (tenant_id, user_id, kind, in_app, email) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, user_id, kind) DO UPDATE SET in_app = EXCLUDED.in_app, email = EXCLUDED.email
       RETURNING kind, in_app, email, updated_at`, [p.tenantId, p.userId, kind, b.in_app, b.email])).rows[0]));
  }
}

const STAFF_READERS = ['platform_super_admin', 'platform_operator', 'national_admin', 'commercial_admin'];
const STAFF_NOTICE = 'n.id, n.kind, n.severity, n.subject_type, n.subject_id, n.params, n.created_at, n.read_at';

/** THYRON staff's own notices: dead letters, access requests and their decisions (migration 0038). */
@Controller('api/v1/global/notifications')
export class StaffNotificationsController {
  constructor(private readonly staffDb: StaffDbService) {}

  @Get()
  @Staff(...STAFF_READERS)
  async list(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const unread = unreadQuery(q);
    const rows = await this.staffDb.tx(s, async (c) => (await c.query(
      `SELECT ${STAFF_NOTICE} FROM global.staff_notifications n
        WHERE ($1::uuid IS NULL OR (n.created_at, n.id) < (SELECT x.created_at, x.id FROM global.staff_notifications x WHERE x.id = $1::uuid))
          AND ($2::boolean IS NULL OR (n.read_at IS NULL) = $2)
        ORDER BY n.created_at DESC, n.id DESC LIMIT $3`, [after, unread, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('summary')
  @Staff(...STAFF_READERS)
  async summary(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.staffDb.tx(s, async (c) => (await c.query(
      `SELECT count(*) FILTER (WHERE read_at IS NULL)::int AS unread,
              count(*) FILTER (WHERE read_at IS NULL AND severity = 'critical')::int AS unread_critical FROM global.staff_notifications`)).rows[0]));
  }

  @Post(':notificationId/read')
  @HttpCode(200)
  @Staff(...STAFF_READERS)
  async read(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('notificationId') id: string) {
    uuidParam('notificationId', id);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      await c.query('UPDATE global.staff_notifications SET read_at = now() WHERE id = $1 AND read_at IS NULL', [id]);
      const r = (await c.query(`SELECT ${STAFF_NOTICE} FROM global.staff_notifications n WHERE n.id = $1`, [id])).rows[0];
      if (!r) throw Problems.notFound();
      return r;
    }));
  }

  @Post('read-all')
  @HttpCode(200)
  @Staff(...STAFF_READERS)
  async readAll(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.staffDb.tx(s, async (c) => ({ marked: (await c.query('UPDATE global.staff_notifications SET read_at = now() WHERE read_at IS NULL')).rowCount ?? 0 })));
  }
}
