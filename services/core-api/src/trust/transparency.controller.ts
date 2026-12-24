import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { CurrentStaff, Staff } from '../auth/decorators';
import type { StaffPrincipal } from '../auth/staff';
import { StaffDbService } from '../db/staff-db.service';
import { envelope } from '../http/envelope';
import { isUuid } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditStaff } from '../global/staff-actions';

const SUPER = 'platform_super_admin';
const PLATFORM = ['platform_super_admin', 'platform_operator'];
const note = z.string().trim().min(5).max(1000);
const RequestCreate = z.strictObject({
  environment_id: z.guid(), received_on: z.iso.date(),
  authority_kind: z.enum(['court', 'law_enforcement', 'intelligence_service', 'regulator', 'government_body', 'other']),
  request_type: z.enum(['customer_data', 'content_removal', 'account_restriction', 'disclosure_of_staff_access', 'other']),
  legal_basis_cited: z.boolean(), internal_reference: z.string().trim().min(3).max(200),
});
const Outcome = z.strictObject({
  outcome: z.enum(['complied', 'partially_complied', 'refused', 'withdrawn']),
  refusal_ground: z.enum(['no_legal_basis', 'overbroad', 'not_held', 'outside_jurisdiction', 'customer_rights', 'other']).optional(),
  customer_notified: z.boolean().optional(),
}).refine((b) => (b.outcome === 'refused' || b.outcome === 'partially_complied') === (b.refusal_ground !== undefined),
  { message: 'a refusal ground is given for a refusal or a partial compliance, and only then', path: ['refusal_ground'] });
const Publication = z.strictObject({ approve: z.boolean(), note });
const Publishing = z.strictObject({ enabled: z.boolean(), cadence: z.enum(['quarterly', 'half_yearly', 'yearly']).optional(), reason: note })
  .refine((b) => !b.enabled || b.cadence !== undefined, { message: 'publishing needs a cadence', path: ['cadence'] });
const ReportCreate = z.strictObject({ period_start: z.iso.date(), period_end: z.iso.date(), environment_id: z.guid().optional() });
const PolicyCreate = z.strictObject({
  policy_kind: z.enum(['privacy', 'acceptable_use', 'ai_use']), language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/),
  environment_id: z.guid().optional(), legal_text: z.string().trim().min(50).max(200000), summary: z.string().trim().min(20).max(8000), effective_from: z.iso.date(),
});

function uuidParam(name: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field: name, message: 'must be a UUID' }]);
  return v;
}

/**
 * Transparency reports and the plain-language policy summaries in the staff
 * console (M22, review items 213 and 215; migration 0059). THYRON's
 * compliance staff (platform operators and super administrators; there is
 * no separate staff role) record each government request and its outcome; a
 * second super administrator decides whether it may be published. Only
 * approved records are counted, publishing stays off until a super
 * administrator switches it on, and a report counts what was recorded and
 * nothing else. Policy summaries sit beside the legal text, versioned, and
 * a version is approved by someone other than its writer, then never
 * changed.
 */
@Controller('api/v1/global')
export class TransparencyStaffController {
  constructor(private readonly db: StaffDbService) {}

  @Get('transparency')
  @Staff(...PLATFORM)
  async state(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.db.tx(s, async (c) => ({
      settings: (await c.query('SELECT * FROM global.transparency_state()')).rows[0] ?? null,
      requests: (await c.query('SELECT * FROM global.list_transparency_requests()')).rows,
      reports: (await c.query('SELECT * FROM global.published_transparency_reports()')).rows,
    })));
  }

  @Post('transparency/requests')
  @HttpCode(201)
  @Staff(...PLATFORM)
  async record(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(RequestCreate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const id = (await c.query<{ id: string }>('SELECT global.record_transparency_request($1, $2, $3, $4, $5, $6) AS id',
        [b.environment_id, b.received_on, b.authority_kind, b.request_type, b.legal_basis_cited, b.internal_reference])).rows[0]!.id;
      // The internal reference stays out of the audit details: it is THYRON's legal record, not a published field.
      await auditStaff(c, req, s, { action: 'global.transparency_request.recorded', objectType: 'transparency_request', objectId: id,
        details: { environment_id: b.environment_id, authority_kind: b.authority_kind, request_type: b.request_type } });
      return { id, outcome: 'pending', publication: 'not_decided' };
    }));
  }

  @Post('transparency/requests/:requestId/outcome')
  @HttpCode(200)
  @Staff(...PLATFORM)
  async outcome(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('requestId') id: string, @Body() body: unknown) {
    uuidParam('requestId', id);
    const b = parseBody(Outcome, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      await c.query('SELECT global.record_transparency_outcome($1, $2, $3, $4)', [id, b.outcome, b.refusal_ground ?? null, b.customer_notified ?? null]);
      await auditStaff(c, req, s, { action: 'global.transparency_request.outcome_recorded', objectType: 'transparency_request', objectId: id,
        details: { outcome: b.outcome, refusal_ground: b.refusal_ground ?? null } });
      return { id, outcome: b.outcome };
    }));
  }

  @Post('transparency/requests/:requestId/publication')
  @HttpCode(200)
  @Staff(SUPER)
  async publication(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('requestId') id: string, @Body() body: unknown) {
    uuidParam('requestId', id);
    const b = parseBody(Publication, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      await c.query('SELECT global.decide_transparency_publication($1, $2, $3)', [id, b.approve, b.note]);
      await auditStaff(c, req, s, { action: 'global.transparency_request.publication_decided', objectType: 'transparency_request', objectId: id,
        reason: b.note, details: { approved: b.approve } });
      return { id, publication: b.approve ? 'approved' : 'withheld' };
    }));
  }

  @Post('transparency/settings')
  @HttpCode(200)
  @Staff(SUPER)
  async settings(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(Publishing, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      await c.query('SELECT global.set_transparency_publishing($1, $2, $3)', [b.enabled, b.cadence ?? null, b.reason]);
      await auditStaff(c, req, s, { action: 'global.transparency.publishing_set', objectType: 'transparency_settings', objectId: null,
        reason: b.reason, details: { enabled: b.enabled, cadence: b.cadence ?? null } });
      return (await c.query('SELECT * FROM global.transparency_state()')).rows[0];
    }));
  }

  @Post('transparency/reports')
  @HttpCode(201)
  @Staff(SUPER)
  async publish(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(ReportCreate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const id = (await c.query<{ id: string }>('SELECT global.publish_transparency_report($1, $2, $3) AS id',
        [b.period_start, b.period_end, b.environment_id ?? null])).rows[0]!.id;
      const r = (await c.query('SELECT id, period_start, period_end, environment_id, figures, records, published_at FROM global.published_transparency_reports() WHERE id = $1', [id])).rows[0];
      await auditStaff(c, req, s, { action: 'global.transparency_report.published', objectType: 'transparency_report', objectId: id,
        details: { period_start: b.period_start, period_end: b.period_end, environment_id: b.environment_id ?? null, records: r?.records ?? null } });
      return r;
    }));
  }

  // ---------------------------------------------------------------- policy documents
  @Get('policy-documents')
  @Staff(...PLATFORM)
  async policies(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.db.tx(s, async (c) => (await c.query('SELECT * FROM global.list_policy_documents()')).rows));
  }

  @Post('policy-documents')
  @HttpCode(201)
  @Staff(SUPER)
  async writePolicy(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(PolicyCreate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const id = (await c.query<{ id: string }>('SELECT global.write_policy_document($1, $2, $3, $4, $5, $6) AS id',
        [b.policy_kind, b.language, b.environment_id ?? null, b.legal_text, b.summary, b.effective_from])).rows[0]!.id;
      const r = (await c.query('SELECT * FROM global.list_policy_documents() WHERE id = $1', [id])).rows[0];
      await auditStaff(c, req, s, { action: 'global.policy_document.written', objectType: 'policy_document', objectId: id,
        details: { policy_kind: b.policy_kind, language: b.language, environment_id: b.environment_id ?? null, version: r?.version ?? null } });
      return r;
    }));
  }

  @Post('policy-documents/:documentId/approve')
  @HttpCode(200)
  @Staff(SUPER)
  async approvePolicy(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('documentId') id: string) {
    uuidParam('documentId', id);
    return envelope(req, await this.db.tx(s, async (c) => {
      await c.query('SELECT global.approve_policy_document($1)', [id]);
      await auditStaff(c, req, s, { action: 'global.policy_document.approved', objectType: 'policy_document', objectId: id, details: {} });
      return (await c.query('SELECT * FROM global.list_policy_documents() WHERE id = $1', [id])).rows[0];
    }));
  }
}
