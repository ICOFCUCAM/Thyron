import { Body, Controller, HttpCode, Get, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { CurrentStaff, Staff } from '../auth/decorators';
import type { StaffPrincipal } from '../auth/staff';
import { StaffDbService } from '../db/staff-db.service';
import { auditStaff } from '../global/staff-actions';
import { envelope } from '../http/envelope';
import { isUuid } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';

const PLATFORM = ['platform_super_admin', 'platform_operator'];
export const REPORT_STATUSES = ['received', 'triaging', 'confirmed', 'not_applicable', 'duplicate', 'fixed', 'disclosed', 'closed'] as const;
export const SEVERITIES = ['unrated', 'informational', 'low', 'medium', 'high', 'critical'] as const;
const text = (min: number, max: number) => z.string().trim().min(min).max(max);

const ReportCreate = z.strictObject({
  received_at: z.iso.datetime({ offset: true }),
  channel: z.enum(['security_contact', 'support', 'partner', 'researcher_platform', 'other']),
  title: text(5, 200), summary: text(10, 5000), affected_component: text(2, 200).optional(),
  severity: z.enum(SEVERITIES).optional(),
  reporter_contact: text(3, 320).optional(), reporter_credit: text(2, 120).optional(),
});
const ReportUpdate = z.strictObject({
  status: z.enum(REPORT_STATUSES).optional(), severity: z.enum(SEVERITIES).optional(), duplicate_of: z.guid().optional(),
  affected_component: text(2, 200).optional(), reporter_credit: text(2, 120).optional(),
  note: text(5, 2000),
}).refine((b) => b.status !== undefined || b.severity !== undefined || b.affected_component !== undefined || b.reporter_credit !== undefined, 'names a change');
const EngagementCreate = z.strictObject({
  kind: z.enum(['penetration_test', 'bug_bounty', 'other_assessment']), provider_name: text(2, 200), scope: text(10, 2000),
  starts_on: z.iso.date(), ends_on: z.iso.date().optional(), findings_register: z.string().regex(/^release-evidence\/[0-9A-Za-z.+-]+\/security\/[a-z0-9-]+\.json$/).optional(),
});
const EngagementUpdate = z.strictObject({
  status: z.enum(['in_progress', 'completed', 'cancelled']).optional(), ends_on: z.iso.date().optional(), scope: text(10, 2000).optional(),
  findings_register: z.string().regex(/^release-evidence\/[0-9A-Za-z.+-]+\/security\/[a-z0-9-]+\.json$/).optional(),
  reason: text(5, 500),
});
const Summary = z.strictObject({ public_summary: text(50, 4000), summary_language: z.string().regex(/^[a-z]{2,3}$/) });
const Reason = z.strictObject({ reason: text(5, 500) });

const REPORT = `r.id, r.reference, r.received_at, r.channel, r.title, r.summary, r.affected_component, r.severity, r.status, r.reporter_contact,
  r.contains_personal_data, r.reporter_credit, r.duplicate_of, r.recorded_by, r.recorded_at, r.updated_at, r.closed_at`;
const ENGAGEMENT = `e.id, e.kind, e.provider_name, e.scope, e.starts_on, e.ends_on, e.status, e.findings_register, e.public_summary, e.summary_language,
  e.summary_status, e.summary_drafted_by, e.summary_approved_by, e.summary_approved_at, e.recorded_by, e.recorded_at, e.updated_at`;

function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

/**
 * Vulnerability disclosure for THYRON staff (M22, migration 0062): the
 * intake of reports received at the published security contact, triaged
 * with every change logged and audited; and the record of independent
 * security engagements (penetration tests, bug bounties), whose public
 * summary is approved by a second super administrator before the website
 * may show it (`public-summaries`, read by the website's build).
 */
@Controller('api/v1/global/security')
export class SecurityDisclosureController {
  constructor(private readonly staffDb: StaffDbService) {}

  @Get('vulnerability-reports')
  @Staff(...PLATFORM)
  async reports(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !(REPORT_STATUSES as readonly string[]).includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a report status' }]);
    return envelope(req, await this.staffDb.tx(s, async (c) => (await c.query(
      `SELECT ${REPORT} FROM global.vulnerability_reports r WHERE ($1::text IS NULL OR r.status = $1) ORDER BY r.received_at DESC, r.id LIMIT 200`, [status])).rows));
  }

  @Get('vulnerability-reports/:reportId')
  @Staff(...PLATFORM)
  async report(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('reportId') id: string) {
    uuidParam('reportId', id);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const r = (await c.query(`SELECT ${REPORT} FROM global.vulnerability_reports r WHERE r.id = $1`, [id])).rows[0];
      if (!r) throw Problems.notFound();
      const events = (await c.query(`SELECT id, actor_id, from_status, to_status, severity, note, occurred_at FROM global.vulnerability_report_events
        WHERE report_id = $1 ORDER BY id`, [id])).rows;
      return { ...r, events };
    }));
  }

  @Post('vulnerability-reports')
  @HttpCode(201)
  @Staff(...PLATFORM)
  async addReport(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(ReportCreate, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const r = (await c.query(`INSERT INTO global.vulnerability_reports (received_at, channel, title, summary, affected_component, severity, reporter_contact, reporter_credit)
        VALUES ($1, $2, $3, $4, $5, COALESCE($6, 'unrated'), $7, $8) RETURNING id, reference`,
        [b.received_at, b.channel, b.title, b.summary, b.affected_component ?? null, b.severity ?? null, b.reporter_contact ?? null, b.reporter_credit ?? null])).rows[0];
      // The audit holds what happened, never the reporter's contact.
      await auditStaff(c, req, s, { action: 'global.security.report_recorded', objectType: 'vulnerability_report', objectId: r.id,
        details: { reference: r.reference, channel: b.channel, severity: b.severity ?? 'unrated', has_contact: b.reporter_contact !== undefined } });
      res.setHeader('Location', `/api/v1/global/security/vulnerability-reports/${r.id}`);
      return (await c.query(`SELECT ${REPORT} FROM global.vulnerability_reports r WHERE r.id = $1`, [r.id])).rows[0];
    }));
  }

  @Patch('vulnerability-reports/:reportId')
  @Staff(...PLATFORM)
  async updateReport(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('reportId') id: string, @Body() body: unknown) {
    uuidParam('reportId', id);
    const b = parseBody(ReportUpdate, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      await c.query(`SELECT set_config('thyron.triage_note', $1, true)`, [b.note]);
      const before = (await c.query('SELECT status, severity FROM global.vulnerability_reports WHERE id = $1', [id])).rows[0];
      if (!before) throw Problems.notFound();
      await c.query(`UPDATE global.vulnerability_reports SET status = COALESCE($2, status), severity = COALESCE($3, severity),
          duplicate_of = COALESCE($4, duplicate_of), affected_component = COALESCE($5, affected_component), reporter_credit = COALESCE($6, reporter_credit) WHERE id = $1`,
        [id, b.status ?? null, b.severity ?? null, b.duplicate_of ?? null, b.affected_component ?? null, b.reporter_credit ?? null]);
      await auditStaff(c, req, s, { action: 'global.security.report_updated', objectType: 'vulnerability_report', objectId: id,
        details: { from_status: before.status, to_status: b.status ?? before.status, from_severity: before.severity, to_severity: b.severity ?? before.severity, note: b.note } });
      return (await c.query(`SELECT ${REPORT} FROM global.vulnerability_reports r WHERE r.id = $1`, [id])).rows[0];
    }));
  }

  @Get('engagements')
  @Staff(...PLATFORM)
  async engagements(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.staffDb.tx(s, async (c) => (await c.query(
      `SELECT ${ENGAGEMENT} FROM global.security_engagements e ORDER BY e.starts_on DESC, e.id LIMIT 100`)).rows));
  }

  @Post('engagements')
  @HttpCode(200)
  @Staff('platform_super_admin')
  async addEngagement(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(EngagementCreate, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const id = (await c.query(`INSERT INTO global.security_engagements (kind, provider_name, scope, starts_on, ends_on, findings_register)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [b.kind, b.provider_name, b.scope, b.starts_on, b.ends_on ?? null, b.findings_register ?? null])).rows[0].id;
      await auditStaff(c, req, s, { action: 'global.security.engagement_recorded', objectType: 'security_engagement', objectId: id,
        details: { kind: b.kind, provider_name: b.provider_name, starts_on: b.starts_on } });
      return (await c.query(`SELECT ${ENGAGEMENT} FROM global.security_engagements e WHERE e.id = $1`, [id])).rows[0];
    }));
  }

  @Patch('engagements/:engagementId')
  @Staff('platform_super_admin')
  async updateEngagement(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('engagementId') id: string, @Body() body: unknown) {
    uuidParam('engagementId', id);
    const b = parseBody(EngagementUpdate, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const r = (await c.query(`UPDATE global.security_engagements SET status = COALESCE($2, status), ends_on = COALESCE($3, ends_on), scope = COALESCE($4, scope),
          findings_register = COALESCE($5, findings_register) WHERE id = $1 RETURNING id`, [id, b.status ?? null, b.ends_on ?? null, b.scope ?? null, b.findings_register ?? null])).rows[0];
      if (!r) throw Problems.notFound();
      await auditStaff(c, req, s, { action: 'global.security.engagement_updated', objectType: 'security_engagement', objectId: id, reason: b.reason,
        details: { status: b.status ?? null, ends_on: b.ends_on ?? null } });
      return (await c.query(`SELECT ${ENGAGEMENT} FROM global.security_engagements e WHERE e.id = $1`, [id])).rows[0];
    }));
  }

  /** Drafts (or redrafts) the public summary; a redraft is unpublished until approved again. */
  @Post('engagements/:engagementId/summary')
  @HttpCode(200)
  @Staff('platform_super_admin')
  async draftSummary(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('engagementId') id: string, @Body() body: unknown) {
    uuidParam('engagementId', id);
    const b = parseBody(Summary, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const r = (await c.query('UPDATE global.security_engagements SET public_summary = $2, summary_language = $3 WHERE id = $1 RETURNING id', [id, b.public_summary, b.summary_language])).rows[0];
      if (!r) throw Problems.notFound();
      await auditStaff(c, req, s, { action: 'global.security.summary_drafted', objectType: 'security_engagement', objectId: id, details: { language: b.summary_language } });
      return (await c.query(`SELECT ${ENGAGEMENT} FROM global.security_engagements e WHERE e.id = $1`, [id])).rows[0];
    }));
  }

  @Post('engagements/:engagementId/summary/approve')
  @HttpCode(200)
  @Staff('platform_super_admin')
  async approveSummary(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('engagementId') id: string, @Body() body: unknown) {
    return this.summaryStatus(req, s, id, body, 'approved', 'global.security.summary_approved');
  }

  @Post('engagements/:engagementId/summary/withdraw')
  @HttpCode(200)
  @Staff('platform_super_admin')
  async withdrawSummary(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('engagementId') id: string, @Body() body: unknown) {
    return this.summaryStatus(req, s, id, body, 'withdrawn', 'global.security.summary_withdrawn');
  }

  private async summaryStatus(req: Request, s: StaffPrincipal, id: string, body: unknown, status: string, action: string) {
    uuidParam('engagementId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const r = (await c.query('UPDATE global.security_engagements SET summary_status = $2 WHERE id = $1 RETURNING id', [id, status])).rows[0];
      if (!r) throw Problems.notFound();
      await auditStaff(c, req, s, { action, objectType: 'security_engagement', objectId: id, reason: b.reason });
      return (await c.query(`SELECT ${ENGAGEMENT} FROM global.security_engagements e WHERE e.id = $1`, [id])).rows[0];
    }));
  }

  /**
   * What the public website may show (thyron.assurance-summaries/1): approved
   * summaries of completed engagements only; an empty list until then. The
   * website's build reads this file (THYRON_WEB_ASSURANCE_SUMMARIES).
   */
  @Get('public-summaries')
  @Staff(...PLATFORM)
  async publicSummaries(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.staffDb.tx(s, async (c) => ({
      format: 'thyron.assurance-summaries/1',
      summaries: (await c.query('SELECT id, kind, provider_name, starts_on, ends_on, summary_language, public_summary, approved_at FROM global.public_security_summaries()')).rows,
    })));
  }
}
