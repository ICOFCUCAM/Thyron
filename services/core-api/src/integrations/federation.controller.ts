import { Body, Controller, Delete, Get, Headers, Inject, Optional, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CREDENTIAL_VAULT, type CredentialVault } from '../accounts/vault';
import { Credential, CurrentPrincipal, CurrentStaff, Roles, Staff } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import type { StaffPrincipal } from '../auth/staff';
import { DbService } from '../db/db.service';
import { StaffDbService } from '../db/staff-db.service';
import { auditStaff } from '../global/staff-actions';
import { envelope } from '../http/envelope';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { METRICS, MetricsRegistry } from '../metrics/registry';
import { auditCustomer } from '../organisation/customer-actions';
import { ctxOf, one, publicBase, uuidParam } from './common';
import { IDENTITY_BROKER, type BrokeredProvider, type IdentityBroker } from './identity-broker';
import { bearer, issueSecret, secretHash, secretKind } from './secrets';

const reason = z.string().trim().min(5).max(500);
const settingValue = z.union([z.string().max(2000), z.array(z.string().max(200)).max(20), z.boolean()]);
const ProviderRequest = z.strictObject({
  protocol: z.enum(['oidc', 'saml']), display_name: z.string().trim().min(2).max(100), settings: z.record(z.string().regex(/^[a-z_]{2,40}$/), settingValue),
  client_secret: z.string().min(8).max(500).optional(), email_domains: z.array(z.string().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)).max(20).default([]),
});
const StaffProviderRequest = ProviderRequest.extend({ tenant_id: z.guid() });
const Reason = z.strictObject({ reason });
const Decision = z.strictObject({ approve: z.boolean(), note: reason });
const GroupMapping = z.strictObject({ role_code: z.string().regex(/^[a-z_]{3,40}$/).nullable(), workspace_id: z.guid().nullable() });

const PROVIDER = `p.id, p.alias, p.protocol, p.display_name, p.settings, (p.client_secret_ref IS NOT NULL) AS has_client_secret, p.email_domains, p.status,
  p.requested_by, p.requested_by_operator, p.requested_at, p.decided_at, p.decision_note, p.applied_at, p.last_error, p.last_error_at, p.disabled_reason, p.updated_at`;
const SCIM_TOKEN = 't.id, t.identity_provider_id, t.token_prefix, t.created_by, t.created_at, t.last_used_at, t.revoked_at, t.revoke_reason';

/** Applies an approved or retried provider to the broker and records the outcome; a failure is counted for THY-MON-59. */
async function applyToBroker(broker: IdentityBroker | null, vault: CredentialVault, metrics: MetricsRegistry, row: {
  id: string; tenant_id: string; alias: string; protocol: 'oidc' | 'saml'; display_name: string; settings: BrokeredProvider['settings']; client_secret_ref: string | null;
  email_domains: string[] }): Promise<{ ok: boolean; error: string | null }> {
  if (!broker) return { ok: false, error: 'this deployment has no identity broker configured' };
  try {
    const secret = row.client_secret_ref ? String((await vault.get(row.client_secret_ref))?.secret ?? '') : null;
    await broker.applyProvider({ tenantId: row.tenant_id, alias: row.alias, protocol: row.protocol, displayName: row.display_name, settings: row.settings,
      clientSecret: secret, emailDomains: row.email_domains });
    return { ok: true, error: null };
  } catch (e) {
    metrics.counter('thyron_identity_federation_failures_total', 'Failures applying single sign-on or SCIM changes to the identity broker (THY-MON-59)', { kind: 'sso' }).inc();
    return { ok: false, error: (e as Error).message.slice(0, 300) };
  }
}

/**
 * Single sign-on with the customer's own identity provider (M21; review
 * item 190): the customer's owner asks, THYRON's super administrator
 * approves (two people when THYRON asked), and the provider is brokered
 * through THYRON's Keycloak with its own alias and tenant mapper. SCIM
 * tokens are issued here, once, and stored as their hash.
 */
@Controller('api/v1')
export class FederationController {
  constructor(private readonly db: DbService, private readonly staffDb: StaffDbService, @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
              @Inject(METRICS) private readonly metrics: MetricsRegistry, @Optional() @Inject(IDENTITY_BROKER) private readonly broker: IdentityBroker | null = null) {}

  private async storeSecret(tenantId: string, secret: string | undefined): Promise<string | null> {
    if (!secret) return null;
    return this.vault.put(`tenants/${tenantId}/identity/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, { secret }, { tenantId });
  }

  @Get('organisation/identity-providers')
  @Roles('tenant_owner', 'compliance_officer')
  async providers(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext({ ...ctxOf(p), scope: 'tenant' }, async (c) => {
      const providers = (await c.query(`SELECT ${PROVIDER} FROM identity.identity_providers p ORDER BY p.requested_at DESC LIMIT 20`)).rows;
      const tokens = (await c.query(`SELECT ${SCIM_TOKEN} FROM identity.scim_tokens t ORDER BY t.created_at DESC LIMIT 20`)).rows;
      const groups = (await c.query(`SELECT g.id, g.display_name, g.external_id, g.role_code, g.workspace_id, g.mapped_by, g.mapped_at,
        (SELECT count(*)::int FROM identity.scim_group_members m WHERE m.group_id = g.id) AS members FROM identity.scim_groups g
        WHERE g.display_name NOT LIKE '(deleted) %' ORDER BY g.display_name LIMIT 500`)).rows;
      return { providers, scim_tokens: tokens, scim_groups: groups, scim_base_url: `${publicBase(req)}/api/v1/scim/v2`, broker: this.broker?.kind ?? null };
    }));
  }

  @Post('organisation/identity-providers')
  @Roles('tenant_owner')
  async requestProvider(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(ProviderRequest, body);
    const ref = await this.storeSecret(p.tenantId, b.client_secret);
    return envelope(req, await this.db.withContext({ ...ctxOf(p), scope: 'tenant' }, async (c) => {
      const id = (await c.query('SELECT identity.request_identity_provider($1, $2, $3, $4, $5) AS id', [b.protocol, b.display_name, b.settings, ref, b.email_domains])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'identity.identity_provider.requested', objectType: 'identity_provider', objectId: id,
        details: { protocol: b.protocol, display_name: b.display_name, email_domains: b.email_domains } });
      return one(c, `SELECT ${PROVIDER} FROM identity.identity_providers p WHERE p.id = $1`, id);
    }));
  }

  @Post('organisation/identity-providers/:providerId/disable')
  @Roles('tenant_owner')
  async disableProvider(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('providerId') id: string, @Body() body: unknown) {
    uuidParam('providerId', id);
    const b = parseBody(Reason, body);
    const out = await this.db.withContext({ ...ctxOf(p), scope: 'tenant' }, async (c) => {
      await c.query('SELECT identity.disable_identity_provider($1, $2)', [id, b.reason]);
      await auditCustomer(c, req, p, { action: 'identity.identity_provider.disabled', objectType: 'identity_provider', objectId: id, details: { reason: b.reason } });
      return one<{ alias: string }>(c, `SELECT ${PROVIDER} FROM identity.identity_providers p WHERE p.id = $1`, id);
    });
    if (this.broker) await this.broker.disableProvider(out.alias).catch(() => this.metrics.counter('thyron_identity_federation_failures_total',
      'Failures applying single sign-on or SCIM changes to the identity broker (THY-MON-59)', { kind: 'sso' }).inc());
    return envelope(req, out);
  }

  /** A SCIM bearer token for an active provider, shown once (at most two live, for rotation). */
  @Post('organisation/identity-providers/:providerId/scim-tokens')
  @Roles('tenant_owner')
  async issueScimToken(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('providerId') id: string) {
    uuidParam('providerId', id);
    const s = issueSecret('scim_token');
    return envelope(req, await this.db.withContext({ ...ctxOf(p), scope: 'tenant' }, async (c) => {
      const tid = (await c.query(`INSERT INTO identity.scim_tokens (tenant_id, identity_provider_id, token_sha256, token_prefix) VALUES ($1, $2, $3, $4) RETURNING id`,
        [p.tenantId, id, s.sha256, s.prefix])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'identity.scim_token.issued', objectType: 'scim_token', objectId: tid, details: { identity_provider_id: id } });
      return { ...(await one(c, `SELECT ${SCIM_TOKEN} FROM identity.scim_tokens t WHERE t.id = $1`, tid)), token: s.secret };
    }));
  }

  @Post('organisation/scim-tokens/:tokenId/revoke')
  @Roles('tenant_owner')
  async revokeScimToken(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('tokenId') id: string, @Body() body: unknown) {
    uuidParam('tokenId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.db.withContext({ ...ctxOf(p), scope: 'tenant' }, async (c) => {
      await one(c, 'UPDATE identity.scim_tokens SET revoked_at = now(), revoke_reason = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING id', id, b.reason);
      await auditCustomer(c, req, p, { action: 'identity.scim_token.revoked', objectType: 'scim_token', objectId: id, details: { reason: b.reason } });
      return one(c, `SELECT ${SCIM_TOKEN} FROM identity.scim_tokens t WHERE t.id = $1`, id);
    }));
  }

  /** Which role (and workspace) a provisioned group grants: the owner's decision, never the provider's. */
  @Put('organisation/scim-groups/:groupId/mapping')
  @Roles('tenant_owner')
  async mapGroup(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('groupId') id: string, @Body() body: unknown) {
    uuidParam('groupId', id);
    const b = parseBody(GroupMapping, body);
    if ((b.role_code === null) !== (b.workspace_id === null)) throw Problems.validation([{ field: '/workspace_id', message: 'a role is granted in a workspace' }]);
    return envelope(req, await this.db.withContext({ ...ctxOf(p), scope: 'tenant' }, async (c) => {
      await one(c, 'UPDATE identity.scim_groups SET role_code = $2, workspace_id = $3 WHERE id = $1 RETURNING id', id, b.role_code, b.workspace_id);
      await auditCustomer(c, req, p, { action: 'identity.scim_group.mapped', objectType: 'scim_group', objectId: id, details: b });
      return one(c, 'SELECT id, display_name, external_id, role_code, workspace_id, mapped_by, mapped_at FROM identity.scim_groups WHERE id = $1', id);
    }));
  }

  // ---------------------------------------------------------------- THYRON staff
  @Get('global/identity-providers')
  @Staff('platform_super_admin', 'platform_operator')
  async staffList(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query('status') status?: string) {
    return envelope(req, await this.staffDb.tx(s, async (c) => (await c.query('SELECT * FROM global.list_identity_provider_requests($1)', [status ?? null])).rows));
  }

  @Post('global/identity-providers')
  @Staff('platform_super_admin')
  async staffRequest(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(StaffProviderRequest, body);
    const ref = await this.storeSecret(b.tenant_id, b.client_secret);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const id = (await c.query('SELECT global.request_identity_provider($1, $2, $3, $4, $5, $6) AS id',
        [b.tenant_id, b.protocol, b.display_name, b.settings, ref, b.email_domains])).rows[0].id;
      await auditStaff(c, req, s, { action: 'identity.identity_provider.requested', objectType: 'identity_provider', objectId: id,
        details: { tenant_id: b.tenant_id, protocol: b.protocol } });
      return { id, status: 'requested' };
    }));
  }

  /** The decision (a second person when THYRON asked); an approval is applied to the broker straight away and its outcome recorded. */
  @Post('global/identity-providers/:providerId/decision')
  @Staff('platform_super_admin')
  async staffDecide(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('providerId') id: string, @Body() body: unknown) {
    uuidParam('providerId', id);
    const b = parseBody(Decision, body);
    const row = await this.staffDb.tx(s, async (c) => {
      const r = await one<Parameters<typeof applyToBroker>[3] & { status: string }>(c, 'SELECT * FROM global.decide_identity_provider($1, $2, $3)', id, b.approve, b.note);
      await auditStaff(c, req, s, { action: b.approve ? 'identity.identity_provider.approved' : 'identity.identity_provider.refused', objectType: 'identity_provider',
        objectId: id, reason: b.note, details: { tenant_id: r.tenant_id } });
      return r;
    });
    if (row.status !== 'approved') return envelope(req, { id, status: row.status });
    return envelope(req, await this.apply(req, s, row));
  }

  @Post('global/identity-providers/:providerId/apply')
  @Staff('platform_super_admin')
  async staffApply(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('providerId') id: string) {
    uuidParam('providerId', id);
    const row = await this.staffDb.tx(s, (c) => one<Parameters<typeof applyToBroker>[3] & { status: string }>(c, `SELECT id, tenant_id, alias, protocol, display_name,
      settings, client_secret_ref, email_domains, status FROM identity.identity_providers WHERE id = $1 AND status IN ('approved', 'failed')`, id));
    return envelope(req, await this.apply(req, s, row));
  }

  private async apply(req: Request, s: StaffPrincipal, row: Parameters<typeof applyToBroker>[3]) {
    const r = await applyToBroker(this.broker, this.vault, this.metrics, row);
    return this.staffDb.tx(s, async (c) => {
      const status = (await c.query('SELECT global.record_identity_provider_applied($1, $2, $3) AS s', [row.id, r.ok, r.error])).rows[0].s as string;
      await auditStaff(c, req, s, { action: 'identity.identity_provider.applied', objectType: 'identity_provider', objectId: row.id,
        details: { tenant_id: row.tenant_id, outcome: status } });
      return { id: row.id, status, error: r.error };
    });
  }
}

// ====================================================================== SCIM 2.0
const SCIM_ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';

class ScimError extends Error {
  constructor(readonly status: number, readonly detail: string, readonly scimType?: string) { super(detail); }
}

const ScimUser = z.object({
  userName: z.string().trim().min(1).max(320), externalId: z.string().max(200).optional(), active: z.boolean().optional(),
  displayName: z.string().max(200).optional(), name: z.object({ formatted: z.string().max(200).optional(), givenName: z.string().max(100).optional(),
    familyName: z.string().max(100).optional() }).partial().optional(),
  emails: z.array(z.object({ value: z.email().max(320), primary: z.boolean().optional() }).passthrough()).max(10).optional(),
}).passthrough();
const ScimGroup = z.object({ displayName: z.string().trim().min(1).max(200), externalId: z.string().max(200).optional(),
  members: z.array(z.object({ value: z.guid() }).passthrough()).max(5000).optional() }).passthrough();
const ScimPatch = z.object({ schemas: z.array(z.string()).optional(), Operations: z.array(z.object({ op: z.string().transform((s) => s.toLowerCase()),
  path: z.string().max(200).optional(), value: z.unknown().optional() }).passthrough()).min(1).max(100) });

function scimParse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new ScimError(400, r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ').slice(0, 500), 'invalidValue');
  return r.data;
}

function fromDb(e: unknown): ScimError {
  if (e instanceof ScimError) return e;
  const pg = e as { code?: string; message?: string; hint?: string };
  if (pg.hint === 'scim.unauthorized' || pg.code === '28000') return new ScimError(401, 'The bearer token is not valid.');
  if (pg.hint === 'scim.not_found' || pg.code === 'P0002') return new ScimError(404, 'No such resource.');
  if (pg.hint === 'scim.uniqueness' || pg.code === '23505') return new ScimError(409, pg.message ?? 'Not unique.', 'uniqueness');
  if (pg.code === '23514' || pg.code === '22023' || pg.code === '23502') return new ScimError(400, pg.message ?? 'Invalid value.', 'invalidValue');
  if (pg.code === '42501') return new ScimError(403, pg.message ?? 'Not permitted.');
  return new ScimError(500, 'The request could not be completed.');
}

function primaryEmail(u: z.infer<typeof ScimUser>): string | null {
  const e = u.emails?.find((x) => x.primary) ?? u.emails?.[0];
  return e?.value ?? (/^[^@\s]+@[^@\s]+$/.test(u.userName) ? u.userName : null);
}

/**
 * SCIM 2.0 (RFC 7643/7644) for the customer's provider (M21; review item
 * 191): Users and Groups. Authenticated by the tenant's SCIM bearer token
 * (stored as its hash); people are created in the broker linked to the
 * customer's provider, and only the owner's group mappings grant roles
 * (migration 0055). Deactivation ends the person's provisioned memberships
 * at once and disables their sign-in at the broker.
 */
@Controller('api/v1/scim/v2')
export class ScimController {
  constructor(private readonly db: DbService, @Inject(METRICS) private readonly metrics: MetricsRegistry,
              @Optional() @Inject(IDENTITY_BROKER) private readonly broker: IdentityBroker | null = null) {}

  private async run(req: Request, res: Response, auth: string | undefined, status: number, fn: (c: PoolClient, token: string, base: string) => Promise<unknown>) {
    try {
      const raw = bearer(auth);
      if (!raw || secretKind(raw) !== 'scim_token') throw new ScimError(401, 'A SCIM bearer token is required.');
      const out = await this.db.transaction((c) => fn(c, secretHash(raw), `${publicBase(req)}/api/v1/scim/v2`));
      res.status(status).type('application/scim+json');
      if (out === undefined) res.end(); else res.send(JSON.stringify(out));
    } catch (e) {
      const err = fromDb(e);
      if (err.status >= 500 || err.status === 401) {
        this.metrics.counter('thyron_identity_federation_failures_total', 'Failures applying single sign-on or SCIM changes to the identity broker (THY-MON-59)',
          { kind: err.status === 401 ? 'scim_unauthorised' : 'scim' }).inc();
      }
      res.status(err.status).type('application/scim+json').send(JSON.stringify({ schemas: [SCIM_ERROR], status: String(err.status), detail: err.detail,
        ...(err.scimType ? { scimType: err.scimType } : {}) }));
    }
  }

  private userOut(base: string, r: Record<string, unknown>) {
    return { schemas: [USER_SCHEMA], id: r.id, externalId: r.external_id ?? undefined, userName: r.user_name, displayName: r.display_name ?? undefined,
      emails: [{ value: r.email, primary: true }], active: r.active, groups: ((r.groups as string[] | undefined) ?? []).map((g) => ({ value: g })),
      meta: { resourceType: 'User', created: r.created_at, lastModified: r.updated_at, version: `W/"${r.version}"`, location: `${base}/Users/${r.id}` } };
  }

  private groupOut(base: string, r: Record<string, unknown>) {
    return { schemas: [GROUP_SCHEMA], id: r.id, externalId: r.external_id ?? undefined, displayName: r.display_name,
      members: ((r.members as string[]) ?? []).map((m) => ({ value: m, $ref: `${base}/Users/${m}` })),
      meta: { resourceType: 'Group', created: r.created_at, lastModified: r.updated_at, version: `W/"${r.version}"`, location: `${base}/Groups/${r.id}` } };
  }

  /** `cur`: the user as stored, when replacing one; the broker finds them by their stored userName (a rename is THYRON's record only). */
  private async putUser(c: PoolClient, token: string, id: string | null, u: z.infer<typeof ScimUser>, cur?: Record<string, unknown>) {
    const email = primaryEmail(u);
    if (!email) throw new ScimError(400, 'An e-mail address is required.', 'invalidValue');
    const t = (await c.query('SELECT * FROM identity.resolve_scim_token($1)', [token])).rows[0];
    if (!t) throw new ScimError(401, 'The bearer token is not valid.');
    const displayName = u.displayName ?? u.name?.formatted ?? ([u.name?.givenName, u.name?.familyName].filter(Boolean).join(' ') || null);
    // The broker creates (or finds) the person, linked to the customer's provider, before THYRON records them.
    let subject: string;
    try {
      if (!this.broker) throw new Error('this deployment has no identity broker configured');
      subject = await this.broker.provisionUser({ alias: t.alias, userName: cur ? String(cur.userName) : u.userName, email, displayName, externalId: u.externalId ?? null });
    } catch (e) {
      this.metrics.counter('thyron_identity_federation_failures_total', 'Failures applying single sign-on or SCIM changes to the identity broker (THY-MON-59)', { kind: 'scim' }).inc();
      throw new ScimError(503, `The identity broker refused the change: ${(e as Error).message.slice(0, 200)}`);
    }
    const r = (await c.query('SELECT * FROM identity.scim_put_user($1, $2, $3, $4, $5, $6, $7, $8)',
      [token, id, subject, u.userName, u.externalId ?? null, displayName, email, u.active ?? true])).rows[0];
    if (u.active !== undefined) await this.broker.setUserEnabled(subject, u.active);
    return r as Record<string, unknown> & { created: boolean };
  }

  /** Activation alone: the database ends or restores provisioned access, and the broker's sign-in follows. */
  private async setActive(c: PoolClient, token: string, cur: Record<string, unknown>, active: boolean) {
    await c.query('SELECT identity.scim_set_active($1, $2, $3)', [token, cur.id, active]);
    const t = (await c.query('SELECT * FROM identity.resolve_scim_token($1)', [token])).rows[0];
    try {
      if (!this.broker) throw new Error('this deployment has no identity broker configured');
      const email = ((cur.emails as { value: string }[] | undefined) ?? [])[0]?.value ?? String(cur.userName);
      const subject = await this.broker.provisionUser({ alias: t.alias, userName: String(cur.userName), email, displayName: (cur.displayName as string | undefined) ?? null,
        externalId: (cur.externalId as string | undefined) ?? null });
      await this.broker.setUserEnabled(subject, active);
    } catch (e) {
      this.metrics.counter('thyron_identity_federation_failures_total', 'Failures applying single sign-on or SCIM changes to the identity broker (THY-MON-59)', { kind: 'scim' }).inc();
      throw new ScimError(503, `The identity broker refused the change: ${(e as Error).message.slice(0, 200)}`);
    }
  }

  private async getUser(c: PoolClient, token: string, base: string, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ScimError(404, 'No such resource.');
    const all = (await c.query('SELECT * FROM identity.scim_get_user($1, $2)', [token, id])).rows[0];
    if (!all) throw new ScimError(404, 'No such resource.');
    return this.userOut(base, all);
  }

  private async getGroup(c: PoolClient, token: string, base: string, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ScimError(404, 'No such resource.');
    const g = (await c.query('SELECT * FROM identity.scim_get_group($1, $2)', [token, id])).rows[0];
    if (!g) throw new ScimError(404, 'No such resource.');
    return this.groupOut(base, g);
  }

  @Get('ServiceProviderConfig')
  @Credential('scim_token')
  config(@Req() req: Request, @Res() res: Response, @Headers('authorization') auth?: string) {
    return this.run(req, res, auth, 200, async () => ({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      patch: { supported: true }, bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 }, filter: { supported: true, maxResults: 200 },
      changePassword: { supported: false }, sort: { supported: false }, etag: { supported: false },
      authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'The tenant\'s SCIM token, issued once by its owner.' }] }));
  }

  @Get('Users')
  @Credential('scim_token')
  listUsers(@Req() req: Request, @Res() res: Response, @Query() q: Record<string, string>, @Headers('authorization') auth?: string) {
    return this.run(req, res, auth, 200, async (c, token, base) => {
      const filter = q.filter ? /^userName eq "([^"]{1,320})"$/i.exec(q.filter.trim()) : null;
      if (q.filter && !filter) throw new ScimError(400, 'Only the filter userName eq "…" is supported.', 'invalidFilter');
      const start = Math.max(1, Number(q.startIndex) || 1); const count = Math.min(200, Math.max(0, Number(q.count ?? 100) || 0));
      const rows = (await c.query('SELECT * FROM identity.scim_list_users($1, $2, $3, $4)', [token, filter?.[1] ?? null, start, count])).rows;
      const total = rows.length ? Number(rows[0].total) : 0;
      return { schemas: [LIST_SCHEMA], totalResults: total, startIndex: start, itemsPerPage: rows.length, Resources: rows.map((r) => this.userOut(base, r)) };
    });
  }

  @Post('Users')
  @Credential('scim_token')
  createUser(@Req() req: Request, @Res() res: Response, @Body() body: unknown, @Headers('authorization') auth?: string) {
    return this.run(req, res, auth, 201, async (c, token, base) => {
      const r = await this.putUser(c, token, null, scimParse(ScimUser, body));
      return this.getUser(c, token, base, String(r.id));
    });
  }

  @Get('Users/:id')
  @Credential('scim_token')
  user(@Req() req: Request, @Res() res: Response, @Param('id') id: string, @Headers('authorization') auth?: string) {
    return this.run(req, res, auth, 200, (c, token, base) => this.getUser(c, token, base, id));
  }

  @Put('Users/:id')
  @Credential('scim_token')
  replaceUser(@Req() req: Request, @Res() res: Response, @Param('id') id: string, @Body() body: unknown, @Headers('authorization') auth?: string) {
    return this.run(req, res, auth, 200, async (c, token, base) => {
      const cur = await this.getUser(c, token, base, id);
      await this.putUser(c, token, id, scimParse(ScimUser, body), cur);
      return this.getUser(c, token, base, id);
    });
  }

  /** PATCH: the operations providers send (active, displayName, emails, userName, externalId), as a replace of the merged resource. */
  @Patch('Users/:id')
  @Credential('scim_token')
  patchUser(@Req() req: Request, @Res() res: Response, @Param('id') id: string, @Body() body: unknown, @Headers('authorization') auth?: string) {
    return this.run(req, res, auth, 200, async (c, token, base) => {
      const ops = scimParse(ScimPatch, body).Operations;
      const cur = await this.getUser(c, token, base, id) as Record<string, unknown>;
      const next: Record<string, unknown> = { userName: cur.userName, externalId: cur.externalId, displayName: cur.displayName, emails: cur.emails, active: cur.active };
      for (const op of ops) {
        if (op.op !== 'replace' && op.op !== 'add') throw new ScimError(400, `Operation ${op.op} is not supported on users.`, 'invalidSyntax');
        const entries: [string, unknown][] = op.path ? [[op.path, op.value]] : Object.entries((op.value ?? {}) as Record<string, unknown>);
        for (const [path, value] of entries) {
          const key = path.replace(/^urn:ietf:params:scim:schemas:core:2\.0:User:/, '');
          if (key === 'active') next.active = value === true || value === 'true' || value === 'True';
          else if (['userName', 'externalId', 'displayName', 'emails'].includes(key)) next[key] = value;
          else if (key === 'emails[type eq "work"].value' || key === 'emails[primary eq true].value') next.emails = [{ value, primary: true }];
          else if (key.startsWith('name')) continue;
          else throw new ScimError(400, `Attribute ${key} is not supported.`, 'invalidPath');
        }
      }
      const parsed = scimParse(ScimUser, next);
      const activeChanged = parsed.active !== cur.active;
      if (activeChanged && Object.keys(next).every((k) => k === 'active' || next[k] === cur[k])) await this.setActive(c, token, cur, parsed.active ?? true);
      else await this.putUser(c, token, id, parsed, cur);
      return this.getUser(c, token, base, id);
    });
  }

  /** DELETE deactivates: the person and their history are kept (audit), their provisioned access ends. */
  @Delete('Users/:id')
  @Credential('scim_token')
  deleteUser(@Req() req: Request, @Res() res: Response, @Param('id') id: string, @Headers('authorization') auth?: string) {
    return this.run(req, res, auth, 204, async (c, token, base) => {
      await this.setActive(c, token, await this.getUser(c, token, base, id), false);
      return undefined;
    });
  }

  @Get('Groups')
  @Credential('scim_token')
  listGroups(@Req() req: Request, @Res() res: Response, @Query() q: Record<string, string>, @Headers('authorization') auth?: string) {
    return this.run(req, res, auth, 200, async (c, token, base) => {
      const filter = q.filter ? /^displayName eq "([^"]{1,200})"$/i.exec(q.filter.trim()) : null;
      if (q.filter && !filter) throw new ScimError(400, 'Only the filter displayName eq "…" is supported.', 'invalidFilter');
      const start = Math.max(1, Number(q.startIndex) || 1); const count = Math.min(200, Math.max(0, Number(q.count ?? 100) || 0));
      const rows = (await c.query('SELECT * FROM identity.scim_list_groups($1, $2, $3, $4)', [token, filter?.[1] ?? null, start, count])).rows;
      return { schemas: [LIST_SCHEMA], totalResults: rows.length ? Number(rows[0].total) : 0, startIndex: start, itemsPerPage: rows.length,
        Resources: rows.map((r) => this.groupOut(base, r)) };
    });
  }

  @Post('Groups')
  @Credential('scim_token')
  createGroup(@Req() req: Request, @Res() res: Response, @Body() body: unknown, @Headers('authorization') auth?: string) {
    return this.run(req, res, auth, 201, async (c, token, base) => {
      const g = scimParse(ScimGroup, body);
      const r = (await c.query('SELECT * FROM identity.scim_put_group($1, NULL, $2, $3, $4)', [token, g.displayName, g.externalId ?? null,
        (g.members ?? []).map((m) => m.value)])).rows[0];
      return this.getGroup(c, token, base, r.id);
    });
  }

  @Get('Groups/:id')
  @Credential('scim_token')
  group(@Req() req: Request, @Res() res: Response, @Param('id') id: string, @Headers('authorization') auth?: string) {
    return this.run(req, res, auth, 200, (c, token, base) => this.getGroup(c, token, base, id));
  }

  @Put('Groups/:id')
  @Credential('scim_token')
  replaceGroup(@Req() req: Request, @Res() res: Response, @Param('id') id: string, @Body() body: unknown, @Headers('authorization') auth?: string) {
    return this.run(req, res, auth, 200, async (c, token, base) => {
      const g = scimParse(ScimGroup, body);
      await c.query('SELECT * FROM identity.scim_put_group($1, $2, $3, $4, $5)', [token, id, g.displayName, g.externalId ?? null, (g.members ?? []).map((m) => m.value)]);
      return this.getGroup(c, token, base, id);
    });
  }

  @Patch('Groups/:id')
  @Credential('scim_token')
  patchGroup(@Req() req: Request, @Res() res: Response, @Param('id') id: string, @Body() body: unknown, @Headers('authorization') auth?: string) {
    return this.run(req, res, auth, 200, async (c, token, base) => {
      const ops = scimParse(ScimPatch, body).Operations;
      const cur = await this.getGroup(c, token, base, id);
      let name = cur.displayName as string; let ext = (cur.externalId as string | undefined) ?? null;
      const members = new Set(cur.members.map((m) => m.value));
      for (const op of ops) {
        const vals = (Array.isArray(op.value) ? op.value : op.value ? [op.value] : []) as { value?: string }[];
        const memberFilter = op.path ? /^members\[value eq "([0-9a-f-]{36})"\]$/i.exec(op.path) : null;
        if (op.path === 'members' || memberFilter) {
          if (op.op === 'add') vals.forEach((v) => v.value && members.add(v.value));
          else if (op.op === 'remove') { if (memberFilter) members.delete(memberFilter[1]); else if (vals.length) vals.forEach((v) => v.value && members.delete(v.value)); else members.clear(); }
          else if (op.op === 'replace') { members.clear(); vals.forEach((v) => v.value && members.add(v.value)); }
          else throw new ScimError(400, `Operation ${op.op} is not supported.`, 'invalidSyntax');
        } else if (op.op === 'replace' && (op.path === 'displayName' || !op.path)) {
          const v = (op.path ? { displayName: op.value } : op.value) as { displayName?: string; externalId?: string };
          if (v.displayName) name = v.displayName;
          if (v.externalId !== undefined) ext = v.externalId;
        } else throw new ScimError(400, `Path ${op.path ?? ''} is not supported on groups.`, 'invalidPath');
      }
      for (const m of members) if (!/^[0-9a-f-]{36}$/i.test(m)) throw new ScimError(400, 'A member is a user id.', 'invalidValue');
      await c.query('SELECT * FROM identity.scim_put_group($1, $2, $3, $4, $5)', [token, id, name, ext, [...members]]);
      return this.getGroup(c, token, base, id);
    });
  }

  @Delete('Groups/:id')
  @Credential('scim_token')
  deleteGroup(@Req() req: Request, @Res() res: Response, @Param('id') id: string, @Headers('authorization') auth?: string) {
    return this.run(req, res, auth, 204, async (c, token, base) => {
      await this.getGroup(c, token, base, id);
      await c.query('SELECT identity.scim_delete_group($1, $2)', [token, id]);
      return undefined;
    });
  }
}

