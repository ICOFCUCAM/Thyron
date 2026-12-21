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
import { auditStaff, type StaffEvent } from '../global/staff-actions';

const reason = z.string().trim().min(5).max(500);
const lang = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,4}$/, 'must be a BCP 47 language tag');
const zone = z.string().regex(/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$|^UTC$/, 'must be an IANA time zone name');
const region = z.string().trim().min(2).max(64);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const json = z.record(z.string(), z.unknown());
const PROFILE_TYPES = ['election', 'political_advertising', 'campaign_finance', 'privacy', 'data_protection', 'platform_rules',
  'accessibility', 'records', 'intelligence_law', 'evidence'] as const;

/** What both a super administrator and the environment's national administrator may change (migration 0014 column grants). */
const SHARED_FIELDS = ['name', 'additional_languages', 'time_zones', 'default_currency', 'configuration', 'security_requirements',
  'processing_regions', 'ai_processing_regions', 'cross_border_transfers'] as const;
/** Residency and hosting: THYRON super administrators only, and fixed once the environment has been active. */
const SUPER_FIELDS = ['default_language', 'data_region', 'deployment_id'] as const;

const settings = {
  additional_languages: z.array(lang).max(40).optional(),
  time_zones: z.array(zone).min(1).max(20).optional(),
  default_currency: z.string().regex(/^[A-Z]{3}$/, 'must be an ISO 4217 code').nullable().optional(),
  configuration: json.optional(),
  security_requirements: json.optional(),
  processing_regions: z.array(region).max(10).optional(),
  ai_processing_regions: z.array(region).max(10).optional(),
  cross_border_transfers: z.enum(['prohibited', 'with_safeguards', 'permitted']).optional(),
};
const ModuleRow = z.strictObject({ module_code: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), status: z.enum(['available', 'restricted', 'unavailable']),
  restriction_note: z.string().trim().min(2).max(500).nullable().optional() });
const EnvironmentCreate = z.strictObject({
  country_code: z.string().regex(/^[A-Z]{2}$/, 'must be two capital letters (ISO 3166-1 alpha-2)'),
  name: z.string().trim().min(2).max(120),
  default_language: lang,
  data_region: region.nullable().optional(),
  deployment_id: z.uuid().nullable().optional(),
  ...settings,
  module_availability: z.array(ModuleRow).max(50).default([]),
  reason,
});
const EnvironmentUpdate = z.strictObject({
  name: z.string().trim().min(2).max(120).optional(),
  default_language: lang.optional(),
  data_region: region.nullable().optional(),
  deployment_id: z.uuid().nullable().optional(),
  ...settings,
  reason,
});
const StatusChange = z.strictObject({ status: z.enum(['suspended', 'active', 'retired']), reason });
const PlatformAvailability = z.strictObject({ status: z.enum(['unverified', 'verified_available', 'restricted', 'unavailable']), note: z.string().trim().min(2).max(500).nullable().optional(), reason });
const ServiceAvailability = z.strictObject({ status: z.enum(['available', 'restricted', 'unavailable']), restriction_note: z.string().trim().min(2).max(500).nullable().optional(), reason });
const JurisdictionCreate = z.strictObject({
  code: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/), name: z.string().trim().min(2).max(160),
  level: z.enum(['supranational', 'national', 'state', 'province', 'region', 'district', 'municipality']),
  parent_id: z.uuid().nullable().optional(), reason,
});
const ProfileCreate = z.strictObject({ jurisdiction_id: z.uuid(), profile_type: z.enum(PROFILE_TYPES), rules: json,
  effective_from: date.nullable().optional(), effective_until: date.nullable().optional(), reason });
const ProfileUpdate = z.strictObject({ rules: json.optional(), effective_from: date.nullable().optional(), effective_until: date.nullable().optional(), reason });
const ProfileReview = z.strictObject({
  decision: z.enum(['approve', 'return']),
  reviewed_by: z.string().trim().min(2).max(200).optional(),
  reason,
}).refine((b) => b.decision !== 'approve' || b.reviewed_by !== undefined, { path: ['reviewed_by'], message: 'name the qualified counsel who reviewed the rules' });
const ReasonOnly = z.strictObject({ reason });

const ENV = `e.id, e.country_id, (SELECT iso_code FROM global.countries c WHERE c.id = e.country_id) AS country_code, e.name, e.default_language,
  e.additional_languages, e.default_currency, e.time_zones, e.deployment_id, e.data_region, e.processing_regions, e.ai_processing_regions,
  e.cross_border_transfers, e.security_requirements, e.configuration, e.configuration_version, e.status, e.created_at, e.updated_at`;
const PROFILE = `p.id, p.jurisdiction_id, p.profile_type, p.version, p.rules, p.review_status, p.reviewed_by, p.reviewed_at,
  to_char(p.effective_from, 'YYYY-MM-DD') AS effective_from, to_char(p.effective_until, 'YYYY-MM-DD') AS effective_until,
  p.created_by, p.approved_by, p.created_at`;
const JURISDICTION = 'id, environment_id, parent_id, code, name, level';

const READERS = ['platform_super_admin', 'platform_operator', 'national_admin'];
const EDITORS = ['platform_super_admin', 'national_admin'];

function uuidParam(name: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field: name, message: 'must be a UUID' }]);
  return v;
}

/** Fields of `b` that are set and listed in `allowed`. */
function named(b: Record<string, unknown>, allowed: readonly string[]) {
  return allowed.filter((k) => b[k] !== undefined);
}

const JSON_COLUMNS = new Set(['configuration', 'security_requirements']);
const param = (k: string, v: unknown) => (JSON_COLUMNS.has(k) ? JSON.stringify(v) : v);
const cast = (k: string) => (JSON_COLUMNS.has(k) ? '::jsonb' : '');

/**
 * The national configuration engine (specification 02 section 1.2, F-001).
 * One environment per country: languages, time zones, currency, data
 * residency, security settings, platform and service availability, and the
 * jurisdiction rules registry. THYRON super administrators create and
 * activate environments; each country's national administrator configures
 * only its own (the database role thyron_national_admin and row-level
 * security keep it there: another country's environment answers 404).
 *
 * Every committed change becomes one immutable configuration version with
 * its reason (migration 0014); every change is also audited in the platform
 * chain and announced through the outbox.
 */
@Controller('api/v1/national/environments')
export class NationalController {
  constructor(private readonly db: StaffDbService) {}

  // ------------------------------------------------------------ environments
  @Post()
  @Staff('platform_super_admin')
  async create(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(EnvironmentCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const country = (await c.query('SELECT id, status FROM global.countries WHERE iso_code = $1', [b.country_code])).rows[0];
      if (!country) throw Problems.validation([{ field: '/country_code', message: 'is not a registered country' }]);
      if (country.status !== 'supported') throw new ApiProblem(409, 'national.country_not_supported', 'The country is not supported', `The country is ${country.status}.`);
      const cols = ['country_id', 'name', 'default_language', 'status', ...named(b, ['data_region', 'deployment_id', ...SHARED_FIELDS.filter((k) => k !== 'name')])];
      const values: unknown[] = [country.id, b.name, b.default_language, 'pending_validation', ...cols.slice(4).map((k) => param(k, (b as Record<string, unknown>)[k]))];
      const ins = await c.query(`INSERT INTO national.environments (${cols.join(', ')}) VALUES (${cols.map((k, i) => `$${i + 1}${cast(k)}`).join(', ')}) RETURNING id`, values);
      const id = ins.rows[0].id as string;
      for (const m of b.module_availability) {
        await c.query('INSERT INTO national.service_availability (environment_id, module_code, status, restriction_note) VALUES ($1, $2, $3, $4)',
          [id, m.module_code, m.status, m.restriction_note ?? null]);
      }
      const r = await this.environment(c, id);
      await auditStaff(c, req, s, { action: 'national.environment.created', objectType: 'national_environment', objectId: id, details: { reason: b.reason },
        event: { type: 'national.environment.created', aggregateId: id,
          payload: { environment_id: id, country_id: r.country_id, name: r.name, default_language: r.default_language, data_region: r.data_region, status: r.status } } });
      return r;
    }, b.reason);
    res.status(201).setHeader('Location', `/api/v1/national/environments/${row.id}`);
    return envelope(req, row);
  }

  @Get()
  @Staff(...READERS)
  async list(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['pending', 'pending_validation', 'active', 'suspended', 'retired'].includes(status)) {
      throw Problems.validation([{ field: '/status', message: 'is not an environment status' }]);
    }
    const rows = await this.db.tx(s, async (c) => (await c.query(
      `SELECT ${ENV} FROM national.environments e WHERE ($1::uuid IS NULL OR e.id > $1::uuid) AND ($2::text IS NULL OR e.status = $2) ORDER BY e.id LIMIT $3`,
      [after, status, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get(':environmentId')
  @Staff(...READERS)
  async get(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string) {
    uuidParam('environmentId', id);
    return envelope(req, await this.db.tx(s, (c) => this.environment(c, id)));
  }

  @Patch(':environmentId')
  @Staff(...EDITORS)
  async update(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string, @Body() body: unknown) {
    uuidParam('environmentId', id);
    const b = parseBody(EnvironmentUpdate, body) as Record<string, unknown> & { reason: string };
    if (s.role === 'national_admin' && named(b, SUPER_FIELDS).length > 0) throw Problems.roleRequired();
    const cols = named(b, [...SHARED_FIELDS, ...SUPER_FIELDS]);
    if (cols.length === 0) throw Problems.validation([{ field: '/', message: 'name at least one setting to change' }]);
    const row = await this.db.tx(s, async (c) => {
      const before = await this.environment(c, id);
      await c.query(`UPDATE national.environments SET ${cols.map((k, i) => `${k} = $${i + 2}${cast(k)}`).join(', ')} WHERE id = $1`,
        [id, ...cols.map((k) => param(k, b[k]))]);
      const r = await this.environment(c, id);
      await this.audit(c, req, s, 'national.environment.updated', 'national_environment', id, before, r, b.reason, { fields: cols });
      return r;
    }, b.reason);
    return envelope(req, row);
  }

  /** First activation: the database checks the country, an approved data-protection profile and the deployment (migration 0014). */
  @Post(':environmentId/activate')
  @Staff('platform_super_admin')
  @HttpCode(200)
  async activate(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string, @Body() body: unknown) {
    uuidParam('environmentId', id);
    const b = parseBody(ReasonOnly, body);
    return envelope(req, await this.changeStatus(req, s, id, 'active', b.reason, ['pending', 'pending_validation']));
  }

  /** Suspend, resume (suspended to active) or retire. Retirement is final. */
  @Post(':environmentId/status')
  @Staff('platform_super_admin')
  @HttpCode(200)
  async status(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string, @Body() body: unknown) {
    uuidParam('environmentId', id);
    const b = parseBody(StatusChange, body);
    return envelope(req, await this.changeStatus(req, s, id, b.status, b.reason, b.status === 'active' ? ['suspended'] : null));
  }

  @Get(':environmentId/configuration-versions')
  @Staff(...READERS)
  async versions(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('environmentId', id);
    const { limit, after } = parsePage(q, 'int');
    const rows = await this.db.tx(s, async (c) => {
      await this.environment(c, id);
      return (await c.query(
        `SELECT id, environment_id, version, configuration, changed_by, change_reason, created_at FROM national.configuration_versions
          WHERE environment_id = $1 AND ($2::int IS NULL OR version < $2::int) ORDER BY version DESC LIMIT $3`, [id, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => String(r.version));
    return envelope(req, page, { nextCursor });
  }

  /** The current configuration package: what a deployment loads for this country. */
  @Get(':environmentId/package')
  @Staff(...READERS)
  async package(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string) {
    uuidParam('environmentId', id);
    const pkg = await this.db.tx(s, async (c) => {
      await this.environment(c, id);
      return (await c.query('SELECT national.configuration_package($1) AS p', [id])).rows[0].p;
    });
    return envelope(req, pkg);
  }

  // ------------------------------------------------------------ availability
  @Put(':environmentId/platforms/:platformId')
  @Staff(...EDITORS)
  async platform(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string, @Param('platformId') platformId: string, @Body() body: unknown) {
    uuidParam('environmentId', id);
    uuidParam('platformId', platformId);
    const b = parseBody(PlatformAvailability, body);
    const row = await this.db.tx(s, async (c) => {
      const before = await this.environment(c, id);
      const p = (await c.query('SELECT code FROM global.platforms WHERE id = $1', [platformId])).rows[0];
      if (!p) throw Problems.notFound();
      const r = (await c.query(
        `INSERT INTO national.platform_availability (environment_id, platform_id, status, note) VALUES ($1, $2, $3, $4)
         ON CONFLICT (environment_id, platform_id) DO UPDATE SET status = EXCLUDED.status, note = EXCLUDED.note
         RETURNING environment_id, platform_id, $5::text AS platform_code, status, note, verified_at, verified_by`,
        [id, platformId, b.status, b.note ?? null, p.code])).rows[0];
      await this.audit(c, req, s, 'national.platform_availability.set', 'national_environment', id, before, await this.environment(c, id), b.reason,
        { platform_code: p.code, status: b.status });
      return r;
    }, b.reason);
    return envelope(req, row);
  }

  @Put(':environmentId/modules/:moduleId')
  @Staff(...EDITORS)
  async module(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string, @Param('moduleId') moduleId: string, @Body() body: unknown) {
    uuidParam('environmentId', id);
    uuidParam('moduleId', moduleId);
    const b = parseBody(ServiceAvailability, body);
    const row = await this.db.tx(s, async (c) => {
      const before = await this.environment(c, id);
      const m = (await c.query('SELECT code FROM global.service_modules WHERE id = $1', [moduleId])).rows[0];
      if (!m) throw Problems.notFound();
      const r = (await c.query(
        `INSERT INTO national.service_availability (environment_id, module_code, status, restriction_note) VALUES ($1, $2, $3, $4)
         ON CONFLICT (environment_id, module_code) DO UPDATE SET status = EXCLUDED.status, restriction_note = EXCLUDED.restriction_note
         RETURNING environment_id, module_code, status, restriction_note`,
        [id, m.code, b.status, b.restriction_note ?? null])).rows[0];
      await this.audit(c, req, s, 'national.service_availability.set', 'national_environment', id, before, await this.environment(c, id), b.reason,
        { module_code: m.code, status: b.status });
      return r;
    }, b.reason);
    return envelope(req, row);
  }

  // ------------------------------------------------------------ jurisdictions
  @Get(':environmentId/jurisdictions')
  @Staff(...READERS)
  async jurisdictions(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('environmentId', id);
    const { limit, after } = parsePage(q);
    const rows = await this.db.tx(s, async (c) => {
      await this.environment(c, id);
      return (await c.query(`SELECT ${JURISDICTION} FROM national.jurisdictions WHERE environment_id = $1 AND ($2::uuid IS NULL OR id > $2::uuid) ORDER BY id LIMIT $3`,
        [id, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post(':environmentId/jurisdictions')
  @Staff(...EDITORS)
  async addJurisdiction(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string, @Body() body: unknown) {
    uuidParam('environmentId', id);
    const b = parseBody(JurisdictionCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const before = await this.environment(c, id);
      const r = (await c.query(`INSERT INTO national.jurisdictions (environment_id, parent_id, code, name, level) VALUES ($1, $2, $3, $4, $5) RETURNING ${JURISDICTION}`,
        [id, b.parent_id ?? null, b.code, b.name, b.level])).rows[0];
      await this.audit(c, req, s, 'national.jurisdiction.added', 'jurisdiction', r.id, before, await this.environment(c, id), b.reason, { code: b.code, level: b.level });
      return r;
    }, b.reason);
    res.status(201).setHeader('Location', `/api/v1/national/environments/${id}/jurisdictions/${row.id}`);
    return envelope(req, row);
  }

  // ------------------------------------------------------------ rules registry
  @Get(':environmentId/rules')
  @Staff(...READERS)
  async rules(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('environmentId', id);
    const { limit, after } = parsePage(q);
    const status = q.review_status === undefined ? null : String(q.review_status);
    if (status !== null && !['draft', 'under_review', 'approved', 'superseded', 'withdrawn'].includes(status)) {
      throw Problems.validation([{ field: '/review_status', message: 'is not a review status' }]);
    }
    const rows = await this.db.tx(s, async (c) => {
      await this.environment(c, id);
      return (await c.query(
        `SELECT ${PROFILE} FROM national.jurisdiction_profiles p JOIN national.jurisdictions j ON j.id = p.jurisdiction_id
          WHERE j.environment_id = $1 AND ($2::text IS NULL OR p.review_status = $2) AND ($3::uuid IS NULL OR p.id > $3::uuid) ORDER BY p.id LIMIT $4`,
        [id, status, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** A new draft: the next version of this jurisdiction's profile of this type. */
  @Post(':environmentId/rules')
  @Staff(...EDITORS)
  async draftRules(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string, @Body() body: unknown) {
    uuidParam('environmentId', id);
    const b = parseBody(ProfileCreate, body);
    const row = await this.db.tx(s, async (c) => {
      await this.environment(c, id);
      const j = (await c.query('SELECT id FROM national.jurisdictions WHERE id = $1 AND environment_id = $2 FOR UPDATE', [b.jurisdiction_id, id])).rows[0];
      if (!j) throw Problems.validation([{ field: '/jurisdiction_id', message: 'is not a jurisdiction of this environment' }]);
      const next = (await c.query('SELECT COALESCE(max(version), 0) + 1 AS v FROM national.jurisdiction_profiles WHERE jurisdiction_id = $1 AND profile_type = $2',
        [b.jurisdiction_id, b.profile_type])).rows[0].v;
      const ins = await c.query(
        `INSERT INTO national.jurisdiction_profiles (jurisdiction_id, profile_type, version, rules, effective_from, effective_until)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6) RETURNING id`,
        [b.jurisdiction_id, b.profile_type, next, JSON.stringify(b.rules), b.effective_from ?? null, b.effective_until ?? null]);
      const r = await this.profile(c, id, ins.rows[0].id);
      await auditStaff(c, req, s, { action: 'national.rules.drafted', objectType: 'jurisdiction_profile', objectId: r.id,
        details: { reason: b.reason, environment_id: id, profile_type: r.profile_type, version: r.version } });
      return r;
    }, b.reason);
    res.status(201).setHeader('Location', `/api/v1/national/environments/${id}/rules/${row.id}`);
    return envelope(req, row);
  }

  /** Drafts only: once submitted, the rules and dates are fixed (a new version is drafted instead). */
  @Patch(':environmentId/rules/:profileId')
  @Staff(...EDITORS)
  async editRules(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string, @Param('profileId') profileId: string, @Body() body: unknown) {
    uuidParam('environmentId', id);
    uuidParam('profileId', profileId);
    const b = parseBody(ProfileUpdate, body) as Record<string, unknown> & { reason: string };
    const cols = named(b, ['rules', 'effective_from', 'effective_until']);
    if (cols.length === 0) throw Problems.validation([{ field: '/', message: 'name at least one field to change' }]);
    const row = await this.db.tx(s, async (c) => {
      await this.profile(c, id, profileId);
      await c.query(`UPDATE national.jurisdiction_profiles SET ${cols.map((k, i) => `${k} = $${i + 2}${k === 'rules' ? '::jsonb' : ''}`).join(', ')} WHERE id = $1`,
        [profileId, ...cols.map((k) => (k === 'rules' ? JSON.stringify(b[k]) : b[k]))]);
      const r = await this.profile(c, id, profileId);
      await auditStaff(c, req, s, { action: 'national.rules.edited', objectType: 'jurisdiction_profile', objectId: profileId, details: { reason: b.reason, fields: cols } });
      return r;
    }, b.reason);
    return envelope(req, row);
  }

  @Post(':environmentId/rules/:profileId/submit')
  @Staff(...EDITORS)
  @HttpCode(200)
  async submitRules(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string, @Param('profileId') profileId: string, @Body() body: unknown) {
    const b = parseBody(ReasonOnly, body);
    return envelope(req, await this.review(req, s, id, profileId, 'under_review', null, b.reason, 'national.rules.submitted'));
  }

  /**
   * Approval or return to draft, by a THYRON super administrator who did not
   * write the rules, naming the qualified counsel who reviewed them. Approval
   * supersedes the previous approved version and makes a new configuration
   * version.
   */
  @Post(':environmentId/rules/:profileId/review')
  @Staff('platform_super_admin')
  @HttpCode(200)
  async reviewRules(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string, @Param('profileId') profileId: string, @Body() body: unknown) {
    const b = parseBody(ProfileReview, body);
    return b.decision === 'approve'
      ? envelope(req, await this.review(req, s, id, profileId, 'approved', b.reviewed_by!, b.reason, 'national.rules.approved'))
      : envelope(req, await this.review(req, s, id, profileId, 'draft', null, b.reason, 'national.rules.returned'));
  }

  @Post(':environmentId/rules/:profileId/withdraw')
  @Staff(...EDITORS)
  @HttpCode(200)
  async withdrawRules(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('environmentId') id: string, @Param('profileId') profileId: string, @Body() body: unknown) {
    const b = parseBody(ReasonOnly, body);
    return envelope(req, await this.review(req, s, id, profileId, 'withdrawn', null, b.reason, 'national.rules.withdrawn'));
  }

  // ------------------------------------------------------------ helpers
  /** The environment, if the caller may see it (row-level security); otherwise 404. */
  private async environment(c: PoolClient, id: string) {
    const r = (await c.query(`SELECT ${ENV} FROM national.environments e WHERE e.id = $1`, [id])).rows[0];
    if (!r) throw Problems.notFound();
    return r;
  }

  private async profile(c: PoolClient, envId: string, profileId: string) {
    const r = (await c.query(`SELECT ${PROFILE} FROM national.jurisdiction_profiles p JOIN national.jurisdictions j ON j.id = p.jurisdiction_id
      WHERE p.id = $1 AND j.environment_id = $2`, [profileId, envId])).rows[0];
    if (!r) throw Problems.notFound();
    return r;
  }

  private async review(req: Request, s: StaffPrincipal, envId: string, profileId: string, to: string, counsel: string | null, why: string, action: string) {
    uuidParam('environmentId', envId);
    uuidParam('profileId', profileId);
    return this.db.tx(s, async (c) => {
      const before = await this.environment(c, envId);
      const p = await this.profile(c, envId, profileId);
      if (p.review_status === to) throw new ApiProblem(409, 'national.rules_already_' + to, `The rules are already ${to.replace('_', ' ')}`);
      if (to === 'approved') {
        await c.query(`UPDATE national.jurisdiction_profiles SET review_status = 'approved', reviewed_by = $2, reviewed_at = now() WHERE id = $1`, [profileId, counsel]);
      } else {
        await c.query('UPDATE national.jurisdiction_profiles SET review_status = $2 WHERE id = $1', [profileId, to]);
      }
      const r = await this.profile(c, envId, profileId);
      const after = await this.environment(c, envId);
      const events: StaffEvent[] = [];
      if (to === 'approved') {
        events.push({ type: 'national.rules.approved', aggregateId: profileId, payload: { environment_id: envId, jurisdiction_id: r.jurisdiction_id,
          profile_type: r.profile_type, version: r.version, reviewed_by: counsel, effective_from: r.effective_from, effective_until: r.effective_until } });
      }
      if (after.configuration_version !== before.configuration_version) events.push(this.configEvent(s, after, why));
      await auditStaff(c, req, s, { action, objectType: 'jurisdiction_profile', objectId: profileId,
        details: { reason: why, environment_id: envId, from: p.review_status, to, reviewed_by: counsel ?? undefined }, events });
      return r;
    }, why);
  }

  private async changeStatus(req: Request, s: StaffPrincipal, id: string, to: string, why: string, from: string[] | null) {
    return this.db.tx(s, async (c) => {
      const before = await this.environment(c, id);
      if (before.status === to) throw new ApiProblem(409, 'national.status_unchanged', `The environment is already ${to}`);
      if (from && !from.includes(before.status)) {
        throw new ApiProblem(409, 'rule.violated', 'A platform rule refused the change',
          to === 'active' && before.status === 'suspended' ? 'A suspended environment is resumed through the status operation.' : `An environment that is ${before.status} cannot become ${to} this way.`);
      }
      await c.query('UPDATE national.environments SET status = $2 WHERE id = $1', [id, to]);
      const r = await this.environment(c, id);
      await auditStaff(c, req, s, { action: 'national.environment.status_changed', objectType: 'national_environment', objectId: id,
        details: { reason: why, from: before.status, to },
        event: { type: 'national.environment.status_changed', aggregateId: id, payload: { environment_id: id, country_id: r.country_id, from: before.status, to, reason: why } } });
      return r;
    }, why);
  }

  private configEvent(s: StaffPrincipal, env: { id: string; configuration_version: number }, why: string): StaffEvent {
    return { type: 'national.configuration.updated', aggregateId: env.id, aggregateType: 'national_environment',
      payload: { environment_id: env.id, configuration_version: env.configuration_version, changed_by: s.operatorId, change_reason: why } };
  }

  /** Audits a configuration change; announces the new version if the change made one. */
  private async audit(c: PoolClient, req: Request, s: StaffPrincipal, action: string, objectType: string, objectId: string,
    before: { configuration_version: number }, after: { id: string; configuration_version: number }, why: string, details: Record<string, unknown>) {
    const changed = after.configuration_version !== before.configuration_version;
    await auditStaff(c, req, s, { action, objectType, objectId, details: { ...details, reason: why, configuration_version: after.configuration_version },
      event: changed ? this.configEvent(s, after, why) : undefined });
  }
}
