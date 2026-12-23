import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentStaff, Staff } from '../auth/decorators';
import type { StaffPrincipal } from '../auth/staff';
import { StaffDbService } from '../db/staff-db.service';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditStaff } from './staff-actions';

/** The certified-partner programme (migration 0030; docs/partners/PROGRAMME.md). */
export const PARTNER_STATUSES = ['onboarding', 'active', 'suspended', 'terminated'] as const;
export const TERMS_STATUSES = ['none', 'negotiation', 'signed', 'terminated'] as const;
export const SCOPES = ['installation', 'support', 'sovereign_operation', 'managed_operations'] as const;
export const LEVELS = ['associate', 'professional', 'expert'] as const;
export const SUPPORT_TIERS = ['standard', 'extended_hours', 'platform_24x7', 'national_managed'] as const;
export const CERTIFICATION_STATUSES = ['pending', 'active', 'suspended', 'revoked', 'expired', 'superseded', 'withdrawn'] as const;
export const ENGINEER_STATUSES = ['active', 'suspended', 'removed'] as const;
export const ARRANGEMENT_STATUSES = ['planned', 'active', 'suspended', 'ended', 'cancelled'] as const;

/** Who reads the registry; national administrators see only their own country's part (row-level security). */
const READERS = ['platform_super_admin', 'platform_operator', 'commercial_admin', 'national_admin'];

const reason = z.string().trim().min(5).max(500);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const ref = (min: number, max: number) => z.string().trim().min(min).max(max);
const tiers = z.array(z.enum(SUPPORT_TIERS)).max(4).refine((a) => new Set(a).size === a.length, 'lists each tier once');
const scopes = z.array(z.enum(SCOPES)).min(1).max(4).refine((a) => new Set(a).size === a.length, 'lists each scope once');

const PartnerCreate = z.strictObject({
  code: z.string().regex(/^[a-z][a-z0-9-]{2,39}$/, 'must be a lower-case code of 3 to 40 letters, digits or hyphens'),
  legal_name: ref(2, 200), registration_reference: ref(1, 100).optional(), headquarters_country_id: z.guid(), contact_reference: ref(3, 200).optional(),
  reason: reason.optional(),
});
const PartnerUpdate = z.strictObject({
  legal_name: ref(2, 200).optional(), registration_reference: ref(1, 100).nullable().optional(), contact_reference: ref(3, 200).nullable().optional(),
  status: z.enum(['active', 'suspended', 'terminated']).optional(), reason,
}).refine((b) => ['legal_name', 'registration_reference', 'contact_reference', 'status'].some((k) => (b as Record<string, unknown>)[k] !== undefined), 'names at least one change');
const PartnerAgreement = z.strictObject({ agreement_reference: ref(3, 200).nullable(), commercial_terms_status: z.enum(TERMS_STATUSES), reason });
const PartnerCountrySet = z.strictObject({ status: z.enum(['active', 'withdrawn']), reason: reason.optional() });
const EngineerCreate = z.strictObject({
  display_name: ref(2, 200), partner_staff_reference: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/, 'must be the partner\'s staff reference'),
  reason: reason.optional(),
});
const EngineerUpdate = z.strictObject({ display_name: ref(2, 200).optional(), status: z.enum(ENGINEER_STATUSES).optional(), reason })
  .refine((b) => b.display_name !== undefined || b.status !== undefined, 'names at least one change');
const certificationTerms = {
  level: z.enum(LEVELS), support_tiers: tiers.default([]), valid_from: date, expires_on: date,
  evidence_reference: ref(5, 500), issuer: ref(2, 200), reason: reason.optional(),
};
const CertificationPropose = z.strictObject({ partner_id: z.guid(), engineer_id: z.guid().optional(), scope: z.enum(SCOPES), ...certificationTerms });
const CertificationRenew = z.strictObject(certificationTerms);
const ReasonOnly = z.strictObject({ reason });
const ExpiryRun = z.strictObject({ notice_days: z.number().int().min(1).max(365) });
const ArrangementCreate = z.strictObject({
  partner_id: z.guid(), environment_id: z.guid(), tenant_id: z.guid().optional(), deployment_registration_id: z.guid().optional(),
  scopes, support_tier: z.enum(SUPPORT_TIERS).optional(), starts_on: date, ends_on: date.optional(), agreement_reference: ref(3, 200).optional(),
  reason: reason.optional(),
});
const ARRANGEMENT_CHANGEABLE = ['scopes', 'support_tier', 'starts_on', 'ends_on', 'agreement_reference', 'status'] as const;
const ArrangementUpdate = z.strictObject({
  scopes: scopes.optional(), support_tier: z.enum(SUPPORT_TIERS).nullable().optional(), starts_on: date.optional(), ends_on: date.nullable().optional(),
  agreement_reference: ref(3, 200).nullable().optional(), status: z.enum(['active', 'suspended', 'ended', 'cancelled']).optional(), reason,
}).refine((b) => ARRANGEMENT_CHANGEABLE.some((k) => (b as Record<string, unknown>)[k] !== undefined), 'names at least one change');

const PARTNER = `p.id, p.code, p.legal_name, p.registration_reference, p.headquarters_country_id, p.contact_reference, p.status, p.status_reason,
  p.agreement_reference, p.commercial_terms_status, p.created_by, p.created_at, p.updated_at, p.status_changed_at,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('country_id', pc.country_id, 'status', pc.status, 'added_at', pc.added_at, 'withdrawn_at', pc.withdrawn_at)
                              ORDER BY pc.added_at, pc.country_id)
              FROM global.partner_countries pc WHERE pc.partner_id = p.id), '[]'::jsonb) AS countries`;
const ENGINEER = 'g.id, g.partner_id, g.display_name, g.partner_staff_reference, g.status, g.status_reason, g.created_by, g.created_at, g.updated_at';
const CERTIFICATION = `c.id, c.partner_id, c.engineer_id, c.scope, c.level, c.support_tiers, to_char(c.valid_from, 'YYYY-MM-DD') AS valid_from,
  to_char(c.expires_on, 'YYYY-MM-DD') AS expires_on, (c.expires_on - current_date) AS days_remaining, c.evidence_reference, c.issuer, c.renews_id, c.status,
  c.status_reason, c.proposed_by, c.issued_by, c.issued_at, c.suspended_by, c.revoked_by, c.revoked_at, c.expiry_notified_at, c.created_at, c.updated_at,
  c.status_changed_at`;
const ARRANGEMENT = `a.id, a.partner_id, a.environment_id, a.tenant_id, a.deployment_registration_id, a.scopes, a.support_tier,
  to_char(a.starts_on, 'YYYY-MM-DD') AS starts_on, to_char(a.ends_on, 'YYYY-MM-DD') AS ends_on, a.agreement_reference, a.status, a.status_reason,
  a.created_by, a.created_at, a.updated_at, a.status_changed_at, a.activated_at, a.ended_at, global.support_arrangement_gaps(a.id) AS cover_gaps`;
const CHANGE = `x.id::int AS id, x.object_type, x.object_id, x.partner_id, x.change_type, x.from_status, x.to_status, x.changed_fields, x.previous,
  x.reason, x.actor_id, x.occurred_at`;

function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}
function oneOf<T extends readonly string[]>(field: string, v: unknown, values: T): T[number] | null {
  if (v === undefined) return null;
  if (!(values as readonly string[]).includes(String(v))) throw Problems.validation([{ field, message: `must be one of ${values.join(', ')}` }]);
  return String(v) as T[number];
}
function uuidQuery(field: string, v: unknown): string | null {
  return v === undefined ? null : uuidParam(field, String(v));
}

/** The last log entry of an object, so a change can name what the database recorded. */
async function lastChange(c: PoolClient, objectId: string) {
  return (await c.query(`SELECT ${CHANGE} FROM global.partner_registry_changes x WHERE x.object_id = $1 ORDER BY x.id DESC LIMIT 1`, [objectId])).rows[0];
}

/**
 * The certified-partner programme and in-country support (M15; specification
 * 10 §6.3–§6.4, 11 §14.2, 20 §14, 23 §9; migration 0030).
 *
 * THYRON super administrators keep the partners, the countries they serve,
 * their named engineers and certification records: a record is proposed by
 * one and issued by another (two-person rule), suspended with a reason and
 * reinstated by someone other than the person who suspended it, revoked
 * (final), renewed by a new record that supersedes it when issued. THYRON
 * commercial administrators record the partner agreement (a reference: the
 * commercial terms are the owner's open decision) and keep the support
 * arrangements. The database refuses to assign a partner that is not active,
 * does not serve the environment's country, or is not certified (an expired,
 * suspended, revoked or missing certification); a live arrangement that loses
 * its cover is flagged with `cover_gaps`. Every change gives its reason, is
 * written to the registry's log by the database and to the platform audit
 * chain, and is announced as a platform event.
 */
@Controller('api/v1/global')
export class PartnersController {
  constructor(private readonly db: StaffDbService) {}

  // ---------------------------------------------------------------- partners
  @Get('partners')
  @Staff(...READERS)
  async list(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const status = oneOf('/status', q.status, PARTNER_STATUSES);
    const country = uuidQuery('/country_id', q.country_id);
    const { limit, after } = parsePage(q);
    const rows = await this.db.tx(s, async (c) => (await c.query(
      `SELECT ${PARTNER} FROM global.partners p
        WHERE ($1::uuid IS NULL OR p.id > $1::uuid) AND ($2::text IS NULL OR p.status = $2)
          AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM global.partner_countries pc WHERE pc.partner_id = p.id AND pc.country_id = $3 AND pc.status = 'active'))
        ORDER BY p.id LIMIT $4`, [after, status, country, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** Registers a partner, onboarding. Emits `partner.registered`. */
  @Post('partners')
  @Staff('platform_super_admin')
  async register(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(PartnerCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const id = (await c.query(`INSERT INTO global.partners (code, legal_name, registration_reference, headquarters_country_id, contact_reference)
        VALUES ($1, $2, $3, $4, $5) RETURNING id`, [b.code, b.legal_name, b.registration_reference ?? null, b.headquarters_country_id, b.contact_reference ?? null])).rows[0].id;
      const p = await this.partner(c, id);
      await auditStaff(c, req, s, { action: 'global.partner.registered', objectType: 'partner', objectId: id, reason: b.reason,
        details: { code: p.code, headquarters_country_id: p.headquarters_country_id },
        event: { type: 'partner.registered', aggregateId: id, payload: { partner_id: id, code: p.code, legal_name: p.legal_name,
          headquarters_country_id: p.headquarters_country_id, status: p.status } } });
      return p;
    }, b.reason);
    res.status(201).setHeader('Location', `/api/v1/global/partners/${row.id}`);
    return envelope(req, row);
  }

  @Get('partners/:partnerId')
  @Staff(...READERS)
  async get(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('partnerId') id: string) {
    uuidParam('partnerId', id);
    const row = await this.db.tx(s, (c) => this.partner(c, id));
    if (!row) throw Problems.notFound();
    return envelope(req, row);
  }

  /** Changes a partner's details or moves it through its lifecycle, with the reason. Emits `partner.status_changed` or `partner.changed`. */
  @Patch('partners/:partnerId')
  @Staff('platform_super_admin')
  async update(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('partnerId') id: string, @Body() body: unknown) {
    uuidParam('partnerId', id);
    const b = parseBody(PartnerUpdate, body) as Record<string, unknown> & { reason: string };
    const cols = (['legal_name', 'registration_reference', 'contact_reference', 'status'] as const).filter((k) => b[k] !== undefined);
    const row = await this.db.tx(s, async (c) => {
      const before = (await c.query('SELECT status FROM global.partners WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!before) throw Problems.notFound();
      await c.query(`UPDATE global.partners SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...cols.map((k) => b[k])]);
      const p = await this.partner(c, id);
      const change = await lastChange(c, id);
      await auditStaff(c, req, s, { action: 'global.partner.changed', objectType: 'partner', objectId: id, reason: b.reason,
        details: { from: before.status, to: p.status, fields: cols },
        event: p.status !== before.status
          ? { type: 'partner.status_changed', aggregateId: id, payload: { partner_id: id, from: before.status, to: p.status, reason: b.reason } }
          : { type: 'partner.changed', aggregateId: id, payload: { partner_id: id, changed_fields: change?.changed_fields ?? cols, reason: b.reason } } });
      return p;
    }, b.reason);
    return envelope(req, row);
  }

  /**
   * The partner agreement (commercial administrators): its reference and
   * state only; the commercial terms are the owner's open decision and are
   * never stored here. Emits `partner.agreement.recorded`.
   */
  @Put('partners/:partnerId/agreement')
  @Staff('commercial_admin')
  async agreement(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('partnerId') id: string, @Body() body: unknown) {
    uuidParam('partnerId', id);
    const b = parseBody(PartnerAgreement, body);
    const row = await this.db.tx(s, async (c) => {
      if (!(await c.query('SELECT 1 FROM global.partners WHERE id = $1 FOR UPDATE', [id])).rowCount) throw Problems.notFound();
      await c.query('UPDATE global.partners SET agreement_reference = $2, commercial_terms_status = $3 WHERE id = $1', [id, b.agreement_reference, b.commercial_terms_status]);
      const p = await this.partner(c, id);
      await auditStaff(c, req, s, { action: 'global.partner.agreement_recorded', objectType: 'partner', objectId: id, reason: b.reason,
        details: { agreement_reference: p.agreement_reference, commercial_terms_status: p.commercial_terms_status },
        event: { type: 'partner.agreement.recorded', aggregateId: id, payload: { partner_id: id, agreement_reference: p.agreement_reference,
          commercial_terms_status: p.commercial_terms_status, reason: b.reason } } });
      return p;
    }, b.reason);
    return envelope(req, row);
  }

  /** Adds a country the partner may serve, withdraws it or restores it. Emits `partner.country.changed`. */
  @Put('partners/:partnerId/countries/:countryId')
  @Staff('platform_super_admin')
  async country(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('partnerId') id: string, @Param('countryId') countryId: string, @Body() body: unknown) {
    uuidParam('partnerId', id);
    uuidParam('countryId', countryId);
    const b = parseBody(PartnerCountrySet, body);
    const row = await this.db.tx(s, async (c) => {
      if (!(await c.query('SELECT 1 FROM global.partners WHERE id = $1 FOR UPDATE', [id])).rowCount) throw Problems.notFound();
      const before = (await c.query('SELECT status FROM global.partner_countries WHERE partner_id = $1 AND country_id = $2', [id, countryId])).rows[0];
      if (!before) {
        if (b.status !== 'active') throw Problems.notFound();
        if (!(await c.query('SELECT 1 FROM global.countries WHERE id = $1', [countryId])).rowCount) throw Problems.validation([{ field: 'countryId', message: 'no such country' }]);
        await c.query('INSERT INTO global.partner_countries (partner_id, country_id) VALUES ($1, $2)', [id, countryId]);
      } else if (before.status !== b.status) {
        if (b.reason === undefined) throw Problems.validation([{ field: '/reason', message: 'a change gives its reason' }]);
        await c.query('UPDATE global.partner_countries SET status = $3 WHERE partner_id = $1 AND country_id = $2', [id, countryId, b.status]);
      }
      const r = (await c.query(`SELECT partner_id, country_id, status, added_by, added_at, withdrawn_at FROM global.partner_countries
        WHERE partner_id = $1 AND country_id = $2`, [id, countryId])).rows[0];
      if (before?.status !== r.status) {
        await auditStaff(c, req, s, { action: 'global.partner.country_changed', objectType: 'partner', objectId: id, reason: b.reason,
          details: { country_id: countryId, from: before?.status ?? null, to: r.status },
          event: { type: 'partner.country.changed', aggregateId: id, payload: { partner_id: id, country_id: countryId, from: before?.status ?? null, to: r.status } } });
      }
      return r;
    }, b.reason);
    return envelope(req, row);
  }

  // ---------------------------------------------------------------- engineers
  @Get('partners/:partnerId/engineers')
  @Staff(...READERS)
  async engineers(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('partnerId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('partnerId', id);
    const status = oneOf('/status', q.status, ENGINEER_STATUSES);
    const { limit, after } = parsePage(q);
    const rows = await this.db.tx(s, async (c) => {
      if (!(await c.query('SELECT 1 FROM global.partners WHERE id = $1', [id])).rowCount) throw Problems.notFound();
      return (await c.query(`SELECT ${ENGINEER} FROM global.partner_engineers g WHERE g.partner_id = $1 AND ($2::uuid IS NULL OR g.id > $2::uuid)
        AND ($3::text IS NULL OR g.status = $3) ORDER BY g.id LIMIT $4`, [id, after, status, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** Enrols a named engineer of the partner (display name and the partner's staff reference only). Emits `partner.engineer.enrolled`. */
  @Post('partners/:partnerId/engineers')
  @Staff('platform_super_admin')
  async enrol(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('partnerId') id: string, @Body() body: unknown) {
    uuidParam('partnerId', id);
    const b = parseBody(EngineerCreate, body);
    const row = await this.db.tx(s, async (c) => {
      if (!(await c.query('SELECT 1 FROM global.partners WHERE id = $1', [id])).rowCount) throw Problems.notFound();
      const gid = (await c.query('INSERT INTO global.partner_engineers (partner_id, display_name, partner_staff_reference) VALUES ($1, $2, $3) RETURNING id',
        [id, b.display_name, b.partner_staff_reference])).rows[0].id;
      const g = (await c.query(`SELECT ${ENGINEER} FROM global.partner_engineers g WHERE g.id = $1`, [gid])).rows[0];
      await auditStaff(c, req, s, { action: 'global.partner.engineer_enrolled', objectType: 'partner_engineer', objectId: gid, reason: b.reason,
        details: { partner_id: id }, event: { type: 'partner.engineer.enrolled', aggregateId: gid, payload: { engineer_id: gid, partner_id: id } } });
      return g;
    }, b.reason);
    res.status(201).setHeader('Location', `/api/v1/global/partner-engineers/${row.id}`);
    return envelope(req, row);
  }

  /** Renames, suspends, restores or removes an engineer. Emits `partner.engineer.changed`. */
  @Patch('partner-engineers/:engineerId')
  @Staff('platform_super_admin')
  async updateEngineer(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('engineerId') id: string, @Body() body: unknown) {
    uuidParam('engineerId', id);
    const b = parseBody(EngineerUpdate, body);
    const row = await this.db.tx(s, async (c) => {
      const before = (await c.query('SELECT status, partner_id FROM global.partner_engineers WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!before) throw Problems.notFound();
      await c.query('UPDATE global.partner_engineers SET display_name = COALESCE($2, display_name), status = COALESCE($3, status) WHERE id = $1',
        [id, b.display_name ?? null, b.status ?? null]);
      const g = (await c.query(`SELECT ${ENGINEER} FROM global.partner_engineers g WHERE g.id = $1`, [id])).rows[0];
      await auditStaff(c, req, s, { action: 'global.partner.engineer_changed', objectType: 'partner_engineer', objectId: id, reason: b.reason,
        details: { partner_id: before.partner_id, from: before.status, to: g.status },
        event: { type: 'partner.engineer.changed', aggregateId: id, payload: { engineer_id: id, partner_id: before.partner_id, from: before.status, to: g.status,
          reason: b.reason } } });
      return g;
    }, b.reason);
    return envelope(req, row);
  }

  /** The partner's log: every registration and change of the partner, its countries, engineers, certifications and arrangements. */
  @Get('partners/:partnerId/changes')
  @Staff(...READERS)
  async changes(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('partnerId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('partnerId', id);
    const { limit, after } = parsePage(q, 'int');
    const rows = await this.db.tx(s, async (c) => {
      if (!(await c.query('SELECT 1 FROM global.partners WHERE id = $1', [id])).rowCount) throw Problems.notFound();
      return (await c.query(`SELECT ${CHANGE} FROM global.partner_registry_changes x WHERE x.partner_id = $1 AND ($2::bigint IS NULL OR x.id > $2::bigint)
        ORDER BY x.id LIMIT $3`, [id, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => String(r.id));
    return envelope(req, page, { nextCursor });
  }

  // ---------------------------------------------------------------- certifications
  @Get('partner-certifications')
  @Staff(...READERS)
  async certifications(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const partner = uuidQuery('/partner_id', q.partner_id);
    const engineer = uuidQuery('/engineer_id', q.engineer_id);
    const status = oneOf('/status', q.status, CERTIFICATION_STATUSES);
    const scope = oneOf('/scope', q.scope, SCOPES);
    const { limit, after } = parsePage(q);
    const rows = await this.db.tx(s, async (c) => (await c.query(
      `SELECT ${CERTIFICATION} FROM global.partner_certifications c
        WHERE ($1::uuid IS NULL OR c.id > $1::uuid) AND ($2::uuid IS NULL OR c.partner_id = $2) AND ($3::uuid IS NULL OR c.engineer_id = $3)
          AND ($4::text IS NULL OR c.status = $4) AND ($5::text IS NULL OR c.scope = $5)
        ORDER BY c.id LIMIT $6`, [after, partner, engineer, status, scope, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** Proposes a certification (pending): another super administrator issues it. Emits `partner.certification.proposed`. */
  @Post('partner-certifications')
  @Staff('platform_super_admin')
  async propose(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(CertificationPropose, body);
    const row = await this.db.tx(s, async (c) => {
      if (!(await c.query('SELECT 1 FROM global.partners WHERE id = $1', [b.partner_id])).rowCount) throw Problems.validation([{ field: '/partner_id', message: 'no such partner' }]);
      if (b.engineer_id && !(await c.query('SELECT 1 FROM global.partner_engineers WHERE id = $1 AND partner_id = $2', [b.engineer_id, b.partner_id])).rowCount) {
        throw Problems.validation([{ field: '/engineer_id', message: 'no such engineer of this partner' }]);
      }
      return this.insertCertification(c, req, s, { ...b, engineer_id: b.engineer_id ?? null, renews_id: null });
    }, b.reason);
    res.status(201).setHeader('Location', `/api/v1/global/partner-certifications/${row.id}`);
    return envelope(req, row);
  }

  /** Expiry: active and suspended certifications expiring within `within_days` (or already past their date), with the live arrangements each supports. */
  @Get('partner-certification-expiry')
  @Staff(...READERS)
  async expiry(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const within = q.within_days === undefined ? NaN : Number(q.within_days);
    if (!Number.isInteger(within) || within < 1 || within > 365) throw Problems.validation([{ field: '/within_days', message: 'must be an integer from 1 to 365' }]);
    const out = await this.db.tx(s, async (c) => {
      const asOf = (await c.query(`SELECT to_char(current_date, 'YYYY-MM-DD') AS d`)).rows[0].d as string;
      const items = (await c.query(`SELECT ${CERTIFICATION},
          (c.expires_on < current_date) AS past_expiry,
          (SELECT count(*)::int FROM commercial.partner_support_arrangements a
            WHERE a.partner_id = c.partner_id AND a.status IN ('active', 'suspended') AND c.scope = ANY (a.scopes)) AS live_arrangements
          FROM global.partner_certifications c
         WHERE c.status IN ('active', 'suspended') AND c.expires_on < current_date + $1::int
         ORDER BY c.expires_on, c.id LIMIT 500`, [within])).rows;
      return { as_of: asOf, within_days: within, items };
    });
    return envelope(req, out);
  }

  /**
   * Runs the expiry check now (it also runs on the control plane's schedule, M16): marks
   * certifications past their date expired and announces, once, those
   * expiring within `notice_days`. Emits `partner.certification.expired` and
   * `partner.certification.expiring` (from the database).
   */
  @Post('partner-certification-expiry/run')
  @Staff('platform_super_admin')
  @HttpCode(200)
  async runExpiry(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(ExpiryRun, body);
    const out = await this.db.tx(s, async (c) => {
      const results = (await c.query(`SELECT certification_id, partner_id, engineer_id, scope, to_char(expires_on, 'YYYY-MM-DD') AS expires_on, outcome, live_arrangements
        FROM global.expire_partner_certifications($1)`, [b.notice_days])).rows;
      await auditStaff(c, req, s, { action: 'global.partner.expiry_checked', objectType: 'partner_certification', objectId: null,
        details: { notice_days: b.notice_days, expired: results.filter((r) => r.outcome === 'expired').length, expiring: results.filter((r) => r.outcome === 'expiring').length } });
      return { notice_days: b.notice_days, results };
    });
    return envelope(req, out);
  }

  @Get('partner-certifications/:certificationId')
  @Staff(...READERS)
  async certification(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('certificationId') id: string) {
    uuidParam('certificationId', id);
    const row = await this.db.tx(s, (c) => this.certificationRow(c, id));
    if (!row) throw Problems.notFound();
    return envelope(req, row);
  }

  /** Issues a pending certification, never by the person who proposed it (409 `partner.second_person_required`). Emits `partner.certification.issued`. */
  @Post('partner-certifications/:certificationId/issue')
  @Staff('platform_super_admin')
  @HttpCode(200)
  issue(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('certificationId') id: string, @Body() body: unknown) {
    return this.transition(req, s, id, body, 'active', 'pending', 'partner.certification.issued');
  }

  @Post('partner-certifications/:certificationId/suspend')
  @Staff('platform_super_admin')
  @HttpCode(200)
  suspend(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('certificationId') id: string, @Body() body: unknown) {
    return this.transition(req, s, id, body, 'suspended', null, 'partner.certification.status_changed');
  }

  /** Reinstates a suspended certification: never by the person who suspended it. */
  @Post('partner-certifications/:certificationId/reinstate')
  @Staff('platform_super_admin')
  @HttpCode(200)
  reinstate(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('certificationId') id: string, @Body() body: unknown) {
    return this.transition(req, s, id, body, 'active', 'suspended', 'partner.certification.status_changed');
  }

  /** Revokes a certification (final). */
  @Post('partner-certifications/:certificationId/revoke')
  @Staff('platform_super_admin')
  @HttpCode(200)
  revoke(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('certificationId') id: string, @Body() body: unknown) {
    return this.transition(req, s, id, body, 'revoked', null, 'partner.certification.status_changed');
  }

  /** Withdraws a pending proposal (final). */
  @Post('partner-certifications/:certificationId/withdraw')
  @Staff('platform_super_admin')
  @HttpCode(200)
  withdraw(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('certificationId') id: string, @Body() body: unknown) {
    return this.transition(req, s, id, body, 'withdrawn', null, 'partner.certification.status_changed');
  }

  /** Proposes the renewal of an active or expired certification: a new pending record that supersedes it when issued. */
  @Post('partner-certifications/:certificationId/renew')
  @Staff('platform_super_admin')
  async renew(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('certificationId') id: string, @Body() body: unknown) {
    uuidParam('certificationId', id);
    const b = parseBody(CertificationRenew, body);
    const row = await this.db.tx(s, async (c) => {
      const prev = (await c.query('SELECT partner_id, engineer_id, scope FROM global.partner_certifications WHERE id = $1', [id])).rows[0];
      if (!prev) throw Problems.notFound();
      return this.insertCertification(c, req, s, { ...b, partner_id: prev.partner_id, engineer_id: prev.engineer_id, scope: prev.scope, renews_id: id });
    }, b.reason);
    res.status(201).setHeader('Location', `/api/v1/global/partner-certifications/${row.id}`);
    return envelope(req, row);
  }

  // ---------------------------------------------------------------- support arrangements
  @Get('support-arrangements')
  @Staff(...READERS)
  async arrangements(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const partner = uuidQuery('/partner_id', q.partner_id);
    const env = uuidQuery('/environment_id', q.environment_id);
    const tenant = uuidQuery('/tenant_id', q.tenant_id);
    const status = oneOf('/status', q.status, ARRANGEMENT_STATUSES);
    const coverage = oneOf('/coverage', q.coverage, ['covered', 'lapsed'] as const);
    const { limit, after } = parsePage(q);
    const rows = await this.db.tx(s, async (c) => (await c.query(
      `SELECT * FROM (SELECT ${ARRANGEMENT} FROM commercial.partner_support_arrangements a
        WHERE ($1::uuid IS NULL OR a.id > $1::uuid) AND ($2::uuid IS NULL OR a.partner_id = $2) AND ($3::uuid IS NULL OR a.environment_id = $3)
          AND ($4::uuid IS NULL OR a.tenant_id = $4) AND ($5::text IS NULL OR a.status = $5)) r
        WHERE $6::text IS NULL OR ($6 = 'lapsed') = (cardinality(r.cover_gaps) > 0)
        ORDER BY r.id LIMIT $7`, [after, partner, env, tenant, status, coverage, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** Assigns a certified partner to support a national environment, optionally one customer and deployment (planned). Emits `partner.support.arranged`. */
  @Post('support-arrangements')
  @Staff('commercial_admin')
  async arrange(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(ArrangementCreate, body);
    if (b.deployment_registration_id && !b.tenant_id) throw Problems.validation([{ field: '/tenant_id', message: 'a deployment registration names its customer' }]);
    const row = await this.db.tx(s, async (c) => {
      const id = (await c.query(`INSERT INTO commercial.partner_support_arrangements (partner_id, environment_id, tenant_id, deployment_registration_id, scopes,
          support_tier, starts_on, ends_on, agreement_reference) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [b.partner_id, b.environment_id, b.tenant_id ?? null, b.deployment_registration_id ?? null, b.scopes, b.support_tier ?? null, b.starts_on,
          b.ends_on ?? null, b.agreement_reference ?? null])).rows[0].id;
      const a = await this.arrangement(c, id);
      await auditStaff(c, req, s, { action: 'global.partner.support_arranged', objectType: 'support_arrangement', objectId: id, reason: b.reason,
        details: { partner_id: a.partner_id, environment_id: a.environment_id, tenant_id: a.tenant_id, scopes: a.scopes, support_tier: a.support_tier },
        event: { type: 'partner.support.arranged', aggregateId: id, payload: { arrangement_id: id, partner_id: a.partner_id, environment_id: a.environment_id,
          tenant_id: a.tenant_id, deployment_registration_id: a.deployment_registration_id, scopes: a.scopes, support_tier: a.support_tier,
          starts_on: a.starts_on, ends_on: a.ends_on, status: a.status } } });
      return a;
    }, b.reason);
    res.status(201).setHeader('Location', `/api/v1/global/support-arrangements/${row.id}`);
    return envelope(req, row);
  }

  @Get('support-arrangements/:arrangementId')
  @Staff(...READERS)
  async arrangementGet(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('arrangementId') id: string) {
    uuidParam('arrangementId', id);
    const row = await this.db.tx(s, (c) => this.arrangement(c, id));
    if (!row) throw Problems.notFound();
    return envelope(req, row);
  }

  /** Changes an arrangement or moves it through its lifecycle, with the reason. Emits `partner.support.status_changed` or `partner.support.changed`. */
  @Patch('support-arrangements/:arrangementId')
  @Staff('commercial_admin')
  async arrangementUpdate(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('arrangementId') id: string, @Body() body: unknown) {
    uuidParam('arrangementId', id);
    const b = parseBody(ArrangementUpdate, body) as Record<string, unknown> & { reason: string };
    const cols = ARRANGEMENT_CHANGEABLE.filter((k) => b[k] !== undefined);
    const row = await this.db.tx(s, async (c) => {
      const before = (await c.query('SELECT status FROM commercial.partner_support_arrangements WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!before) throw Problems.notFound();
      await c.query(`UPDATE commercial.partner_support_arrangements SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...cols.map((k) => b[k])]);
      const a = await this.arrangement(c, id);
      const change = await lastChange(c, id);
      await auditStaff(c, req, s, { action: 'global.partner.support_changed', objectType: 'support_arrangement', objectId: id, reason: b.reason,
        details: { partner_id: a.partner_id, tenant_id: a.tenant_id, from: before.status, to: a.status, fields: cols },
        event: a.status !== before.status
          ? { type: 'partner.support.status_changed', aggregateId: id, payload: { arrangement_id: id, partner_id: a.partner_id, environment_id: a.environment_id,
              tenant_id: a.tenant_id, from: before.status, to: a.status, reason: b.reason } }
          : { type: 'partner.support.changed', aggregateId: id, payload: { arrangement_id: id, partner_id: a.partner_id, changed_fields: change?.changed_fields ?? cols,
              previous: change?.previous ?? {}, reason: b.reason } } });
      return a;
    }, b.reason);
    return envelope(req, row);
  }

  // ---------------------------------------------------------------- helpers
  private async partner(c: PoolClient, id: string) {
    return (await c.query(`SELECT ${PARTNER} FROM global.partners p WHERE p.id = $1`, [id])).rows[0];
  }

  private async certificationRow(c: PoolClient, id: string) {
    return (await c.query(`SELECT ${CERTIFICATION} FROM global.partner_certifications c WHERE c.id = $1`, [id])).rows[0];
  }

  private async arrangement(c: PoolClient, id: string) {
    return (await c.query(`SELECT ${ARRANGEMENT} FROM commercial.partner_support_arrangements a WHERE a.id = $1`, [id])).rows[0];
  }

  private async insertCertification(c: PoolClient, req: Request, s: StaffPrincipal, b: {
    partner_id: string; engineer_id: string | null; scope: string; level: string; support_tiers: string[]; valid_from: string; expires_on: string;
    evidence_reference: string; issuer: string; renews_id: string | null; reason?: string;
  }) {
    const id = (await c.query(`INSERT INTO global.partner_certifications (partner_id, engineer_id, scope, level, support_tiers, valid_from, expires_on,
        evidence_reference, issuer, renews_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [b.partner_id, b.engineer_id, b.scope, b.level, b.support_tiers, b.valid_from, b.expires_on, b.evidence_reference, b.issuer, b.renews_id])).rows[0].id;
    const r = await this.certificationRow(c, id);
    await auditStaff(c, req, s, { action: 'global.partner.certification_proposed', objectType: 'partner_certification', objectId: id, reason: b.reason,
      details: { partner_id: r.partner_id, engineer_id: r.engineer_id, scope: r.scope, level: r.level, renews_id: r.renews_id },
      event: { type: 'partner.certification.proposed', aggregateId: id, payload: { certification_id: id, partner_id: r.partner_id, engineer_id: r.engineer_id,
        scope: r.scope, level: r.level, support_tiers: r.support_tiers, valid_from: r.valid_from, expires_on: r.expires_on, renews_id: r.renews_id } } });
    return r;
  }

  private async transition(req: Request, s: StaffPrincipal, id: string, body: unknown, to: string, from: string | null, eventType: string) {
    uuidParam('certificationId', id);
    const b = parseBody(ReasonOnly, body);
    const row = await this.db.tx(s, async (c) => {
      const before = (await c.query('SELECT status, renews_id FROM global.partner_certifications WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!before) throw Problems.notFound();
      if (from !== null && before.status !== from) {
        throw new ApiProblem(409, 'partner.invalid_transition', 'A platform rule refused the change',
          `the certification is ${before.status}, not ${from}`);
      }
      await c.query('UPDATE global.partner_certifications SET status = $2 WHERE id = $1', [id, to]);
      const r = await this.certificationRow(c, id);
      await auditStaff(c, req, s, { action: `global.partner.certification_${to === 'active' && from === 'pending' ? 'issued' : to === 'active' ? 'reinstated' : to}`,
        objectType: 'partner_certification', objectId: id, reason: b.reason,
        details: { partner_id: r.partner_id, engineer_id: r.engineer_id, scope: r.scope, from: before.status, to: r.status, renews_id: r.renews_id },
        event: { type: eventType, aggregateId: id, payload: { certification_id: id, partner_id: r.partner_id, engineer_id: r.engineer_id, scope: r.scope,
          from: before.status, to: r.status, reason: b.reason, ...(eventType === 'partner.certification.issued'
            ? { issued_by: r.issued_by, level: r.level, support_tiers: r.support_tiers, expires_on: r.expires_on, renews_id: r.renews_id } : {}) } } });
      return r;
    }, b.reason);
    return envelope(req, row);
  }
}
