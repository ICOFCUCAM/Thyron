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
import { newInvitationToken } from '../organisation/customer-actions';
import { auditStaff } from './staff-actions';

const reason = z.string().trim().min(5).max(500);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const TENANT_TYPES = ['government', 'enterprise', 'agency', 'ngo', 'international_organisation', 'political_organisation'] as const;
const EDITIONS = ['institutional', 'enterprise', 'agency', 'national', 'sovereign'] as const;
const AUTHORITIES = ['commercial_management', 'commercial_and_legal', 'executive_and_legal', 'board_or_delegated', 'board', 'executive_legal_security',
  'contract_and_security'] as const;

const Onboard = z.strictObject({
  national_environment_id: z.guid(), tenant_type: z.enum(TENANT_TYPES), edition: z.enum(EDITIONS), legal_name: z.string().trim().min(2).max(200),
  registration_country: z.string().regex(/^[A-Z]{2}$/).optional(),
  owner_email: z.string().trim().max(320).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, 'must be an e-mail address').transform((v) => v.toLowerCase()),
});
const TenantUpdate = z.strictObject({ legal_name: z.string().trim().min(2).max(200).optional(), status: z.enum(['active', 'suspended', 'terminated']).optional(),
  vetting_level: z.enum(['standard', 'enhanced']).optional(), vetted_by: z.string().trim().min(2).max(200).optional(), reason });
const ContractCreate = z.strictObject({ tenant_id: z.guid(), reference: z.string().trim().min(1).max(80),
  contract_type: z.enum(['master_services', 'programme', 'agency_partner', 'enterprise', 'pilot']),
  /** Optional: by default the authority the §16 matrix gives the contract's edition (global.approval_rules, migration 0035). A stricter one may be named. */
  approval_authority: z.enum(AUTHORITIES).optional(),
  /** Optional: the customer's edition by default. */
  edition: z.enum(EDITIONS).optional(),
  status: z.enum(['draft', 'negotiation']).default('draft'), term_start: date.optional(), term_end: date.optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(), total_contract_value_minor: z.number().int().min(0).optional(),
  renewal_notice_days: z.array(z.number().int().min(1).max(365)).min(1).max(5).optional() });
/**
 * Who approved a contract is never typed in: signing needs the named approvals
 * (POST /global/contracts/{id}/approvals) and the database writes approved_by
 * from them (migration 0035).
 */
const ContractUpdate = z.strictObject({ status: z.enum(['negotiation', 'signed', 'active', 'expired', 'terminated']).optional(),
  signed_at: z.iso.datetime({ offset: true }).optional(), approval_authority: z.enum(AUTHORITIES).optional(), edition: z.enum(EDITIONS).optional(),
  term_start: date.optional(), term_end: date.optional(), total_contract_value_minor: z.number().int().min(0).optional(),
  renewal_notice_days: z.array(z.number().int().min(1).max(365)).min(1).max(5).optional(), reason });
const LicenceCreate = z.strictObject({ contract_id: z.guid(), licence_model: z.enum(['subscription', 'perpetual']), edition: z.enum(EDITIONS),
  licensed_entity: z.string().trim().min(2).max(200), licensed_version_scope: z.string().trim().min(1).max(40).optional(),
  term_months: z.union([z.literal(12), z.literal(36), z.literal(60)]).optional(), term_start: date,
  exclusive: z.boolean().default(false), transferable: z.boolean().default(false) });
const LicenceStatus = z.strictObject({ status: z.enum(['active', 'suspended', 'terminated']), reason });
const longText = z.string().trim().min(2).max(2000);
/** What a licence covers (specification 11 §4.3; commercial.licence_entitlements, migration 0004): also what its offline licence file carries. */
const LicenceTerms = z.strictObject({
  jurisdictions: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/, 'must be a jurisdiction code')).min(1).max(100)
    .refine((a) => new Set(a).size === a.length, 'lists each jurisdiction once'),
  environments: z.number().int().min(1).max(100), institutional_users: z.number().int().min(1), connected_accounts: z.number().int().min(0).default(0),
  api_requests_per_minute: z.number().int().min(1).default(600), data_limits: z.record(z.string(), z.number()).default({}),
  deployment_model: z.enum(['vendor_operated', 'customer_operated', 'hybrid']), affiliates: z.array(z.string().trim().min(2).max(200)).max(50).default([]),
  subcontracting_rights: longText.nullable().optional(), partner_rights: longText.nullable().optional(), renewal_terms: longText.nullable().optional(),
  support_entitlement: longText, audit_rights: longText, reason });
const EntitlementCreate = z.strictObject({ licence_id: z.guid(), module_code: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), workspace_id: z.guid().optional(),
  limits: z.record(z.string(), z.number()).default({}),
  /** Add-on modules (billing class add_on, such as political own-mention monitoring) carry their charge (migration 0011). */
  charge: z.strictObject({ amount_minor: z.number().int().min(1), currency: z.string().regex(/^[A-Z]{3}$/), period: z.enum(['monthly', 'annual', 'one_off']) }).optional(),
  reason });
const EntitlementSwitch = z.strictObject({ enabled: z.boolean(), reason });

function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

async function patch(c: PoolClient, table: string, id: string, b: Record<string, unknown>, allowed: string[], returning: string) {
  const cols = allowed.filter((k) => b[k] !== undefined);
  if (cols.length === 0) throw Problems.validation([{ field: '/', message: 'name at least one field to change' }]);
  const r = await c.query(`UPDATE ${table} SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING ${returning}`, [id, ...cols.map((k) => b[k])]);
  if (r.rowCount === 0) throw Problems.notFound();
  return { row: r.rows[0], cols };
}

const TENANT = `id, national_environment_id, tenant_type, edition, legal_name, registration_country, status, publishing_suspended,
  vetting_level, vetted_by, vetted_at, created_at`;
const CONTRACT = `id, tenant_id, reference, contract_type, edition, status, approval_authority, approved_by, signed_at, to_char(term_start, 'YYYY-MM-DD') AS term_start,
  to_char(term_end, 'YYYY-MM-DD') AS term_end, currency, total_contract_value_minor, renewal_notice_days, created_by, created_at`;
const LICENCE = `id, tenant_id, contract_id, licence_model, edition, licensed_entity, licensed_version_scope, term_months, to_char(term_start, 'YYYY-MM-DD') AS term_start,
  to_char(term_end, 'YYYY-MM-DD') AS term_end, exclusive, transferable, status, created_at`;
const TERMS = `licence_id, tenant_id, jurisdictions, environments, institutional_users, connected_accounts, api_requests_per_minute, data_limits, deployment_model,
  affiliates, subcontracting_rights, partner_rights, renewal_terms, support_entitlement, audit_rights`;
const ENTITLEMENT = 'id, tenant_id, licence_id, module_code, workspace_id, enabled, limits, activated_at, deactivated_at, charge_minor, charge_currency, charge_period';

/**
 * Customer management for THYRON staff (specification 02 §1.3; F-002,
 * F-004, F-005). Super administrators onboard customers and run their
 * lifecycle; commercial administrators keep contracts, licences and module
 * entitlements (ADR-0027). Neither reads customer content or users: the
 * database grants them no access to it (migrations 0013, 0015).
 */
@Controller('api/v1/global')
export class TenantsController {
  constructor(private readonly db: StaffDbService) {}

  // ------------------------------------------------------------ customers
  /**
   * Onboards a customer: the tenant (status onboarding), its root
   * organisation and an invitation for its owner, in one transaction. The
   * response carries the owner's one-time invitation token, once.
   */
  @Post('tenants')
  @Staff('platform_super_admin')
  async onboard(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(Onboard, body);
    const { token, sha256 } = newInvitationToken();
    const expiresAt = new Date(Date.now() + 14 * 86_400_000).toISOString();
    const out = await this.db.tx(s, async (c) => {
      const r = (await c.query('SELECT * FROM global.onboard_tenant($1, $2, $3, $4, $5, $6, $7, $8)', [b.national_environment_id, b.tenant_type, b.edition,
        b.legal_name, b.registration_country ?? null, b.owner_email, sha256, expiresAt])).rows[0];
      const tenant = (await c.query(`SELECT ${TENANT} FROM organisation.tenants WHERE id = $1`, [r.tenant_id])).rows[0];
      await auditStaff(c, req, s, { action: 'organisation.tenant.onboarded', objectType: 'tenant', objectId: tenant.id,
        details: { tenant_type: tenant.tenant_type, edition: tenant.edition, national_environment_id: tenant.national_environment_id },
        event: { type: 'organisation.tenant.onboarded', aggregateId: tenant.id, payload: { tenant_id: tenant.id, tenant_type: tenant.tenant_type, edition: tenant.edition,
          legal_name: tenant.legal_name, national_environment_id: tenant.national_environment_id } } });
      return { tenant, organisation_id: r.organisation_id, owner_invitation: { id: r.invitation_id, email: b.owner_email, token, expires_at: expiresAt } };
    });
    res.status(201).setHeader('Location', `/api/v1/global/tenants/${out.tenant.id}`);
    return envelope(req, out);
  }

  @Get('tenants')
  @Staff('platform_super_admin', 'platform_operator', 'commercial_admin')
  async tenants(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['onboarding', 'active', 'suspended', 'terminated'].includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a customer status' }]);
    const rows = await this.db.tx(s, async (c) => (await c.query(
      `SELECT ${TENANT} FROM organisation.tenants WHERE ($1::uuid IS NULL OR id > $1::uuid) AND ($2::text IS NULL OR status = $2) ORDER BY id LIMIT $3`,
      [after, status, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** Goes live, suspends, ends, renames or records vetting. The country never changes. */
  @Patch('tenants/:tenantId')
  @Staff('platform_super_admin')
  async updateTenant(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('tenantId') id: string, @Body() body: unknown) {
    uuidParam('tenantId', id);
    const b = parseBody(TenantUpdate, body) as Record<string, unknown> & { reason: string };
    if (b.vetting_level !== undefined && b.vetted_by === undefined) throw Problems.validation([{ field: '/vetted_by', message: 'say who vetted the customer' }]);
    const row = await this.db.tx(s, async (c) => {
      const before = (await c.query('SELECT status FROM organisation.tenants WHERE id = $1', [id])).rows[0];
      if (!before) throw Problems.notFound();
      const changes = { ...b, vetted_at: b.vetting_level !== undefined ? new Date().toISOString() : undefined };
      const { row: r, cols } = await patch(c, 'organisation.tenants', id, changes, ['legal_name', 'status', 'vetting_level', 'vetted_by', 'vetted_at'], TENANT);
      const statusChanged = b.status !== undefined && b.status !== before.status;
      await auditStaff(c, req, s, { action: 'organisation.tenant.updated', objectType: 'tenant', objectId: id, reason: b.reason, details: { fields: cols, from: before.status, to: r.status },
        event: statusChanged ? { type: 'organisation.tenant.status_changed', aggregateId: id, payload: { tenant_id: id, from: before.status, to: r.status, reason: b.reason } } : undefined });
      return r;
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ contracts and licences
  @Get('contracts')
  @Staff('commercial_admin')
  async contracts(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    return this.list(req, s, q, `SELECT ${CONTRACT} FROM commercial.contracts`);
  }

  @Post('contracts')
  @Staff('commercial_admin')
  async createContract(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(ContractCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const r = (await c.query(`INSERT INTO commercial.contracts (tenant_id, reference, contract_type, approval_authority, status, term_start, term_end, currency,
          total_contract_value_minor, edition, renewal_notice_days) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::int[], '{90,30}'))
        RETURNING ${CONTRACT}`, [b.tenant_id, b.reference, b.contract_type, b.approval_authority ?? null, b.status,
        b.term_start ?? null, b.term_end ?? null, b.currency ?? null, b.total_contract_value_minor ?? null, b.edition ?? null, b.renewal_notice_days ?? null])).rows[0];
      await auditStaff(c, req, s, { action: 'commercial.contract.created', objectType: 'contract', objectId: r.id,
        details: { tenant_id: r.tenant_id, reference: r.reference, edition: r.edition, approval_authority: r.approval_authority } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/contracts/${row.id}`);
    return envelope(req, row);
  }

  /**
   * Negotiation, signature, activation and the end. Signing needs the
   * contract's §9.1 documents and the named approvals its authority needs on
   * its current terms (migration 0035). Signed terms change only by amendment.
   */
  @Patch('contracts/:contractId')
  @Staff('commercial_admin')
  async updateContract(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('contractId') id: string, @Body() body: unknown) {
    uuidParam('contractId', id);
    const b = parseBody(ContractUpdate, body) as Record<string, unknown> & { reason: string };
    const changes = { ...b, signed_at: b.status === 'signed' && b.signed_at === undefined ? new Date().toISOString() : b.signed_at };
    const row = await this.db.tx(s, async (c) => {
      const { row: r, cols } = await patch(c, 'commercial.contracts', id, changes, ['status', 'signed_at', 'approval_authority', 'edition', 'term_start', 'term_end',
        'total_contract_value_minor', 'renewal_notice_days'], CONTRACT);
      await auditStaff(c, req, s, { action: 'commercial.contract.updated', objectType: 'contract', objectId: id, reason: b.reason, details: { tenant_id: r.tenant_id, fields: cols, status: r.status },
        event: b.status === 'signed' ? { type: 'commercial.contract.signed', aggregateId: id, payload: { contract_id: id, tenant_id: r.tenant_id, approved_by: r.approved_by, signed_at: r.signed_at } } : undefined });
      return r;
    });
    return envelope(req, row);
  }

  @Get('licences')
  @Staff('commercial_admin')
  async licences(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    return this.list(req, s, q, `SELECT ${LICENCE} FROM commercial.licences`);
  }

  @Post('licences')
  @Staff('commercial_admin')
  async issueLicence(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(LicenceCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const contract = (await c.query('SELECT tenant_id FROM commercial.contracts WHERE id = $1', [b.contract_id])).rows[0];
      if (!contract) throw Problems.validation([{ field: '/contract_id', message: 'no such contract' }]);
      const termEnd = b.licence_model === 'subscription' && b.term_months ? `($6::date + make_interval(months => $7::smallint::int))::date` : 'NULL::date';
      const r = (await c.query(`INSERT INTO commercial.licences (tenant_id, contract_id, licence_model, edition, licensed_entity, term_start, term_months, licensed_version_scope, exclusive, transferable, term_end)
        VALUES ($1, $2, $3, $4, $5, $6, $7::smallint, $8, $9, $10, ${termEnd}) RETURNING ${LICENCE}`, [contract.tenant_id, b.contract_id, b.licence_model, b.edition, b.licensed_entity,
        b.term_start, b.term_months ?? null, b.licensed_version_scope ?? null, b.exclusive, b.transferable])).rows[0];
      await auditStaff(c, req, s, { action: 'commercial.licence.issued', objectType: 'licence', objectId: r.id, details: { tenant_id: r.tenant_id, contract_id: r.contract_id },
        event: { type: 'licence.issued', aggregateId: r.id, payload: { licence_id: r.id, tenant_id: r.tenant_id, contract_id: r.contract_id, licence_model: r.licence_model,
          edition: r.edition, term_start: r.term_start, term_end: r.term_end } } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/licences/${row.id}`);
    return envelope(req, row);
  }

  @Patch('licences/:licenceId')
  @Staff('commercial_admin')
  async setLicenceStatus(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('licenceId') id: string, @Body() body: unknown) {
    uuidParam('licenceId', id);
    const b = parseBody(LicenceStatus, body);
    const row = await this.db.tx(s, async (c) => {
      const { row: r } = await patch(c, 'commercial.licences', id, { status: b.status }, ['status'], LICENCE);
      await auditStaff(c, req, s, { action: 'commercial.licence.status_changed', objectType: 'licence', objectId: id, reason: b.reason, details: { tenant_id: r.tenant_id, status: r.status },
        event: { type: 'licence.entitlement.changed', aggregateId: id, payload: { licence_id: id, tenant_id: r.tenant_id, changed_fields: ['status'], status: r.status } } });
      return r;
    });
    return envelope(req, row);
  }

  /** The licence's terms (11 §4.3), or null when none are recorded yet. */
  @Get('licences/:licenceId/terms')
  @Staff('commercial_admin')
  async licenceTerms(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('licenceId') id: string) {
    uuidParam('licenceId', id);
    const row = await this.db.tx(s, async (c) => {
      if ((await c.query('SELECT 1 FROM commercial.licences WHERE id = $1', [id])).rowCount === 0) throw Problems.notFound();
      return (await c.query(`SELECT ${TERMS} FROM commercial.licence_entitlements WHERE licence_id = $1`, [id])).rows[0] ?? null;
    });
    return envelope(req, row);
  }

  /**
   * Records or replaces what a licence covers: jurisdictions, environments,
   * users, connected accounts, API capacity, deployment model, affiliates,
   * support and audit rights (11 §4.3). Deployment registrations are checked
   * against its deployment model and number of environments (migration
   * 0023). Sending the same terms again changes nothing.
   */
  @Put('licences/:licenceId/terms')
  @Staff('commercial_admin')
  async recordLicenceTerms(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('licenceId') id: string, @Body() body: unknown) {
    uuidParam('licenceId', id);
    const b = parseBody(LicenceTerms, body);
    const row = await this.db.tx(s, async (c) => {
      const licence = (await c.query('SELECT tenant_id, status FROM commercial.licences WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!licence) throw Problems.notFound();
      if (licence.status === 'terminated') throw new ApiProblem(409, 'commercial.licence_terminated', 'The licence is terminated', 'Issue a new licence.');
      const before = (await c.query(`SELECT ${TERMS} FROM commercial.licence_entitlements WHERE licence_id = $1`, [id])).rows[0] ?? null;
      const values = [id, licence.tenant_id, b.jurisdictions, b.environments, b.institutional_users, b.connected_accounts, b.api_requests_per_minute,
        JSON.stringify(b.data_limits), b.deployment_model, b.affiliates, b.subcontracting_rights ?? null, b.partner_rights ?? null, b.renewal_terms ?? null,
        b.support_entitlement, b.audit_rights];
      const r = (await c.query(`INSERT INTO commercial.licence_entitlements (licence_id, tenant_id, jurisdictions, environments, institutional_users, connected_accounts,
          api_requests_per_minute, data_limits, deployment_model, affiliates, subcontracting_rights, partner_rights, renewal_terms, support_entitlement, audit_rights)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, $15)
        ON CONFLICT (licence_id) DO UPDATE SET jurisdictions = EXCLUDED.jurisdictions, environments = EXCLUDED.environments,
          institutional_users = EXCLUDED.institutional_users, connected_accounts = EXCLUDED.connected_accounts, api_requests_per_minute = EXCLUDED.api_requests_per_minute,
          data_limits = EXCLUDED.data_limits, deployment_model = EXCLUDED.deployment_model, affiliates = EXCLUDED.affiliates,
          subcontracting_rights = EXCLUDED.subcontracting_rights, partner_rights = EXCLUDED.partner_rights, renewal_terms = EXCLUDED.renewal_terms,
          support_entitlement = EXCLUDED.support_entitlement, audit_rights = EXCLUDED.audit_rights
        RETURNING ${TERMS}`, values)).rows[0];
      const changed = before === null ? Object.keys(r).filter((k) => k !== 'licence_id' && k !== 'tenant_id')
        : Object.keys(r).filter((k) => JSON.stringify(r[k]) !== JSON.stringify(before[k]));
      if (changed.length > 0) {
        await auditStaff(c, req, s, { action: 'commercial.licence.terms_recorded', objectType: 'licence', objectId: id, reason: b.reason,
          details: { tenant_id: r.tenant_id, fields: changed },
          event: { type: 'licence.entitlement.changed', aggregateId: id, payload: { licence_id: id, tenant_id: r.tenant_id, changed_fields: changed.map((k) => `terms.${k}`),
            status: licence.status } } });
      }
      return r;
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ module entitlements (F-004, F-005)
  @Get('entitlements')
  @Staff('commercial_admin')
  async entitlements(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const tenant = q.tenant_id === undefined ? null : uuidParam('/tenant_id', String(q.tenant_id));
    const { limit, after } = parsePage(q);
    const rows = await this.db.tx(s, async (c) => (await c.query(
      `SELECT ${ENTITLEMENT} FROM commercial.module_entitlements WHERE ($1::uuid IS NULL OR id > $1::uuid) AND ($2::uuid IS NULL OR tenant_id = $2) ORDER BY id LIMIT $3`,
      [after, tenant, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** Activates a module for a customer, tenant-wide or for one workspace. Needs an active licence and the country's availability. */
  @Post('entitlements')
  @Staff('commercial_admin')
  async activate(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(EntitlementCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const licence = (await c.query('SELECT tenant_id FROM commercial.licences WHERE id = $1', [b.licence_id])).rows[0];
      if (!licence) throw Problems.validation([{ field: '/licence_id', message: 'no such licence' }]);
      const r = (await c.query(`INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code, workspace_id, limits, charge_minor, charge_currency, charge_period)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${ENTITLEMENT}`, [licence.tenant_id, b.licence_id, b.module_code, b.workspace_id ?? null, b.limits,
        b.charge?.amount_minor ?? null, b.charge?.currency ?? null, b.charge?.period ?? null])).rows[0];
      await this.entitlementEvent(c, req, s, r, b.reason);
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/entitlements/${row.id}`);
    return envelope(req, row);
  }

  /** Deactivation takes effect at once: security.module_enabled() reads the row on every request. */
  @Post('entitlements/:entitlementId/switch')
  @Staff('commercial_admin')
  @HttpCode(200)
  async switchEntitlement(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('entitlementId') id: string, @Body() body: unknown) {
    uuidParam('entitlementId', id);
    const b = parseBody(EntitlementSwitch, body);
    const row = await this.db.tx(s, async (c) => {
      const { row: r } = await patch(c, 'commercial.module_entitlements', id, { enabled: b.enabled }, ['enabled'], ENTITLEMENT);
      await this.entitlementEvent(c, req, s, r, b.reason);
      return r;
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ helpers
  private async entitlementEvent(c: PoolClient, req: Request, s: StaffPrincipal, r: Record<string, any>, why: string) {
    const type = r.enabled ? 'module.activated' : 'module.deactivated';
    await auditStaff(c, req, s, { action: `commercial.${type}`, objectType: 'module_entitlement', objectId: r.id, reason: why,
      details: { tenant_id: r.tenant_id, module_code: r.module_code, workspace_id: r.workspace_id },
      event: { type, aggregateId: r.id, payload: r.enabled
        ? { tenant_id: r.tenant_id, module_code: r.module_code, licence_id: r.licence_id, workspace_id: r.workspace_id, activated_at: r.activated_at }
        : { tenant_id: r.tenant_id, module_code: r.module_code, licence_id: r.licence_id, workspace_id: r.workspace_id, deactivated_at: r.deactivated_at, reason: why } } });
  }

  private async list(req: Request, s: StaffPrincipal, q: Record<string, unknown>, select: string) {
    const tenant = q.tenant_id === undefined ? null : uuidParam('/tenant_id', String(q.tenant_id));
    const { limit, after } = parsePage(q);
    const rows = await this.db.tx(s, async (c) => (await c.query(
      `${select} WHERE ($1::uuid IS NULL OR id > $1::uuid) AND ($2::uuid IS NULL OR tenant_id = $2) ORDER BY id LIMIT $3`, [after, tenant, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }
}
