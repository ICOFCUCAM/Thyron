import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentIdentity, CurrentPrincipal, Roles, SignedIn } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, setContext, type DbContext } from '../db/db.service';
import { warnAtThreshold } from '../commercial/capacity';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer, invitationTokenHash, newInvitationToken } from './customer-actions';

const ORG_TYPES = ['government', 'ministry', 'agency_body', 'regulator', 'public_institution', 'enterprise', 'subsidiary', 'agency', 'client',
  'ngo', 'international_organisation', 'political_organisation', 'other'] as const;
const CUSTOMER_ROLES = ['tenant_owner', 'tenant_operator', 'client_admin', 'editorial_manager', 'content_creator', 'publishing_operator', 'analyst',
  'compliance_officer', 'auditor', 'case_investigator', 'evidence_custodian', 'incident_coordinator', 'authorisation_officer', 'contract_manager', 'licence_admin'] as const;
const reason = z.string().trim().min(5).max(500);
const name = z.string().trim().min(1).max(160);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const email = z.string().trim().max(320).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, 'must be an e-mail address').transform((v) => v.toLowerCase());

const OrganisationCreate = z.strictObject({ parent_organisation_id: z.guid().optional(), organisation_type: z.enum(ORG_TYPES), legal_name: name,
  funding_disclosure: z.string().trim().max(1000).optional() });
const UnitLevelCreate = z.strictObject({ organisation_id: z.guid(), level_order: z.number().int().min(1).max(20), label: z.string().trim().min(1).max(80) });
const UnitCreate = z.strictObject({ organisation_id: z.guid(), parent_id: z.guid().optional(), level_id: z.guid(), name });
const WorkspaceCreate = z.strictObject({ organisation_id: z.guid(), unit_id: z.guid().optional(), name, purpose: z.string().trim().max(1000).optional() });
const WorkspaceUpdate = z.strictObject({ name: name.optional(), purpose: z.string().trim().max(1000).nullable().optional(),
  status: z.enum(['active', 'suspended', 'archived']).optional(), reason });
const ClientCreate = z.strictObject({
  legal_name: name, organisation_type: z.enum(ORG_TYPES), workspace_name: name.optional(),
  engagement: z.strictObject({ services: z.array(z.string().regex(/^[a-z][a-z0-9_]{1,40}$/)).max(20).default([]), scope: z.string().trim().min(2).max(2000),
    content_responsibility: z.enum(['client', 'agency', 'shared']).default('client'), starts_on: date, ends_on: date.optional() }),
});
const Invite = z.strictObject({ email, role_code: z.enum(CUSTOMER_ROLES), workspace_id: z.guid().optional(), expires_at: z.iso.datetime({ offset: true }).optional() });
const Reason = z.strictObject({ reason });
const MembershipStatus = z.strictObject({ status: z.enum(['suspended', 'active']), reason });
const Accept = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'is not an invitation token') });

const WORKSPACE_ROLES = new Set(['client_admin', 'editorial_manager', 'content_creator', 'publishing_operator', 'analyst', 'case_investigator',
  'evidence_custodian', 'incident_coordinator']);

const ORG = 'id, tenant_id, parent_organisation_id, organisation_type, legal_name, is_agency_client, verified_identity, funding_disclosure, status, created_at';
const WS = 'id, tenant_id, organisation_id, unit_id, name, purpose, status, created_at';
const ENG = `id, tenant_id, client_organisation_id, services, scope, content_responsibility, to_char(starts_on, 'YYYY-MM-DD') AS starts_on,
  to_char(ends_on, 'YYYY-MM-DD') AS ends_on, status, created_at`;
const INV = 'id, tenant_id, workspace_id, email, role_code, status, invited_by, expires_at, created_at, accepted_at, revoked_at';
const MEM = 'id, tenant_id, user_id, workspace_id, role_code, status, granted_by, granted_at, expires_at, revoked_by, revoked_at';
const CONTRACT = `id, tenant_id, reference, contract_type, edition, status, approval_authority, approved_by, signed_at, to_char(term_start, 'YYYY-MM-DD') AS term_start,
  to_char(term_end, 'YYYY-MM-DD') AS term_end, currency, total_contract_value_minor, renewal_notice_days, created_at`;
const LICENCE = `id, tenant_id, contract_id, licence_model, edition, licensed_entity, licensed_version_scope, term_months, to_char(term_start, 'YYYY-MM-DD') AS term_start,
  to_char(term_end, 'YYYY-MM-DD') AS term_end, exclusive, transferable, status, created_at`;
const ENTITLEMENT = 'id, tenant_id, licence_id, module_code, workspace_id, enabled, limits, activated_at, deactivated_at, charge_minor, charge_currency, charge_period';

function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}
const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
const tenantWide = (p: Principal): DbContext => ({ ...ctxOf(p), scope: 'tenant' });

/**
 * The organisation management plane for customers (specification 02 §1.3;
 * F-002 to F-005, F-013, S-007): the customer's organisations and their
 * configurable hierarchies, workspaces, an agency's clients and
 * engagements, invitations and memberships, and read access to the
 * customer's own contracts, licences and module entitlements.
 *
 * The database decides authority as well (migration 0015): structure is
 * the tenant owner's; a grant needs a role that may grant it; nobody
 * changes their own memberships; the last owner stays.
 */
@Controller('api/v1')
export class OrganisationController {
  constructor(private readonly db: DbService) {}

  // ------------------------------------------------------------ the environment's locale
  /**
   * The languages, time zones and currency of the caller's national
   * environment, for every member: the portals show dates in its time zones
   * and offer its languages (launch rehearsal CFG-07; client portal gap G-1).
   * Nothing else of the environment. Nothing here names a value: each comes
   * from the environment.
   */
  @Get('organisation/locale')
  async locale(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    const row = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT e.default_language, e.additional_languages, e.time_zones, e.default_currency::text AS currency
         FROM organisation.tenants t JOIN national.environments e ON e.id = t.national_environment_id
        WHERE t.id = $1`, [p.tenantId])).rows[0]);
    if (!row) throw Problems.notFound();
    return envelope(req, { default_language: row.default_language, additional_languages: row.additional_languages ?? [], time_zones: row.time_zones ?? [], currency: row.currency ?? null });
  }

  // ------------------------------------------------------------ organisations and hierarchy
  @Get('organisations')
  @Roles('tenant_owner', 'tenant_operator')
  async organisations(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(tenantWide(p), async (c) => (await c.query(
      `SELECT ${ORG} FROM organisation.organisations WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('organisations')
  @Roles('tenant_owner')
  async createOrganisation(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(OrganisationCreate, body);
    const row = await this.db.withContext(tenantWide(p), async (c) => {
      const r = (await c.query(`INSERT INTO organisation.organisations (tenant_id, parent_organisation_id, organisation_type, legal_name, funding_disclosure, status)
        VALUES ($1, $2, $3, $4, $5, 'active') RETURNING ${ORG}`, [p.tenantId, b.parent_organisation_id ?? null, b.organisation_type, b.legal_name, b.funding_disclosure ?? null])).rows[0];
      await auditCustomer(c, req, p, { action: 'organisation.organisation.created', objectType: 'organisation', objectId: r.id, details: { organisation_type: r.organisation_type } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/organisations/${row.id}`);
    return envelope(req, row);
  }

  /** An organisation's configurable hierarchy: its level names, top first, and its units. */
  @Get('organisations/:organisationId/hierarchy')
  @Roles('tenant_owner', 'tenant_operator')
  async hierarchy(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('organisationId') id: string) {
    uuidParam('organisationId', id);
    const out = await this.db.withContext(tenantWide(p), async (c) => {
      if ((await c.query('SELECT 1 FROM organisation.organisations WHERE id = $1', [id])).rowCount === 0) throw Problems.notFound();
      const levels = (await c.query('SELECT id, organisation_id, level_order, label FROM organisation.unit_levels WHERE organisation_id = $1 ORDER BY level_order', [id])).rows;
      const units = (await c.query(`SELECT u.id, u.organisation_id, u.parent_id, u.level_id, u.name, u.created_at FROM organisation.units u
        JOIN organisation.unit_levels l ON l.id = u.level_id WHERE u.organisation_id = $1 ORDER BY l.level_order, u.name`, [id])).rows;
      return { organisation_id: id, levels, units };
    });
    return envelope(req, out);
  }

  @Post('organisations/unit-levels')
  @Roles('tenant_owner')
  async createUnitLevel(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(UnitLevelCreate, body);
    const row = await this.db.withContext(tenantWide(p), async (c) => {
      const r = (await c.query(`INSERT INTO organisation.unit_levels (tenant_id, organisation_id, level_order, label) VALUES ($1, $2, $3, $4)
        RETURNING id, organisation_id, level_order, label`, [p.tenantId, b.organisation_id, b.level_order, b.label])).rows[0];
      await auditCustomer(c, req, p, { action: 'organisation.unit_level.created', objectType: 'unit_level', objectId: r.id, details: { organisation_id: b.organisation_id, level_order: b.level_order } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/organisations/${row.organisation_id}/hierarchy`);
    return envelope(req, row);
  }

  @Post('organisations/units')
  @Roles('tenant_owner')
  async createUnit(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(UnitCreate, body);
    const row = await this.db.withContext(tenantWide(p), async (c) => {
      const r = (await c.query(`INSERT INTO organisation.units (tenant_id, organisation_id, parent_id, level_id, name) VALUES ($1, $2, $3, $4, $5)
        RETURNING id, organisation_id, parent_id, level_id, name, created_at`, [p.tenantId, b.organisation_id, b.parent_id ?? null, b.level_id, b.name])).rows[0];
      await auditCustomer(c, req, p, { action: 'organisation.unit.created', objectType: 'unit', objectId: r.id, details: { organisation_id: b.organisation_id } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/organisations/${row.organisation_id}/hierarchy`);
    return envelope(req, row);
  }

  // ------------------------------------------------------------ workspaces
  /** Tenant-level roles see every workspace; others see the workspaces they hold an active role in. */
  @Get('workspaces')
  async workspaces(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${WS}, organisation.is_sandbox_workspace(w.id) AS sandbox FROM organisation.workspaces w
        WHERE ($1::uuid IS NULL OR w.id > $1::uuid)
          AND ($2::boolean OR EXISTS (SELECT 1 FROM identity.memberships m WHERE m.workspace_id = w.id AND m.user_id = $3 AND m.status = 'active'))
        ORDER BY w.id LIMIT $4`, [after, p.scope === 'tenant', p.userId, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('workspaces')
  @Roles('tenant_owner')
  async createWorkspace(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(WorkspaceCreate, body);
    const row = await this.db.withContext(tenantWide(p), (c) => this.insertWorkspace(c, req, p, b.organisation_id, b.unit_id ?? null, b.name, b.purpose ?? null));
    res.status(201).setHeader('Location', `/api/v1/workspaces/${row.id}`);
    return envelope(req, row);
  }

  @Patch('workspaces/:workspaceId')
  @Roles('tenant_owner')
  async updateWorkspace(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('workspaceId') id: string, @Body() body: unknown) {
    uuidParam('workspaceId', id);
    const b = parseBody(WorkspaceUpdate, body) as Record<string, unknown> & { reason: string };
    const cols = ['name', 'purpose', 'status'].filter((k) => b[k] !== undefined);
    if (cols.length === 0) throw Problems.validation([{ field: '/', message: 'name at least one field to change' }]);
    const row = await this.db.withContext(tenantWide(p), async (c) => {
      const r = (await c.query(`UPDATE organisation.workspaces SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING ${WS}`,
        [id, ...cols.map((k) => b[k])])).rows[0];
      if (!r) throw Problems.notFound();
      await auditCustomer(c, req, p, { action: 'organisation.workspace.updated', objectType: 'workspace', objectId: id, workspaceId: id, details: { reason: b.reason, fields: cols } });
      return r;
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ agency clients (F-003)
  @Post('clients')
  @Roles('tenant_owner')
  async registerClient(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(ClientCreate, body);
    const out = await this.db.withContext(tenantWide(p), async (c) => {
      const org = (await c.query(`INSERT INTO organisation.organisations (tenant_id, organisation_type, legal_name, is_agency_client, status)
        VALUES ($1, $2, $3, true, 'active') RETURNING ${ORG}`, [p.tenantId, b.organisation_type, b.legal_name])).rows[0];
      const e = b.engagement;
      const engagement = (await c.query(`INSERT INTO agency.client_engagements (tenant_id, client_organisation_id, services, scope, content_responsibility, starts_on, ends_on, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'active') RETURNING ${ENG}`,
        [p.tenantId, org.id, e.services, e.scope, e.content_responsibility, e.starts_on, e.ends_on ?? null])).rows[0];
      await auditCustomer(c, req, p, { action: 'agency.client.registered', objectType: 'organisation', objectId: org.id, details: { engagement_id: engagement.id },
        event: { type: 'client.created', aggregateId: org.id, payload: { organisation_id: org.id, engagement_id: engagement.id, legal_name: org.legal_name, organisation_type: org.organisation_type } } });
      const workspace = b.workspace_name ? await this.insertWorkspace(c, req, p, org.id, null, b.workspace_name, null) : null;
      return { organisation: org, engagement, workspace };
    });
    res.status(201).setHeader('Location', `/api/v1/organisations/${out.organisation.id}/hierarchy`);
    return envelope(req, out);
  }

  @Get('agency/engagements')
  @Roles('tenant_owner', 'tenant_operator')
  async engagements(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(tenantWide(p), async (c) => (await c.query(
      `SELECT ${ENG} FROM agency.client_engagements WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  // ------------------------------------------------------------ invitations and memberships (S-007)
  /**
   * Invites a person to a role. The response carries the one-time token,
   * once; only its hash is stored. A client administrator invites to its
   * own workspace (send it as X-Workspace-Id).
   */
  @Post('memberships')
  @Roles('tenant_owner', 'client_admin')
  async invite(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(Invite, body);
    const workspaceId = b.workspace_id ?? (WORKSPACE_ROLES.has(b.role_code) ? p.workspaceId : null);
    if (WORKSPACE_ROLES.has(b.role_code) && !workspaceId) throw Problems.validation([{ field: '/workspace_id', message: 'a workspace role needs a workspace' }]);
    if (!WORKSPACE_ROLES.has(b.role_code) && workspaceId) throw Problems.validation([{ field: '/workspace_id', message: 'a tenant role must not name a workspace' }]);
    if (p.scope === 'workspace' && workspaceId !== p.workspaceId) throw Problems.workspaceNotPermitted();
    const { token, sha256 } = newInvitationToken();
    const expires = b.expires_at ?? new Date(Date.now() + 7 * 86_400_000).toISOString();
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const r = (await c.query(`INSERT INTO identity.invitations (tenant_id, workspace_id, email, role_code, token_sha256, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${INV}`, [p.tenantId, workspaceId, b.email, b.role_code, sha256, expires])).rows[0];
      await auditCustomer(c, req, p, { action: 'identity.invitation.created', objectType: 'invitation', objectId: r.id, workspaceId,
        details: { role_code: r.role_code, workspace_id: workspaceId } });
      // The licence's user limit was checked as the invitation was written (migration 0036); say when it is nearly reached.
      await warnAtThreshold(c, res, p.tenantId, 'institutional_users');
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/invitations/${row.id}`);
    return envelope(req, { ...row, token });
  }

  @Get('invitations')
  @Roles('tenant_owner', 'client_admin')
  async invitations(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['pending', 'accepted', 'expired', 'revoked'].includes(status)) throw Problems.validation([{ field: '/status', message: 'is not an invitation status' }]);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${INV} FROM identity.invitations WHERE ($1::uuid IS NULL OR id > $1::uuid) AND ($2::text IS NULL OR status = $2) ORDER BY id LIMIT $3`,
      [after, status, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('invitations/:invitationId/revoke')
  @Roles('tenant_owner', 'client_admin')
  @HttpCode(200)
  async revokeInvitation(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('invitationId') id: string, @Body() body: unknown) {
    uuidParam('invitationId', id);
    const b = parseBody(Reason, body);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const r = (await c.query(`UPDATE identity.invitations SET status = 'revoked' WHERE id = $1 RETURNING ${INV}`, [id])).rows[0];
      if (!r) throw Problems.notFound();
      await auditCustomer(c, req, p, { action: 'identity.invitation.revoked', objectType: 'invitation', objectId: id, workspaceId: r.workspace_id, details: { reason: b.reason } });
      return r;
    });
    return envelope(req, row);
  }

  /**
   * Accepting an invitation: any signed-in person, before they have any
   * membership. Needs the token and the address the identity provider
   * verified; creates the user if new, and the membership.
   */
  @Post('invitations/accept')
  @SignedIn()
  @HttpCode(200)
  async accept(@Req() req: Request, @CurrentIdentity() who: NonNullable<Request['identity']>, @Body() body: unknown) {
    const b = parseBody(Accept, body);
    if (!who.verifiedEmail) throw new ApiProblem(403, 'identity.email_not_verified', 'Your identity provider has not verified your e-mail address');
    const out = await this.db.transaction(async (c) => {
      const r = (await c.query('SELECT * FROM identity.accept_invitation($1, $2, $3, $4)', [invitationTokenHash(b.token), who.subject, who.verifiedEmail, who.name])).rows[0];
      if (!r) return null;   // expired: the database recorded it
      await setContext(c, { tenantId: r.tenant_id, workspaceId: r.workspace_id, actorId: r.user_id, scope: r.workspace_id ? 'workspace' : 'tenant' });
      const m = (await c.query(`SELECT ${MEM} FROM identity.memberships WHERE id = $1`, [r.membership_id])).rows[0];
      const p = { tenantId: r.tenant_id, userId: r.user_id } as Principal;
      await auditCustomer(c, req, p, { action: 'identity.invitation.accepted', objectType: 'membership', objectId: m.id, workspaceId: m.workspace_id,
        details: { invitation_id: r.invitation_id, role_code: m.role_code },
        event: { type: 'membership.created', aggregateId: m.id, payload: { membership_id: m.id, user_id: m.user_id, role_code: m.role_code, workspace_id: m.workspace_id, granted_by: m.granted_by } } });
      return m;
    });
    if (!out) throw new ApiProblem(409, 'identity.invitation_expired', 'This invitation has expired', 'Ask for a new invitation.');
    return envelope(req, out);
  }

  @Patch('memberships/:membershipId')
  @Roles('tenant_owner', 'client_admin')
  async setMembershipStatus(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('membershipId') id: string, @Body() body: unknown) {
    uuidParam('membershipId', id);
    const b = parseBody(MembershipStatus, body);
    return envelope(req, await this.changeMembership(req, p, id, b.status, b.reason));
  }

  @Post('memberships/:membershipId/revoke')
  @Roles('tenant_owner', 'client_admin')
  @HttpCode(200)
  async revokeMembership(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('membershipId') id: string, @Body() body: unknown) {
    uuidParam('membershipId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.changeMembership(req, p, id, 'revoked', b.reason));
  }

  // ------------------------------------------------------------ the customer's commercial records (read only)
  @Get('commercial/contracts')
  @Roles('tenant_owner', 'contract_manager', 'licence_admin')
  async contracts(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    return this.page(req, p, q, `SELECT ${CONTRACT} FROM commercial.contracts`);
  }

  @Get('commercial/contracts/:contractId')
  @Roles('tenant_owner', 'contract_manager', 'licence_admin')
  async contract(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('contractId') id: string) {
    uuidParam('contractId', id);
    const r = await this.db.withContext(tenantWide(p), async (c) => (await c.query(`SELECT ${CONTRACT} FROM commercial.contracts WHERE id = $1`, [id])).rows[0]);
    if (!r) throw Problems.notFound();
    return envelope(req, r);
  }

  @Get('commercial/licences')
  @Roles('tenant_owner', 'contract_manager', 'licence_admin')
  async licences(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    return this.page(req, p, q, `SELECT ${LICENCE} FROM commercial.licences`);
  }

  /** Module entitlements, each with whether its module can be used in the request's workspace now (security.module_enabled). */
  @Get('commercial/entitlements')
  @Roles('tenant_owner', 'contract_manager', 'licence_admin', 'client_admin')
  async entitlements(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${ENTITLEMENT}, security.module_enabled(module_code) AS usable_here
         FROM commercial.module_entitlements WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  // ------------------------------------------------------------ helpers
  private async page(req: Request, p: Principal, q: Record<string, unknown>, select: string) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(tenantWide(p), async (c) => (await c.query(
      `${select} WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  private async insertWorkspace(c: PoolClient, req: Request, p: Principal, organisationId: string, unitId: string | null, wsName: string, purpose: string | null) {
    const r = (await c.query(`INSERT INTO organisation.workspaces (tenant_id, organisation_id, unit_id, name, purpose) VALUES ($1, $2, $3, $4, $5) RETURNING ${WS}`,
      [p.tenantId, organisationId, unitId, wsName, purpose])).rows[0];
    await auditCustomer(c, req, p, { action: 'organisation.workspace.created', objectType: 'workspace', objectId: r.id, workspaceId: r.id,
      event: { type: 'workspace.created', aggregateId: r.id, payload: { workspace_id: r.id, organisation_id: r.organisation_id, unit_id: r.unit_id, name: r.name } } });
    return r;
  }

  private async changeMembership(req: Request, p: Principal, id: string, to: string, why: string) {
    return this.db.withContext(ctxOf(p), async (c) => {
      const before = (await c.query('SELECT status FROM identity.memberships WHERE id = $1', [id])).rows[0];
      if (!before) throw Problems.notFound();
      if (before.status === to) throw new ApiProblem(409, 'identity.membership_unchanged', `The membership is already ${to}`);
      const r = (await c.query(`UPDATE identity.memberships SET status = $2 WHERE id = $1 RETURNING ${MEM}`, [id, to])).rows[0];
      await auditCustomer(c, req, p, { action: to === 'revoked' ? 'identity.membership.revoked' : 'identity.membership.status_changed', objectType: 'membership',
        objectId: id, workspaceId: r.workspace_id, details: { reason: why, from: before.status, to },
        event: { type: 'membership.status_changed', aggregateId: id, payload: { membership_id: id, user_id: r.user_id, role_code: r.role_code, workspace_id: r.workspace_id, from: before.status, to } } });
      return r;
    });
  }
}
