import { Body, Controller, Delete, Get, HttpCode, Inject, Optional, Param, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Credential, CurrentPrincipal } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, setContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { ctxOf, featureOff, one, publicBase, uuidParam } from './common';
import { buildCalendar, type CalendarItem } from './ical';
import { checkUrlShape, OutboundRefused } from './outbound';
import { PUSH_SENDER } from './runner';
import { issueSecret, secretHash, secretKind } from './secrets';
import type { WebPushSender } from './webpush';

const b64url = (min: number, max: number) => z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${min},${max}}$`));
const DeviceCreate = z.strictObject({ endpoint: z.string().max(2000), keys: z.strictObject({ p256dh: b64url(80, 100), auth: b64url(16, 32) }),
  device_label: z.string().trim().min(1).max(100).optional() });
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const PushSettings = z.strictObject({ quiet_start: time.nullable(), quiet_end: time.nullable(), time_zone: z.string().min(1).max(64).nullable(),
  mandatory_breaks_quiet: z.boolean() }).refine((b) => (b.quiet_start === null) === (b.quiet_end === null), 'quiet hours have a start and an end')
  .refine((b) => b.quiet_start === null || b.time_zone !== null, 'quiet hours name their time zone');
const FeedCreate = z.strictObject({ name: z.string().trim().min(1).max(100), kinds: z.array(z.enum(['publications', 'authorisation_expiries'])).min(1).max(2),
  workspace_id: z.guid().nullable().optional() });

const FEED = 'f.id, f.workspace_id, f.name, f.kinds, f.created_at, f.rotated_at, f.revoked_at, f.last_used_at';
/** Roles that see scheduled publications in the app, and legal authorisations; a feed lists only what its person's roles see. */
const PUBLICATION_ROLES = ['content_creator', 'editorial_manager', 'publishing_operator', 'client_admin', 'tenant_owner', 'tenant_operator'];
const AUTHORISATION_ROLES = ['authorisation_officer', 'case_investigator', 'compliance_officer', 'tenant_owner'];

/**
 * A person's own channels (M21): Web Push devices and quiet hours (review
 * item 186), and their calendar feeds (item 189). Each person manages only
 * their own (row-level security, migration 0054). Push is off until the
 * country's configuration switches `web_push` on (D-43) and the deployment
 * has its VAPID keys.
 */
@Controller('api/v1')
export class PersonalController {
  constructor(private readonly db: DbService, @Optional() @Inject(PUSH_SENDER) private readonly push: WebPushSender | null = null) {}

  @Get('notifications/push')
  async pushStatus(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const on = (await c.query('SELECT national.feature_switch($1, $2) AS on', [p.tenantId, 'web_push'])).rows[0].on as boolean;
      const devices = (await c.query(`SELECT id, device_label, created_at, last_push_at, revoked_at, revoke_reason FROM notifications.push_subscriptions
        ORDER BY created_at DESC LIMIT 20`)).rows;
      const settings = (await c.query(`SELECT to_char(quiet_start, 'HH24:MI') AS quiet_start, to_char(quiet_end, 'HH24:MI') AS quiet_end, time_zone,
        mandatory_breaks_quiet FROM notifications.push_settings`)).rows[0] ?? { quiet_start: null, quiet_end: null, time_zone: null, mandatory_breaks_quiet: true };
      return { available: on && this.push !== null, switched_on: on, vapid_public_key: on && this.push ? this.push.publicKey : null, devices, settings };
    }));
  }

  @Post('notifications/push/devices')
  async subscribe(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(DeviceCreate, body);
    try { checkUrlShape(b.endpoint); } catch (e) {
      if (e instanceof OutboundRefused) throw Problems.validation([{ field: '/endpoint', message: e.message }]);
      throw e;
    }
    if (!this.push) throw featureOff('notifications.push_off', 'This deployment sends no push notifications.');
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO notifications.push_subscriptions (tenant_id, user_id, endpoint, p256dh, auth_secret, device_label)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [p.tenantId, p.userId, b.endpoint, b.keys.p256dh, b.keys.auth, b.device_label ?? null])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'notifications.push.subscribed', objectType: 'push_subscription', objectId: id, details: { device_label: b.device_label ?? null } });
      return one(c, 'SELECT id, device_label, created_at, last_push_at, revoked_at, revoke_reason FROM notifications.push_subscriptions WHERE id = $1', id);
    }));
  }

  @Delete('notifications/push/devices/:deviceId')
  @HttpCode(204)
  async unsubscribe(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('deviceId') id: string) {
    uuidParam('deviceId', id);
    await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, `UPDATE notifications.push_subscriptions SET revoked_at = now(), revoke_reason = 'person' WHERE id = $1 AND revoked_at IS NULL RETURNING id`, id);
      await auditCustomer(c, req, p, { action: 'notifications.push.unsubscribed', objectType: 'push_subscription', objectId: id });
    });
  }

  @Put('notifications/push/settings')
  async pushSettings(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(PushSettings, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await c.query(`INSERT INTO notifications.push_settings (tenant_id, user_id, quiet_start, quiet_end, time_zone, mandatory_breaks_quiet)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (tenant_id, user_id) DO UPDATE SET quiet_start = EXCLUDED.quiet_start, quiet_end = EXCLUDED.quiet_end,
        time_zone = EXCLUDED.time_zone, mandatory_breaks_quiet = EXCLUDED.mandatory_breaks_quiet`,
        [p.tenantId, p.userId, b.quiet_start, b.quiet_end, b.time_zone, b.mandatory_breaks_quiet]);
      return one(c, `SELECT to_char(quiet_start, 'HH24:MI') AS quiet_start, to_char(quiet_end, 'HH24:MI') AS quiet_end, time_zone, mandatory_breaks_quiet
        FROM notifications.push_settings`);
    }));
  }

  // ---------------------------------------------------------------- calendar feeds
  @Get('calendar-feeds')
  async feeds(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(`SELECT ${FEED} FROM organisation.calendar_feeds f
      ORDER BY f.created_at DESC LIMIT 20`)).rows));
  }

  @Post('calendar-feeds')
  async addFeed(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(FeedCreate, body);
    const s = issueSecret('calendar_feed');
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO organisation.calendar_feeds (tenant_id, user_id, workspace_id, name, kinds, secret_sha256)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [p.tenantId, p.userId, b.workspace_id ?? null, b.name, [...new Set(b.kinds)], s.sha256])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'collaboration.calendar_feed.created', objectType: 'calendar_feed', objectId: id, details: { kinds: b.kinds } });
      // The address holds the secret: shown once, here.
      return { ...(await one(c, `SELECT ${FEED} FROM organisation.calendar_feeds f WHERE f.id = $1`, id)), url: `${publicBase(req)}/api/v1/calendar-feeds/ics/${s.secret}` };
    }));
  }

  @Post('calendar-feeds/:feedId/rotate')
  async rotateFeed(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('feedId') id: string) {
    uuidParam('feedId', id);
    const s = issueSecret('calendar_feed');
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'UPDATE organisation.calendar_feeds SET secret_sha256 = $2, rotated_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id', id, s.sha256);
      await auditCustomer(c, req, p, { action: 'collaboration.calendar_feed.rotated', objectType: 'calendar_feed', objectId: id });
      return { ...(await one(c, `SELECT ${FEED} FROM organisation.calendar_feeds f WHERE f.id = $1`, id)), url: `${publicBase(req)}/api/v1/calendar-feeds/ics/${s.secret}` };
    }));
  }

  @Delete('calendar-feeds/:feedId')
  @HttpCode(204)
  async revokeFeed(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('feedId') id: string) {
    uuidParam('feedId', id);
    await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'UPDATE organisation.calendar_feeds SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id', id);
      await auditCustomer(c, req, p, { action: 'collaboration.calendar_feed.revoked', objectType: 'calendar_feed', objectId: id });
    });
  }

  /**
   * The feed itself, for calendar applications: the secret in the address
   * is the credential (stored as its hash). Built in the person's own
   * context, so it lists only what they may see, and only while they are
   * an active member.
   */
  @Get('calendar-feeds/ics/:token')
  @Credential('calendar_feed')
  async ics(@Res() res: Response, @Param('token') token: string) {
    const raw = token.replace(/\.ics$/, '');
    if (secretKind(raw) !== 'calendar_feed') throw Problems.notFound();
    const body = await this.db.transaction(async (c) => {
      const f = (await c.query('SELECT * FROM organisation.resolve_calendar_feed($1)', [secretHash(raw)])).rows[0];
      if (!f) throw Problems.notFound();
      await setContext(c, { tenantId: f.tenant_id, workspaceId: f.workspace_id, actorId: f.user_id, scope: f.scope });
      const items: CalendarItem[] = [];
      const holds = async (roles: string[]) => (await c.query('SELECT identity.actor_holds_role($1, $2, $3) AS ok', [f.tenant_id, f.workspace_id, roles])).rows[0].ok as boolean;
      if ((f.kinds as string[]).includes('publications') && await holds(PUBLICATION_ROLES)) {
        for (const r of (await c.query(`SELECT j.id, j.scheduled_at, j.updated_at, v.title FROM publishing.jobs j JOIN content.versions v ON v.id = j.version_id
            WHERE j.status = 'queued' AND j.scheduled_at IS NOT NULL AND j.scheduled_at > now() - interval '1 day'
            ORDER BY j.scheduled_at LIMIT 500`)).rows) {
          items.push({ uid: `publication-${r.id}@thyron`, start: new Date(r.scheduled_at), summary: `Publication: ${r.title}`, updated: new Date(r.updated_at) });
        }
      }
      if ((f.kinds as string[]).includes('authorisation_expiries') && await holds(AUTHORISATION_ROLES)) {
        for (const r of (await c.query(`SELECT a.id, a.reference, a.valid_until, a.updated_at FROM intelligence.legal_authorisations a
            WHERE a.status = 'active' AND a.valid_until IS NOT NULL ORDER BY a.valid_until LIMIT 500`)).rows) {
          items.push({ uid: `authorisation-${r.id}@thyron`, start: new Date(r.valid_until), allDay: true, summary: `Authorisation expires: ${r.reference}`,
            updated: new Date(r.updated_at) });
        }
      }
      return buildCalendar('THYRON', items);
    });
    res.setHeader('content-type', 'text/calendar; charset=utf-8');
    res.setHeader('cache-control', 'private, max-age=300');
    res.send(body);
  }
}
