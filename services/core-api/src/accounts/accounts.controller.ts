import { createHash, randomBytes } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService, type DbContext } from '../db/db.service';
import { checkCapacity } from '../commercial/capacity';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { CONNECTORS, pkcePair, type ConnectorRegistry, type SocialConnector, type TokenSet } from './connectors';
import { CREDENTIAL_VAULT, type CredentialVault } from './vault';

const ACC_TYPES = ['official_page', 'organisation_profile', 'channel', 'professional_account'] as const;
const CONNECTION = ['disconnected', 'connected', 'expired', 'revoked', 'suspended'] as const;
const reason = z.string().trim().min(5).max(500);
const limits = z.record(z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), z.number().int().min(0));

const AccountCreate = z.strictObject({
  workspace_id: z.guid(), platform: z.string().regex(/^[a-z][a-z0-9_]{0,30}$/), account_name: z.string().trim().min(1).max(200),
  account_type: z.enum(ACC_TYPES), public_identity: z.string().trim().min(2).max(300), external_account_id: z.string().trim().min(1).max(200).optional(),
  publishing_limits: limits.default({}),
});
const Bulk = z.strictObject({ accounts: z.array(AccountCreate).min(1).max(100) });
const AccountUpdate = z.strictObject({ account_name: z.string().trim().min(1).max(200).optional(), public_identity: z.string().trim().min(2).max(300).optional(),
  publishing_limits: limits.optional(), reason });
const Verification = z.strictObject({ method: z.enum(['platform_admin_role', 'oauth_owner_confirmation', 'signed_declaration', 'domain_verification']),
  evidence_ref: z.string().trim().min(3).max(500), decision: z.enum(['verified', 'rejected']) });
const ConnectStart = z.strictObject({ redirect_uri: z.string().url(), scopes: z.array(z.string().min(1).max(100)).min(1).max(50).optional() });
const ConnectComplete = z.strictObject({ state: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'is not a consent state'), code: z.string().min(1).max(4096) });
const Revoke = z.strictObject({ reason });
const Suspend = z.strictObject({ suspended: z.boolean(), reason });

const ACCOUNT = `a.id, a.tenant_id, a.workspace_id, a.platform_id, p.code AS platform_code, a.external_account_id, a.account_name, a.account_type, a.public_identity,
  a.ownership_status, a.connection_status, a.permission_scope, a.publishing_limits, a.publishing_suspended, a.status_reason, a.registered_by,
  a.connected_at, a.last_health_check, a.last_health_status, a.created_at, a.updated_at`;
const FROM = 'accounts.social_accounts a JOIN global.platforms p ON p.id = a.platform_id';
/** The token is valid for less than this: report it as expiring, and refresh it if possible. */
const EXPIRING_MS = 24 * 3600_000;
const CONSENT_MINUTES = 10;

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

/**
 * The account control plane (specification 04 §1–7; F-006, F-007, S-003).
 * Official accounts are registered, their ownership verified, connected
 * through the platform's own OAuth consent, health-checked and revoked.
 * Platform tokens go to the credential vault only; the database holds the
 * vault reference, and the browser never sees a token. The database decides
 * who may do what (migration 0016).
 */
@Controller('api/v1/accounts')
export class AccountsController {
  constructor(private readonly db: DbService, @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
              @Inject(CONNECTORS) private readonly connectors: ConnectorRegistry, @Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  // ------------------------------------------------------------ registry
  @Post()
  @Roles('tenant_owner', 'client_admin')
  async register(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(AccountCreate, body);
    const row = await this.db.withContext(ctxOf(p), (c) => this.insertAccount(c, req, p, b));
    res.status(201).setHeader('Location', `/api/v1/accounts/${row.id}`);
    return envelope(req, row);
  }

  /** Bulk onboarding of existing authorised accounts: all or none (specification 04 §1.1). */
  @Post('bulk')
  @Roles('tenant_owner', 'client_admin')
  async bulk(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(Bulk, body);
    const rows = await this.db.withContext(ctxOf(p), async (c) => {
      const out = [];
      for (const a of b.accounts) out.push(await this.insertAccount(c, req, p, a));
      return out;
    });
    res.status(201);
    return envelope(req, rows);
  }

  @Get()
  @Roles('tenant_owner', 'client_admin', 'publishing_operator', 'editorial_manager', 'analyst')
  async list(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.connection_status === undefined ? null : String(q.connection_status);
    if (status !== null && !(CONNECTION as readonly string[]).includes(status)) throw Problems.validation([{ field: '/connection_status', message: 'is not a connection status' }]);
    const platform = q.platform === undefined ? null : String(q.platform);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${ACCOUNT} FROM ${FROM} WHERE ($1::uuid IS NULL OR a.id > $1::uuid) AND ($2::text IS NULL OR a.connection_status = $2)
          AND ($3::text IS NULL OR p.code = $3) ORDER BY a.id LIMIT $4`, [after, status, platform, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** Usage reporting: accounts by platform, ownership and connection (specification 04 §1.2). */
  @Get('summary')
  @Roles('tenant_owner', 'client_admin', 'analyst')
  async summary(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT p.code AS platform_code, a.ownership_status, a.connection_status, count(*)::int AS accounts,
              count(*) FILTER (WHERE a.publishing_suspended)::int AS publishing_suspended
         FROM ${FROM} GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`)).rows);
    return envelope(req, { total: rows.reduce((n, r) => n + r.accounts, 0), groups: rows });
  }

  @Get(':accountId')
  @Roles('tenant_owner', 'client_admin', 'publishing_operator', 'editorial_manager', 'analyst')
  async get(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('accountId') id: string) {
    uuidParam('accountId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => this.account(c, id)));
  }

  @Patch(':accountId')
  @Roles('tenant_owner', 'client_admin')
  async update(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('accountId') id: string, @Body() body: unknown) {
    uuidParam('accountId', id);
    const b = parseBody(AccountUpdate, body) as Record<string, unknown> & { reason: string };
    const cols = ['account_name', 'public_identity', 'publishing_limits'].filter((k) => b[k] !== undefined);
    if (cols.length === 0) throw Problems.validation([{ field: '/', message: 'name at least one field to change' }]);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const r = await c.query(`UPDATE accounts.social_accounts SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING workspace_id`,
        [id, ...cols.map((k) => (k === 'publishing_limits' ? JSON.stringify(b[k]) : b[k]))]);
      if (r.rowCount === 0) throw Problems.notFound();
      await auditCustomer(c, req, p, { action: 'accounts.account.updated', objectType: 'social_account', objectId: id, workspaceId: r.rows[0].workspace_id,
        details: { reason: b.reason, fields: cols } });
      return this.account(c, id);
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ ownership
  @Post(':accountId/ownership-verifications')
  @Roles('tenant_owner', 'client_admin')
  async verify(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentPrincipal() p: Principal, @Param('accountId') id: string, @Body() body: unknown) {
    uuidParam('accountId', id);
    const b = parseBody(Verification, body);
    const row = await this.db.withContext(ctxOf(p), async (c) => {
      const acc = await this.account(c, id);
      const r = (await c.query(`INSERT INTO accounts.ownership_verifications (tenant_id, workspace_id, account_id, method, evidence_ref, decision)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, account_id, method, evidence_ref, decision, verified_by, verified_at`,
        [acc.tenant_id, acc.workspace_id, id, b.method, b.evidence_ref, b.decision])).rows[0];
      await auditCustomer(c, req, p, { action: 'accounts.ownership.decided', objectType: 'social_account', objectId: id, workspaceId: acc.workspace_id,
        details: { method: b.method, decision: b.decision } });
      return r;
    });
    res.status(201);
    return envelope(req, row);
  }

  // ------------------------------------------------------------ authorisation (F-007)
  /**
   * Starts the platform's OAuth consent. Returns the consent address; the
   * state is one-time, kept as a hash, and the PKCE verifier stays in the
   * vault. The platform sends the person back to an allowed callback page,
   * which passes the code and state to `connect/complete`.
   */
  @Post(':accountId/connect')
  @Roles('tenant_owner', 'client_admin')
  @HttpCode(200)
  async connect(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('accountId') id: string, @Body() body: unknown) {
    uuidParam('accountId', id);
    const b = parseBody(ConnectStart, body);
    if (!this.cfg.OAUTH_REDIRECT_URIS.includes(b.redirect_uri)) {
      throw Problems.validation([{ field: '/redirect_uri', message: 'is not an allowed callback address' }]);
    }
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const acc = await this.account(c, id);
      // Refuses before the consent when the licence has no connected account left (migration 0036).
      if (acc.connection_status !== 'connected') await checkCapacity(c, req.res ?? null, acc.tenant_id, 'connected_accounts', 1);
      const connector = this.connectors.get(acc.platform_code);
      const allowed = connector.defaultScopes;
      const scopes = b.scopes ?? allowed;
      const extra = scopes.filter((s) => !allowed.includes(s));
      if (scopes.length === 0 || extra.length > 0) {
        throw Problems.validation([{ field: '/scopes', message: extra.length ? `not approved for this platform: ${extra.join(', ')}` : 'no scopes are approved for this platform' }]);
      }
      const state = randomBytes(32).toString('base64url');
      const hash = sha256(state);
      const pkce = pkcePair();
      const verifierRef = await this.vault.put(`oauth/${hash.slice(0, 40)}`, { code_verifier: pkce.verifier });
      const expiresAt = new Date(Date.now() + CONSENT_MINUTES * 60_000).toISOString();
      try {
        await c.query(`INSERT INTO accounts.oauth_states (tenant_id, workspace_id, account_id, state_sha256, redirect_uri, scopes, verifier_reference, expires_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [acc.tenant_id, acc.workspace_id, id, hash, b.redirect_uri, scopes, verifierRef, expiresAt]);
        await auditCustomer(c, req, p, { action: 'accounts.authorisation.started', objectType: 'social_account', objectId: id, workspaceId: acc.workspace_id,
          details: { scopes } });
      } catch (e) {
        await this.vault.destroy(verifierRef).catch(() => undefined);
        throw e;
      }
      return { authorisation_url: connector.authorisationUrl({ state, codeChallenge: pkce.challenge, redirectUri: b.redirect_uri, scopes }), state, expires_at: expiresAt };
    }));
  }

  @Post(':accountId/connect/complete')
  @Roles('tenant_owner', 'client_admin')
  @HttpCode(200)
  async complete(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('accountId') id: string, @Body() body: unknown) {
    uuidParam('accountId', id);
    const b = parseBody(ConnectComplete, body);
    // 1. Use the state once (committed even if what follows fails).
    const consent = await this.db.withContext(ctxOf(p), async (c) => {
      const acc = await this.account(c, id);
      const s = (await c.query(`UPDATE accounts.oauth_states SET used_at = now()
          WHERE state_sha256 = $1 AND account_id = $2 AND used_at IS NULL AND expires_at > now()
        RETURNING redirect_uri, scopes, verifier_reference`, [sha256(b.state), id])).rows[0];
      return s ? { acc, ...s } : null;
    });
    if (!consent) throw new ApiProblem(409, 'accounts.oauth_state_invalid', 'This consent has expired or was already used', 'Start the connection again.');
    const verifier = await this.vault.get(consent.verifier_reference);
    await this.vault.destroy(consent.verifier_reference);
    if (!verifier?.code_verifier) throw new ApiProblem(409, 'accounts.oauth_state_invalid', 'This consent has expired or was already used', 'Start the connection again.');

    // 2. Exchange the code at the platform, server-side; check it is the same account.
    const connector = this.connectors.get(consent.acc.platform_code);
    const tokens = await connector.exchangeCode({ code: b.code, codeVerifier: verifier.code_verifier, redirectUri: consent.redirect_uri, requestedScopes: consent.scopes });
    let profile: Awaited<ReturnType<SocialConnector['getAccountProfile']>>;
    try {
      profile = await connector.getAccountProfile(tokens.accessToken, { externalAccountId: consent.acc.external_account_id });
    } catch (e) {
      await connector.disconnect(tokens.refreshToken ?? tokens.accessToken);
      throw e;
    }
    if (profile && consent.acc.external_account_id && profile.externalAccountId !== consent.acc.external_account_id) {
      await connector.disconnect(tokens.refreshToken ?? tokens.accessToken);
      throw new ApiProblem(409, 'accounts.identity_mismatch', 'The platform connected a different account from the one registered',
        'Sign in at the platform as the registered account and try again.');
    }

    // 3. Keep the tokens in the vault, then record the authorisation and connect.
    const ref = await this.storeTokens(p.tenantId, id, tokens);
    let replaced: string[] = [];
    try {
      const out = await this.db.withContext(ctxOf(p), async (c) => {
        replaced = await this.revokeActive(c, id);
        const r = await this.recordAuthorisation(c, consent.acc, ref, tokens, profile?.externalAccountId ?? null);
        await auditCustomer(c, req, p, { action: 'accounts.authorisation.granted', objectType: 'social_account', objectId: id, workspaceId: consent.acc.workspace_id,
          details: { scopes: tokens.scopes, expires_at: r.expires_at, replaced: replaced.length },
          event: { type: 'account.authorised', aggregateId: id, payload: { account_id: id, workspace_id: consent.acc.workspace_id, scopes: tokens.scopes, expires_at: r.expires_at } } });
        return this.account(c, id);
      });
      await Promise.all(replaced.map((x) => this.vault.destroy(x).catch(() => undefined)));
      return envelope(req, out);
    } catch (e) {
      await this.vault.destroy(ref).catch(() => undefined);
      await connector.disconnect(tokens.refreshToken ?? tokens.accessToken);
      throw e;
    }
  }

  // ------------------------------------------------------------ health
  @Get(':accountId/health')
  @Roles('tenant_owner', 'client_admin', 'publishing_operator')
  async health(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('accountId') id: string) {
    uuidParam('accountId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => this.healthView(c, id)));
  }

  /**
   * Checks the connection now: refreshes a token that is about to expire,
   * asks the platform for the account's profile and records the result. A
   * lost permission or an expired token takes the account out of the
   * connected state.
   */
  @Post(':accountId/health-checks')
  @Roles('tenant_owner', 'client_admin', 'publishing_operator')
  @HttpCode(200)
  async check(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('accountId') id: string) {
    uuidParam('accountId', id);
    const before = await this.db.withContext(ctxOf(p), async (c) => {
      const acc = await this.account(c, id);
      const auth = (await c.query(`SELECT token_reference, expires_at FROM accounts.authorisations WHERE account_id = $1 AND status = 'active'`, [id])).rows[0];
      return { acc, auth };
    });
    const connector = this.connectors.get(before.acc.platform_code);
    let status: string;
    let detail: string;
    let refreshed = false;
    let tokens = before.auth ? await this.vault.get(before.auth.token_reference) : null;
    if (!before.auth || !tokens?.access_token) {
      status = 'permission_lost';
      detail = before.auth ? 'The token is no longer held in the vault' : 'The account has no active authorisation';
    } else {
      const expiresAt = before.auth.expires_at ? new Date(before.auth.expires_at).getTime() : null;
      // An expiring or already expired access token is refreshed while the platform's refresh token still works (X's last two hours).
      if (expiresAt !== null && expiresAt - Date.now() < EXPIRING_MS && tokens.refresh_token) {
        const fresh = await connector.refreshAuthorisation(tokens.refresh_token).catch(() => null);
        if (fresh) {
          await this.replaceAuthorisation(req, p, before.acc, before.auth.token_reference, fresh);
          tokens = { access_token: fresh.accessToken };
          refreshed = true;
        }
      }
      const h = await connector.checkHealth(tokens.access_token!, { externalAccountId: before.acc.external_account_id });
      status = h.status;
      detail = h.detail;
      if (h.profile && before.acc.external_account_id && h.profile.externalAccountId !== before.acc.external_account_id) {
        status = 'permission_lost';
        detail = 'The token now belongs to a different platform account';
      }
      if (status === 'healthy' && !refreshed && expiresAt !== null && expiresAt - Date.now() < EXPIRING_MS) {
        status = 'token_expiring';
        detail = 'The token expires within 24 hours and cannot be refreshed; reconnect the account';
      }
    }
    const out = await this.db.withContext(ctxOf(p), async (c) => {
      const r = (await c.query('SELECT * FROM accounts.record_health($1, $2, $3)', [id, status, detail])).rows[0];
      if (!r) throw Problems.notFound();
      if (before.acc.last_health_status !== status) {
        await auditCustomer(c, req, p, { action: 'accounts.health.changed', objectType: 'social_account', objectId: id, workspaceId: before.acc.workspace_id,
          details: { previous_status: before.acc.last_health_status, status },
          event: { type: 'account.health.changed', aggregateId: id, payload: { account_id: id, previous_status: before.acc.last_health_status, status, detail } } });
      }
      return { ...(await this.healthView(c, id)), refreshed };
    });
    return envelope(req, out);
  }

  // ------------------------------------------------------------ revocation (S-003) and suspension
  /**
   * Revokes at once: the authorisation in the database first (no further
   * publishing), then the token at the platform, then the vault copy.
   */
  @Post(':accountId/revoke')
  @Roles('tenant_owner', 'client_admin')
  @HttpCode(200)
  async revoke(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('accountId') id: string, @Body() body: unknown) {
    uuidParam('accountId', id);
    const b = parseBody(Revoke, body);
    const { acc, refs } = await this.db.withContext(ctxOf(p), async (c) => {
      const a = await this.account(c, id);
      if (a.connection_status === 'revoked' || a.connection_status === 'disconnected') {
        throw new ApiProblem(409, 'accounts.not_connected', `The account is already ${a.connection_status}`);
      }
      const r = await this.revokeActive(c, id);
      await c.query(`UPDATE accounts.social_accounts SET status_reason = $2,
          connection_status = CASE WHEN connection_status IN ('expired', 'suspended') THEN 'revoked' ELSE connection_status END WHERE id = $1`, [id, b.reason]);
      await auditCustomer(c, req, p, { action: 'accounts.authorisation.revoked', objectType: 'social_account', objectId: id, workspaceId: a.workspace_id,
        details: { reason: b.reason },
        event: { type: 'account.revoked', aggregateId: id, payload: { account_id: id, workspace_id: a.workspace_id, revoked_by: p.userId, reason: b.reason } } });
      return { acc: a, refs: r };
    });
    let platformRevoked = refs.length === 0;
    const connector = (() => { try { return this.connectors.get(acc.platform_code); } catch { return null; } })();
    for (const ref of refs) {
      const t = await this.vault.get(ref).catch(() => null);
      if (t && connector) platformRevoked = (await connector.disconnect(t.refresh_token ?? t.access_token!)) || platformRevoked;
      await this.vault.destroy(ref);
    }
    const out = await this.db.withContext(ctxOf(p), (c) => this.account(c, id));
    return envelope(req, { ...out, platform_revoked: platformRevoked });
  }

  /** The emergency kill switch (specification 23): queued jobs are held, not deleted. */
  @Post(':accountId/publishing-suspension')
  @Roles('tenant_owner', 'client_admin')
  @HttpCode(200)
  async suspend(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('accountId') id: string, @Body() body: unknown) {
    uuidParam('accountId', id);
    const b = parseBody(Suspend, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = await c.query('UPDATE accounts.social_accounts SET publishing_suspended = $2, status_reason = $3 WHERE id = $1 RETURNING workspace_id', [id, b.suspended, b.reason]);
      if (r.rowCount === 0) throw Problems.notFound();
      await auditCustomer(c, req, p, { action: b.suspended ? 'accounts.publishing.suspended' : 'accounts.publishing.resumed', objectType: 'social_account', objectId: id,
        workspaceId: r.rows[0].workspace_id, details: { reason: b.reason },
        event: { type: 'account.suspended', aggregateId: id, payload: { account_id: id, publishing_suspended: b.suspended, reason: b.reason, suspended_by: p.userId } } });
      return this.account(c, id);
    }));
  }

  // ------------------------------------------------------------ helpers
  private async account(c: PoolClient, id: string) {
    const r = (await c.query(`SELECT ${ACCOUNT} FROM ${FROM} WHERE a.id = $1`, [id])).rows[0];
    if (!r) throw Problems.notFound();
    return r;
  }

  private async insertAccount(c: PoolClient, req: Request, p: Principal, b: z.infer<typeof AccountCreate>) {
    const plat = (await c.query('SELECT id FROM global.platforms WHERE code = $1', [b.platform])).rows[0];
    if (!plat) throw Problems.validation([{ field: '/platform', message: 'is not a registered platform' }]);
    const r = (await c.query(`INSERT INTO accounts.social_accounts (tenant_id, workspace_id, platform_id, external_account_id, account_name, account_type, public_identity, publishing_limits)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`, [p.tenantId, b.workspace_id, plat.id, b.external_account_id ?? null, b.account_name, b.account_type,
      b.public_identity, JSON.stringify(b.publishing_limits)])).rows[0];
    await auditCustomer(c, req, p, { action: 'accounts.account.registered', objectType: 'social_account', objectId: r.id, workspaceId: b.workspace_id,
      details: { platform: b.platform, account_type: b.account_type },
      event: { type: 'account.registered', aggregateId: r.id, payload: { account_id: r.id, workspace_id: b.workspace_id, platform_code: b.platform, account_type: b.account_type } } });
    return this.account(c, r.id);
  }

  private async storeTokens(tenantId: string, accountId: string, t: TokenSet): Promise<string> {
    return this.vault.put(`accounts/${accountId}/${randomBytes(8).toString('hex')}`, {
      access_token: t.accessToken, ...(t.refreshToken ? { refresh_token: t.refreshToken } : {}),
    }, { tenantId });
  }

  /** Revokes the active authorisation(s) of the account in this transaction; returns their vault references. */
  private async revokeActive(c: PoolClient, accountId?: string): Promise<string[]> {
    if (!accountId) return [];
    return (await c.query(`UPDATE accounts.authorisations SET status = 'revoked' WHERE account_id = $1 AND status = 'active' RETURNING token_reference`, [accountId]))
      .rows.map((r) => r.token_reference as string);
  }

  private async recordAuthorisation(c: PoolClient, acc: Record<string, any>, ref: string, t: TokenSet, externalId: string | null) {
    const expires = t.expiresIn ? new Date(Date.now() + t.expiresIn * 1000).toISOString() : null;
    const r = (await c.query(`INSERT INTO accounts.authorisations (tenant_id, workspace_id, account_id, token_reference, scopes, expires_at)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, expires_at`, [acc.tenant_id, acc.workspace_id, acc.id, ref, t.scopes, expires])).rows[0];
    await c.query(`UPDATE accounts.social_accounts SET connection_status = 'connected', permission_scope = $2, status_reason = NULL,
        external_account_id = COALESCE(external_account_id, $3) WHERE id = $1`, [acc.id, t.scopes, externalId]);
    return r;
  }

  /** A refreshed token is a new authorisation: the old one expires and the account reconnects with the new one, in one transaction. */
  private async replaceAuthorisation(req: Request, p: Principal, acc: Record<string, any>, oldRef: string, fresh: TokenSet) {
    const ref = await this.storeTokens(p.tenantId, acc.id, fresh);
    try {
      await this.db.withContext(ctxOf(p), async (c) => {
        await c.query(`UPDATE accounts.authorisations SET status = 'expired' WHERE account_id = $1 AND status = 'active'`, [acc.id]);
        const r = await this.recordAuthorisation(c, acc, ref, fresh, null);
        await auditCustomer(c, req, p, { action: 'accounts.authorisation.refreshed', objectType: 'social_account', objectId: acc.id, workspaceId: acc.workspace_id,
          event: { type: 'account.authorised', aggregateId: acc.id, payload: { account_id: acc.id, workspace_id: acc.workspace_id, scopes: fresh.scopes, expires_at: r.expires_at, refreshed: true } } });
      });
    } catch (e) {
      await this.vault.destroy(ref).catch(() => undefined);
      throw e;
    }
    await this.vault.destroy(oldRef).catch(() => undefined);
  }

  private async healthView(c: PoolClient, id: string) {
    const acc = await this.account(c, id);
    const last = (await c.query('SELECT status, detail, checked_at FROM accounts.health_checks WHERE account_id = $1 ORDER BY checked_at DESC, id DESC LIMIT 1', [id])).rows[0];
    const auth = (await c.query(`SELECT expires_at, scopes FROM accounts.authorisations WHERE account_id = $1 AND status = 'active'`, [id])).rows[0];
    return { account_id: id, connection_status: acc.connection_status, ownership_status: acc.ownership_status, status: last?.status ?? null,
      detail: last?.detail ?? null, checked_at: last?.checked_at ?? null, token_expires_at: auth?.expires_at ?? null, scopes: auth?.scopes ?? [] };
  }
}
