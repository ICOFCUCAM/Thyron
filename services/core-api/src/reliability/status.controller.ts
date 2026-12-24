import { Body, Controller, Get, HttpCode, Inject, Optional, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { WORKER_POOL } from '../ai/runner';
import { CurrentStaff, Staff, StatusPage } from '../auth/decorators';
import type { StaffPrincipal } from '../auth/staff';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { StaffDbService } from '../db/staff-db.service';
import { auditStaff } from '../global/staff-actions';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { newSubscription, STATUS_SECRETS, tokenHash, type StatusSecrets } from './status-links';

export const STATUS_LANGUAGES = ['en', 'fr', 'ar'] as const;
export const COMPONENTS = ['web_application', 'api', 'alerts', 'incidents', 'cases', 'publishing', 'website'] as const;
export const IMPACTS = ['none', 'minor', 'major', 'critical', 'maintenance'] as const;
export const INCIDENT_STATUSES = ['investigating', 'identified', 'monitoring', 'resolved', 'scheduled', 'in_progress', 'completed'] as const;
const PLATFORM = ['platform_super_admin', 'platform_operator'];

/** Text in one or more of the status page's languages (there is no default language: at least one, any of them). */
const Localised = z.partialRecord(z.enum(STATUS_LANGUAGES), z.string().trim().min(1).max(4000))
  .refine((o) => Object.keys(o).length > 0, 'write it in at least one of en, fr, ar');
const OpenIncident = z.strictObject({
  impact: z.enum(IMPACTS), status: z.enum(INCIDENT_STATUSES), components: z.array(z.enum(COMPONENTS)).min(1).max(20),
  title: Localised, message: Localised, publish: z.boolean().default(false),
});
const Update = z.strictObject({ status: z.enum(INCIDENT_STATUSES), message: Localised });
const Override = z.strictObject({ status: z.enum(['operational', 'degraded', 'outage', 'maintenance']).nullable(), reason: z.string().trim().min(5).max(500) });
const Subscribe = z.strictObject({
  email: z.email().max(254), language: z.enum(STATUS_LANGUAGES), components: z.array(z.enum(COMPONENTS)).min(1).max(20).nullable().default(null),
});
const TokenBody = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'is not a subscription link') });


const INCIDENT = `i.id, 'THY-' || lpad(i.number::text, 5, '0') AS reference, i.impact, i.status, i.components, i.title, i.started_at, i.resolved_at,
  i.published_at, i.created_by, i.created_at, i.updated_at`;

async function incident(c: PoolClient, id: string) {
  const i = (await c.query(`SELECT ${INCIDENT} FROM status.incidents i WHERE i.id = $1`, [id])).rows[0];
  if (!i) throw Problems.notFound();
  const updates = (await c.query('SELECT id, status, message, created_by, created_at FROM status.incident_updates WHERE incident_id = $1 ORDER BY created_at DESC, id',
    [id])).rows;
  const tickets = (await c.query(`SELECT t.id, 'TKT-' || lpad(t.number::text, 6, '0') AS reference, t.tenant_id, t.priority, t.status
                                   FROM organisation.support_tickets t WHERE t.status_incident_id = $1 ORDER BY t.created_at`, [id])).rows;
  return { ...i, updates, tickets };
}

/**
 * The status page for THYRON staff (M22, migration 0067): component health
 * (automated from the synthetic journeys, with a staff override), incidents
 * with their updates (drafts until published; every update to a published
 * incident is e-mailed to confirmed subscribers), and how many people
 * subscribe (never who). Every change is in the platform audit chain.
 */
@Controller('api/v1/global/status')
export class StaffStatusController {
  constructor(private readonly staffDb: StaffDbService) {}

  @Get('components')
  @Staff(...PLATFORM)
  async components(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.staffDb.tx(s, async (c) => (await c.query(
      `SELECT code, display_order, journeys, automated_status, automated_at, override_status, override_reason, override_at FROM status.components ORDER BY display_order`)).rows));
  }

  @Put('components/:componentCode/override')
  @Staff(...PLATFORM)
  async override(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('componentCode') code: string, @Body() body: unknown) {
    if (!(COMPONENTS as readonly string[]).includes(code)) throw Problems.notFound();
    const b = parseBody(Override, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      await c.query('SELECT status.override_component($1, $2, $3)', [code, b.status, b.reason]);
      await auditStaff(c, req, s, { action: 'global.status.component_overridden', objectType: 'status_component', objectId: null, reason: b.reason,
        details: { component: code, status: b.status } });
      return (await c.query(`SELECT code, display_order, journeys, automated_status, automated_at, override_status, override_reason, override_at
                               FROM status.components WHERE code = $1`, [code])).rows[0];
    }));
  }

  @Get('incidents')
  @Staff(...PLATFORM)
  async incidents(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const state = q.state === undefined ? null : String(q.state);
    if (state !== null && !['draft', 'open', 'ended'].includes(state)) throw Problems.validation([{ field: '/state', message: 'is draft, open or ended' }]);
    const rows = await this.staffDb.tx(s, async (c) => (await c.query(
      `SELECT ${INCIDENT} FROM status.incidents i
        WHERE ($1::uuid IS NULL OR (i.started_at, i.id) < (SELECT x.started_at, x.id FROM status.incidents x WHERE x.id = $1::uuid))
          AND ($2::text IS NULL OR ($2 = 'draft' AND i.published_at IS NULL) OR ($2 = 'open' AND i.published_at IS NOT NULL AND i.resolved_at IS NULL)
               OR ($2 = 'ended' AND i.resolved_at IS NOT NULL))
        ORDER BY i.started_at DESC, i.id DESC LIMIT $3`, [after, state, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('incidents')
  @Staff(...PLATFORM)
  async open(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(OpenIncident, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const id = (await c.query<{ id: string }>('SELECT status.open_incident($1, $2, $3, $4, $5, $6) AS id',
        [b.impact, b.status, b.components, JSON.stringify(b.title), JSON.stringify(b.message), b.publish])).rows[0]!.id;
      await auditStaff(c, req, s, { action: b.publish ? 'global.status.incident_published' : 'global.status.incident_drafted', objectType: 'status_incident', objectId: id,
        details: { impact: b.impact, status: b.status, components: b.components, languages: Object.keys(b.title) } });
      return incident(c, id);
    }));
  }

  @Get('incidents/:incidentId')
  @Staff(...PLATFORM)
  async get(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('incidentId') id: string) {
    if (!isUuid(id)) throw Problems.validation([{ field: 'incidentId', message: 'must be a UUID' }]);
    return envelope(req, await this.staffDb.tx(s, (c) => incident(c, id)));
  }

  @Post('incidents/:incidentId/updates')
  @Staff(...PLATFORM)
  async update(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('incidentId') id: string, @Body() body: unknown) {
    if (!isUuid(id)) throw Problems.validation([{ field: 'incidentId', message: 'must be a UUID' }]);
    const b = parseBody(Update, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const u = (await c.query<{ id: string }>('SELECT status.post_update($1, $2, $3) AS id', [id, b.status, JSON.stringify(b.message)])).rows[0]!.id;
      await auditStaff(c, req, s, { action: 'global.status.incident_updated', objectType: 'status_incident', objectId: id,
        details: { update_id: u, status: b.status, languages: Object.keys(b.message) } });
      return incident(c, id);
    }));
  }

  @Post('incidents/:incidentId/publication')
  @HttpCode(200)
  @Staff(...PLATFORM)
  async publish(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('incidentId') id: string) {
    if (!isUuid(id)) throw Problems.validation([{ field: 'incidentId', message: 'must be a UUID' }]);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      await c.query('SELECT status.publish_incident($1)', [id]);
      await auditStaff(c, req, s, { action: 'global.status.incident_published', objectType: 'status_incident', objectId: id });
      return incident(c, id);
    }));
  }

  @Get('subscribers')
  @Staff(...PLATFORM)
  async subscribers(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const r = (await c.query('SELECT * FROM status.subscriber_counts()')).rows[0];
      return { confirmed: Number(r.confirmed), pending: Number(r.pending), emails_pending: Number(r.emails_pending), emails_failed_24h: Number(r.emails_failed_24h) };
    }));
  }

  /** The page's content exactly as the status page receives it (a preview). */
  @Get('feed')
  @Staff(...PLATFORM)
  async feed(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.staffDb.tx(s, async (c) => (await c.query('SELECT status.feed() AS f')).rows[0].f));
  }
}

const disabled = () => new ApiProblem(404, 'status.not_enabled', 'Not found', 'This deployment does not serve a status page.');

/**
 * The status page's public interface (M22): its content, and e-mail
 * subscriptions (double opt-in: the link's secret is e-mailed, only its
 * SHA-256 is stored). Off unless STATUS_PAGE_ENABLED: where the status page
 * is hosted is the owner's decision (D-45), and until then every route here
 * answers 404. No sign-in; it holds no person's data apart from the address
 * a subscriber gives, and every answer to a subscription is the same, so an
 * address cannot be probed.
 */
@StatusPage()
@Controller('api/v1/status')
export class PublicStatusController {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig,
              @Inject(STATUS_SECRETS) private readonly secrets: StatusSecrets,
              @Optional() @Inject(WORKER_POOL) private readonly pool: Pool | null) {}

  /** While the page is off every route answers 404 first, whatever the request holds (before its body is read). */
  private requireEnabled(): void {
    if (!this.config.STATUS_PAGE_ENABLED || !this.pool || this.secrets.linkSecret === null) throw disabled();
  }

  private async worker<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    this.requireEnabled();
    const c = await this.pool!.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE thyron_worker');
      await c.query(`SELECT set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true), set_config('app.actor_id', '', true), set_config('app.scope', '', true)`);
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }

  @Get('feed')
  async feed(@Req() req: Request) {
    return envelope(req, await this.worker(async (c) => (await c.query('SELECT status.feed() AS f')).rows[0].f));
  }

  @Post('subscriptions')
  @HttpCode(202)
  async subscribe(@Req() req: Request, @Body() body: unknown) {
    this.requireEnabled();
    const b = parseBody(Subscribe, body);
    await this.worker(async (c) => {
      // The link goes to the person by e-mail only (the worker derives it again); it is never in this answer.
      const sub = newSubscription(this.secrets.linkSecret!);
      await c.query('SELECT status.subscribe($1, $2, $3, $4, $5)', [sub.id, b.email, b.language, b.components, sub.sha256]);
    });
    // Whatever happened (new, already subscribed, too many attempts): the same answer.
    return envelope(req, { status: 'confirmation_sent' });
  }

  @Post('subscriptions/confirmation')
  @HttpCode(200)
  async confirm(@Req() req: Request, @Body() body: unknown) {
    this.requireEnabled();
    const b = parseBody(TokenBody, body);
    const ok = await this.worker(async (c) => (await c.query<{ ok: boolean }>('SELECT status.confirm_subscription($1) AS ok', [tokenHash(b.token)])).rows[0]!.ok);
    if (!ok) throw new ApiProblem(404, 'status.link_invalid', 'This link is not valid or has expired');
    return envelope(req, { status: 'confirmed' });
  }

  @Post('subscriptions/cancellation')
  @HttpCode(200)
  async cancel(@Req() req: Request, @Body() body: unknown) {
    this.requireEnabled();
    const b = parseBody(TokenBody, body);
    await this.worker(async (c) => c.query('SELECT status.unsubscribe($1)', [tokenHash(b.token)]));
    return envelope(req, { status: 'unsubscribed' });
  }
}
