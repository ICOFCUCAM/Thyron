import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService } from '../db/db.service';
import { envelope } from '../http/envelope';
import { pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { ctxOf, DECIDERS, uuidParam } from './common';

const METRICS = ['impressions', 'engagements', 'reach', 'followers'] as const;
const PlanIn = z.strictObject({
  objectives: z.array(z.strictObject({ text: z.string().trim().min(1).max(500), metric: z.enum(METRICS), target: z.number().positive().max(1e12).optional() })).max(20),
  // Audiences are described groups. The schema accepts nothing that could hold a person's identifier (spec 09: no profiling of individuals for persuasion).
  audiences: z.array(z.strictObject({ name: z.string().trim().min(1).max(200), description: z.string().trim().max(1000).optional() })).max(20),
  starts_on: z.iso.date().optional(), ends_on: z.iso.date().optional(),
  status: z.enum(['planned', 'active', 'completed', 'cancelled']).default('planned'),
}).refine((p) => !p.starts_on || !p.ends_on || p.ends_on >= p.starts_on, { path: ['ends_on'], message: 'is before starts_on' });
const LinkIn = z.strictObject({ asset_id: z.guid() });
const InboxPatch = z.strictObject({
  status: z.enum(['new', 'assigned', 'in_progress', 'answered', 'closed', 'dismissed']).optional(),
  assigned_to: z.guid().nullable().optional(), status_note: z.string().trim().min(1).max(1000).optional(), reply_asset_id: z.guid().nullable().optional(),
}).refine((b) => Object.keys(b).length > 0, { message: 'change at least one field' });

const PLANNERS = ['publishing_operator', 'editorial_manager', 'client_admin', 'tenant_owner'];
const PLAN_READERS = [...PLANNERS, 'analyst', 'auditor'];
const INBOX = ['publishing_operator', 'editorial_manager', 'content_creator', 'client_admin', 'tenant_owner'];

/** An IANA time zone the runtime knows; required wherever days or hours are counted (THYRON assumes none). */
function timeZone(v: unknown): string {
  const tz = typeof v === 'string' ? v : '';
  try {
    if (tz.length === 0 || tz.length > 64) throw new RangeError();
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    throw Problems.validation([{ field: '/time_zone', message: 'is required: an IANA time zone such as Area/City' }]);
  }
}

async function requireAnalytics(c: PoolClient) {
  if (!(await c.query(`SELECT security.module_enabled('analytics') AS ok`)).rows[0].ok) {
    throw new ApiProblem(403, 'commercial.module_not_enabled', 'The analytics module is not enabled for this workspace');
  }
}
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/**
 * The campaign planner and its report (M21; review items 164, 165, 168):
 * objectives measured by metrics THYRON reports, audiences described as
 * groups (never people), the content linked to the campaign and its measured
 * results, from the analytics the platforms reported for the workspace's own
 * accounts. A metric no platform reported is null, never zero or estimated.
 */
@Controller('api/v1/publishing/campaigns/:campaignId')
export class CampaignPlannerController {
  constructor(private readonly db: DbService) {}

  @Get()
  @Roles(...PLAN_READERS)
  async get(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('campaignId') id: string) {
    uuidParam('campaignId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => this.campaign(c, id)));
  }

  @Put('plan')
  @Roles(...PLANNERS)
  async plan(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('campaignId') id: string, @Body() body: unknown) {
    uuidParam('campaignId', id);
    const b = parseBody(PlanIn, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await this.campaign(c, id);
      await c.query(`INSERT INTO publishing.campaign_plans (campaign_id, tenant_id, workspace_id, objectives, audiences, starts_on, ends_on, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        ON CONFLICT (campaign_id) DO UPDATE SET objectives = EXCLUDED.objectives, audiences = EXCLUDED.audiences, starts_on = EXCLUDED.starts_on,
          ends_on = EXCLUDED.ends_on, status = EXCLUDED.status`,
        [id, p.tenantId, cur.workspace_id, JSON.stringify(b.objectives), JSON.stringify(b.audiences), b.starts_on ?? null, b.ends_on ?? null, b.status]);
      await auditCustomer(c, req, p, { action: 'publishing.campaign.planned', objectType: 'campaign', objectId: id, workspaceId: cur.workspace_id,
        details: { objectives: b.objectives.length, audiences: b.audiences.length, status: b.status } });
      return this.campaign(c, id);
    }));
  }

  @Post('content')
  @HttpCode(201)
  @Roles(...PLANNERS)
  async link(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('campaignId') id: string, @Body() body: unknown) {
    uuidParam('campaignId', id);
    const b = parseBody(LinkIn, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = await this.campaign(c, id);
      await c.query('INSERT INTO publishing.campaign_content (tenant_id, workspace_id, campaign_id, asset_id) VALUES ($1, $2, $3, $4)',
        [p.tenantId, cur.workspace_id, id, b.asset_id]);
      await auditCustomer(c, req, p, { action: 'publishing.campaign.content_linked', objectType: 'campaign', objectId: id, workspaceId: cur.workspace_id,
        details: { asset_id: b.asset_id } });
      return this.campaign(c, id);
    }));
  }

  /** Measured results: totals, a daily series per metric (days counted in the time zone asked for) and progress on each objective. */
  @Get('report')
  @Roles(...PLAN_READERS)
  async report(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('campaignId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('campaignId', id);
    const tz = timeZone(q.time_zone);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await requireAnalytics(c);
      const cur = await this.campaign(c, id);
      const from = cur.plan?.starts_on ?? null;
      const to = cur.plan?.ends_on ?? null;
      // The campaign's posts: jobs tagged with it, and posts of the content linked to it.
      const scope = `WITH posts AS (
          SELECT DISTINCT j.account_id, v.asset_id, r.published_at FROM publishing.jobs j JOIN content.versions v ON v.id = j.version_id
            JOIN publishing.receipts r ON r.job_id = j.id
           WHERE j.campaign_id = $1 OR v.asset_id IN (SELECT asset_id FROM publishing.campaign_content WHERE campaign_id = $1)),
        m AS (SELECT x.metric_code, x.value, x.measured_at FROM analytics.metrics x JOIN (SELECT DISTINCT account_id, asset_id FROM posts) k
                ON x.account_id = k.account_id AND x.asset_id = k.asset_id
               WHERE x.metric_code = ANY ($2) AND ($3::date IS NULL OR (x.measured_at AT TIME ZONE $5)::date >= $3)
                 AND ($4::date IS NULL OR (x.measured_at AT TIME ZONE $5)::date <= $4))`;
      const args = [id, METRICS, from, to, tz];
      const totals = (await c.query(`${scope} SELECT metric_code, sum(value) AS total FROM m GROUP BY metric_code`, args)).rows;
      const series = (await c.query(`${scope} SELECT metric_code, (measured_at AT TIME ZONE $5)::date AS day, sum(value) AS value FROM m
        GROUP BY metric_code, day ORDER BY day`, args)).rows;
      const posts = (await c.query(`${scope} SELECT p.code AS platform_code, count(*)::int AS posts FROM posts JOIN accounts.social_accounts s ON s.id = posts.account_id
        JOIN global.platforms p ON p.id = s.platform_id GROUP BY p.code ORDER BY p.code`, args)).rows;
      const total = (code: string) => num(totals.find((t) => t.metric_code === code)?.total);
      return {
        campaign_id: id, time_zone: tz, period: { from, to },
        totals: Object.fromEntries(METRICS.map((mc) => [mc, total(mc)])),
        series: METRICS.map((mc) => ({ metric: mc, points: series.filter((s) => s.metric_code === mc).map((s) => ({ day: s.day, value: Number(s.value) })) })),
        posts_by_platform: posts,
        objectives: (cur.plan?.objectives ?? []).map((o: { text: string; metric: string; target?: number }) => {
          const v = total(o.metric);
          return { ...o, measured: v, progress: v === null || !o.target ? null : Math.round((v / o.target) * 1000) / 1000 };
        }),
      };
    }));
  }

  private async campaign(c: PoolClient, id: string) {
    const r = await c.query(`SELECT k.id, k.workspace_id, k.name, k.objective, k.attribution_statement, k.paid_advertising, k.sponsor_disclosure, k.created_by, k.created_at,
        (SELECT row_to_json(x) FROM (SELECT pl.objectives, pl.audiences, pl.starts_on, pl.ends_on, pl.status, pl.updated_by, pl.updated_at
           FROM publishing.campaign_plans pl WHERE pl.campaign_id = k.id) x) AS plan,
        (SELECT COALESCE(json_agg(json_build_object('asset_id', cc.asset_id, 'status', a.status, 'content_type', a.content_type,
            'title', (SELECT v.title FROM content.versions v WHERE v.asset_id = a.id ORDER BY v.version_number DESC LIMIT 1)) ORDER BY cc.created_at), '[]')
           FROM publishing.campaign_content cc JOIN content.assets a ON a.id = cc.asset_id WHERE cc.campaign_id = k.id) AS content
      FROM publishing.campaigns k WHERE k.id = $1`, [id]);
    if (r.rowCount === 0) throw Problems.notFound();
    return r.rows[0];
  }
}

/**
 * The best time to publish on an account (review item 166), from the
 * account's own past posts and the engagement the platform reported for
 * them in the week after each: posts are grouped by weekday and hour in the
 * time zone asked for, and an hour is suggested only when enough posts were
 * published in it. Where the data is too thin, the answer says so; nothing
 * is invented or borrowed from other institutions.
 */
@Controller('api/v1/analytics/best-times')
export class BestTimesController {
  constructor(private readonly db: DbService) {}

  @Get()
  @Roles('analyst', 'editorial_manager', 'publishing_operator')
  async get(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const account = uuidParam('/account_id', String(q.account_id ?? ''));
    const tz = timeZone(q.time_zone);
    const days = q.days === undefined ? 180 : Number(q.days);
    if (!Number.isInteger(days) || days < 14 || days > 730) throw Problems.validation([{ field: '/days', message: 'must be 14 to 730' }]);
    const minPosts = 3;
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await requireAnalytics(c);
      const acc = (await c.query('SELECT id FROM accounts.social_accounts WHERE id = $1', [account])).rows[0];
      if (!acc) throw Problems.notFound();
      const posts = (await c.query(`
        WITH posts AS (
          SELECT r.id, v.asset_id, r.published_at FROM publishing.receipts r JOIN publishing.jobs j ON j.id = r.job_id JOIN content.versions v ON v.id = j.version_id
           WHERE j.account_id = $1 AND r.published_at >= now() - make_interval(days => $2))
        SELECT p.id, EXTRACT(ISODOW FROM p.published_at AT TIME ZONE $3)::int AS weekday, EXTRACT(HOUR FROM p.published_at AT TIME ZONE $3)::int AS hour,
               (SELECT sum(m.value) FROM analytics.metrics m WHERE m.account_id = $1 AND m.asset_id = p.asset_id AND m.metric_code = 'engagements'
                  AND m.measured_at >= p.published_at AND m.measured_at < p.published_at + interval '7 days') AS engagements
          FROM posts p`, [account, days, tz])).rows;
      const measured = posts.filter((x) => x.engagements !== null).map((x) => ({ weekday: x.weekday as number, hour: x.hour as number, e: Number(x.engagements) }));
      const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
      const overall = measured.length ? median(measured.map((x) => x.e)) : null;
      const buckets = new Map<string, number[]>();
      for (const x of measured) { const k = `${x.weekday}:${x.hour}`; buckets.set(k, [...(buckets.get(k) ?? []), x.e]); }
      const slots = [...buckets].map(([k, es]) => {
        const [weekday, hour] = k.split(':').map(Number);
        return { weekday: weekday!, hour: hour!, posts: es.length, median_engagements: median(es),
          relative_to_overall: overall ? Math.round((median(es) / overall) * 100) / 100 : null };
      }).sort((a, b) => b.median_engagements - a.median_engagements || b.posts - a.posts);
      const eligible = slots.filter((s) => s.posts >= minPosts);
      return {
        account_id: account, time_zone: tz, days, posts: posts.length, measured_posts: measured.length, overall_median_engagements: overall,
        enough_data: eligible.length > 0, min_posts_per_slot: minPosts,
        best: eligible.slice(0, 3),
        slots,
        explanation: eligible.length > 0
          ? { basis: 'median engagements in the 7 days after publication, of this account\'s own posts, by weekday and hour', best_slot: eligible[0], overall_median: overall }
          : { basis: 'not enough measured posts in any hour to suggest one', needed_per_slot: minPosts },
      };
    }));
  }
}

/**
 * The social inbox (review item 167): replies and mentions addressed to the
 * institution's own official accounts, as their platforms' official APIs
 * report them, with an assignee and a status. The author is only the public
 * handle the platform shows (personal data: shown to people handling the
 * inbox, never profiled, and removed when the retention ends).
 */
@Controller('api/v1/inbox')
export class InboxController {
  constructor(private readonly db: DbService) {}

  @Get()
  @Roles(...INBOX, 'auditor')
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['new', 'assigned', 'in_progress', 'answered', 'closed', 'dismissed'].includes(status)) {
      throw Problems.validation([{ field: '/status', message: 'is not an inbox status' }]);
    }
    const account = q.account_id === undefined ? null : uuidParam('/account_id', String(q.account_id));
    const mine = q.assigned === 'me';
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT i.id, i.workspace_id, i.account_id, p.code AS platform_code, s.account_name, i.platform_item_id, i.kind, i.text, i.author_handle,
              i.contains_personal_data, i.in_reply_to_post_id, i.receipt_id, i.received_at, i.status, i.assigned_to,
              (SELECT u.display_name FROM identity.users u WHERE u.id = i.assigned_to) AS assignee_name, i.status_note, i.reply_asset_id,
              i.retention_until, i.anonymised_at, i.changed_by, i.updated_at
         FROM accounts.inbox_items i JOIN accounts.social_accounts s ON s.id = i.account_id JOIN global.platforms p ON p.id = s.platform_id
        WHERE ($1::uuid IS NULL OR i.id > $1::uuid) AND ($2::text IS NULL OR i.status = $2) AND ($3::uuid IS NULL OR i.account_id = $3)
          AND (NOT $4 OR i.assigned_to = $5) ORDER BY i.id LIMIT $6`, [after, status, account, mine, p.userId, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('summary')
  @Roles(...INBOX, 'auditor')
  async summary(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = (await c.query(`SELECT status, count(*)::int AS n FROM accounts.inbox_items GROUP BY status`)).rows;
      const mine = (await c.query(`SELECT count(*)::int AS n FROM accounts.inbox_items WHERE assigned_to = $1 AND status IN ('assigned', 'in_progress')`, [p.userId])).rows[0].n;
      return { by_status: Object.fromEntries(r.map((x) => [x.status, x.n])), assigned_to_me: mine };
    }));
  }

  @Patch(':itemId')
  @Roles(...INBOX)
  async update(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('itemId') id: string, @Body() body: unknown) {
    uuidParam('itemId', id);
    const b = parseBody(InboxPatch, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const sets: string[] = []; const vals: unknown[] = [id];
      for (const [k, v] of Object.entries(b)) { vals.push(v); sets.push(`${k} = $${vals.length}`); }
      const r = await c.query(`UPDATE accounts.inbox_items SET ${sets.join(', ')} WHERE id = $1 RETURNING id, workspace_id, status, assigned_to, status_note, reply_asset_id,
        changed_by, updated_at`, vals);
      if (r.rowCount === 0) throw Problems.notFound();
      await auditCustomer(c, req, p, { action: 'accounts.inbox.handled', objectType: 'inbox_item', objectId: id, workspaceId: r.rows[0].workspace_id,
        details: { status: r.rows[0].status, assigned_to: r.rows[0].assigned_to, reply_asset_id: r.rows[0].reply_asset_id } });
      return r.rows[0];
    }));
  }
}

/**
 * The decisions waiting for the caller (review item 168: approval on a
 * phone): open review requests of the workspace's items that the caller may
 * decide, with the exact version and hash the decision binds to. The
 * decision itself is the one approvals endpoint (with step-up).
 */
@Controller('api/v1/approvals')
export class PendingApprovalsController {
  constructor(private readonly db: DbService) {}

  @Get('pending')
  @Roles(...DECIDERS)
  async pending(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT r.id AS review_request_id, r.asset_id, r.version_id, r.requested_by, (SELECT u.display_name FROM identity.users u WHERE u.id = r.requested_by) AS requested_by_name,
              r.note, r.created_at, a.content_type, a.workspace_id, v.version_number, v.title, left(v.body, 2000) AS excerpt, v.language, v.content_sha256, v.ai_generated,
              (SELECT count(*)::int FROM content.version_media vm WHERE vm.version_id = v.id) AS media,
              (SELECT count(*)::int FROM content.sources s WHERE s.version_id = v.id AND s.verification_status <> 'verified') AS unverified_sources
         FROM editorial.review_requests r JOIN content.assets a ON a.id = r.asset_id JOIN content.versions v ON v.id = r.version_id
        WHERE r.status = 'open' AND r.requested_by IS DISTINCT FROM $1 AND ($2::uuid IS NULL OR r.id > $2::uuid)
        ORDER BY r.id LIMIT $3`, [p.userId, after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.review_request_id);
    return envelope(req, page, { nextCursor });
  }
}
