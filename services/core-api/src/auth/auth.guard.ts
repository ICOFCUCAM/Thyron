import { CanActivate, ExecutionContext, Inject, Injectable, Optional } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { recordAudit } from '@thyron/audit-sdk';
import type { Logger } from '@thyron/observability';
import type { Request } from 'express';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { StaffDbService } from '../db/staff-db.service';
import { ApiProblem, Problems } from '../http/problem';
import { LOGGER } from '../logger.provider';
import { ResidencyGuard, ResidencyProblems } from '../region/residency';
import { ALLOW_STAFF, API_KEY_SCOPES, IS_PUBLIC, SIGNED_IN, STAFF_ROLES } from './decorators';
import { selectContext, type PrincipalRow } from './principal';
import { secretHash, secretKind } from '../integrations/secrets';
import type { StaffRow } from './staff';
import { bearerToken, claimedIssuer, TokenVerifier } from './token-verifier';
import { SignInRecorder } from '../trust/sign-in';

export const TOKEN_VERIFIER = Symbol('TOKEN_VERIFIER');
export const STAFF_VERIFIER = Symbol('STAFF_VERIFIER');

/**
 * Global guard: every route needs a valid token unless marked @Public.
 *
 * Customer routes: token -> MFA -> memberships -> tenant and workspace.
 * Staff routes (@Staff): a token from THYRON's own identity provider ->
 * an active staff account -> MFA for people -> the staff role. A customer
 * token never reaches a staff route, and a staff token never gets a tenant
 * context. On an instance without the global control plane configured,
 * staff routes answer 404.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    @Inject(STAFF_VERIFIER) private readonly staffVerifier: TokenVerifier | null,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Inject(LOGGER) private readonly log: Logger,
    private readonly db: DbService,
    private readonly staffDb: StaffDbService,
    private readonly residency: ResidencyGuard,
    @Optional() @Inject(SignInRecorder) private readonly signIns: SignInRecorder | null = null,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    const staffRoles = this.reflector.getAllAndOverride<string[] | undefined>(STAFF_ROLES, targets);
    const allowStaff = this.reflector.getAllAndOverride<boolean>(ALLOW_STAFF, targets);

    if (staffRoles && !this.staffVerifier) throw Problems.notFound();
    const token = bearerToken(req.headers.authorization);
    if (!token) throw Problems.tokenMissing();

    if (staffRoles) return this.authenticateStaff(req, token, staffRoles);
    if (allowStaff && this.staffVerifier && claimedIssuer(token) === this.cfg.PLATFORM_OIDC_ISSUER) {
      return this.authenticateStaff(req, token, null);
    }
    // The global control plane (M15) holds no tenant data: no customer route runs there.
    if (this.cfg.THYRON_PLANE === 'control') {
      this.residency.refused('control_plane');
      throw ResidencyProblems.controlPlane();
    }
    const apiScopes = this.reflector.getAllAndOverride<string[] | undefined>(API_KEY_SCOPES, targets);
    if (apiScopes) return this.authenticateApiKey(req, token, apiScopes);
    if (this.reflector.getAllAndOverride<boolean>(SIGNED_IN, targets)) {
      const v = await this.verifier.verify(token);
      if (this.cfg.REQUIRE_MFA) this.verifier.assertSignInStrength(v);
      req.identity = { subject: v.subject, verifiedEmail: v.verifiedEmail, name: v.name };
      return true;
    }
    return this.authenticateCustomer(req, token);
  }

  private async authenticateStaff(req: Request, token: string, roles: string[] | null): Promise<boolean> {
    const verified = await this.staffVerifier!.verify(token);
    const { rows } = await this.staffDb.tx(null, (c) => c.query<StaffRow>('SELECT * FROM global.resolve_platform_operator($1)', [verified.subject]));
    const op = rows[0];
    if (!op) {
      this.log.warn({ request_id: req.requestId, path: req.path }, 'unknown staff identity refused');
      throw Problems.staffNotProvisioned();
    }
    // People always need multi-factor sign-in here, whatever REQUIRE_MFA says.
    // Service accounts (client credentials) can only report deployment health.
    if (op.kind === 'human') this.staffVerifier!.assertSignInStrength(verified);
    if (roles && !roles.includes(op.role_code)) throw Problems.roleRequired();
    if (!roles && op.role_code === 'deployment_reporter') throw Problems.roleRequired();
    // A national administrator is bound to one environment; an account without one is refused.
    if (op.role_code === 'national_admin' && !op.environment_id) throw Problems.staffNotProvisioned();
    req.staff = { operatorId: op.operator_id, displayName: op.display_name, kind: op.kind, role: op.role_code,
      environmentId: op.role_code === 'national_admin' ? op.environment_id : null, subject: verified.subject };
    return true;
  }

  /**
   * A workspace API key (M21, migration 0056): only on @ApiKey routes, and
   * never a person's token there. The key acts in its one workspace with
   * workspace scope and no person; the database checks the key, its expiry,
   * the tenant and the country's public_api switch.
   */
  private async authenticateApiKey(req: Request, token: string, scopes: string[]): Promise<boolean> {
    if (secretKind(token) !== 'api_key') throw Problems.tokenInvalid();
    const { rows } = await this.db.query<{ key_id: string; tenant_id: string; workspace_id: string; tenant_type: string; scopes: string[]; rate_limit_per_minute: number | null }>(
      'SELECT * FROM organisation.resolve_api_key($1)', [secretHash(token)]);
    const k = rows[0];
    if (!k) throw Problems.tokenInvalid();
    if (!k.scopes.some((s) => scopes.includes(s))) throw Problems.roleRequired();
    await this.residency.assertHome(k.tenant_id, k.key_id, req.requestId);
    req.apiKey = { keyId: k.key_id, scopes: k.scopes, ratePerMinute: k.rate_limit_per_minute };
    req.principal = { userId: k.key_id, displayName: 'API key', subject: `api-key:${k.key_id}`, tenantId: k.tenant_id, tenantType: k.tenant_type,
      workspaceId: k.workspace_id, scope: 'workspace', roles: [], permissions: [], membershipIds: [], workspaceNeedsCheck: false };
    return true;
  }

  private async authenticateCustomer(req: Request, token: string): Promise<boolean> {
    const verified = await this.verifier.verify(token);
    if (this.cfg.REQUIRE_MFA) this.verifier.assertSignInStrength(verified);

    const { rows } = await this.db.query<PrincipalRow & Record<string, unknown>>('SELECT * FROM identity.resolve_principal($1)', [verified.subject]);
    const wsHeader = req.header('x-workspace-id');
    let principal;
    try {
      principal = selectContext(verified.subject, rows, verified.tenantId, wsHeader);
      if (principal.workspaceNeedsCheck) await this.assertWorkspaceInTenant(principal.tenantId, principal.userId, principal.workspaceId!);
      // A data plane serves only the tenants homed in its region (M15).
      await this.residency.assertHome(principal.tenantId, principal.userId, req.requestId);
    } catch (e) {
      if (e instanceof ApiProblem) await this.recordDenial(req, e, rows, verified.tenantId, wsHeader);
      throw e;
    }
    req.principal = { ...principal, signIn: { mfa: verified.mfa, authTime: verified.authTime } };
    // The security centre (M22): sign-in history, revoked sessions refused, risk-based step-up.
    if (this.signIns) await this.signIns.observe(req, req.principal, verified);
    return true;
  }

  /** A tenant-level role may name any workspace of its tenant, but only one that exists there. */
  private async assertWorkspaceInTenant(tenantId: string, actorId: string, workspaceId: string) {
    const found = await this.db.withContext({ tenantId, workspaceId: null, actorId, scope: 'tenant' }, (c) =>
      c.query('SELECT 1 FROM organisation.workspaces WHERE id = $1 AND status = $2', [workspaceId, 'active']));
    if (found.rowCount === 0) throw Problems.workspaceNotPermitted();
  }

  /**
   * Context denials after a successful sign-in are security events. They go to
   * the log always, and to the tenant's audit chain when the tenant is known
   * to be one of the caller's (we never write into a tenant the caller is not in).
   */
  private async recordDenial(req: Request, p: ApiProblem, rows: PrincipalRow[], tokenTenant: string | null, wsHeader?: string) {
    const userId = rows[0]?.user_id ?? null;
    this.log.warn({ request_id: req.requestId, code: p.code, user_id: userId, path: req.path }, 'request context denied');
    const tenants = new Set(rows.map((r) => r.tenant_id));
    const tenantId = tokenTenant !== null && tenants.has(tokenTenant) ? tokenTenant : tenants.size === 1 ? [...tenants][0]! : null;
    if (!tenantId || !userId) return;
    try {
      await this.db.withContext({ tenantId, workspaceId: null, actorId: userId, scope: 'tenant' }, (c) =>
        recordAudit(c, {
          tenantId, actorType: 'user', actorId: userId, action: 'identity.context.denied',
          objectType: 'workspace', objectId: wsHeader && /^[0-9a-f-]{36}$/i.test(wsHeader) ? wsHeader : null,
          outcome: 'denied', reason: p.code, requestId: req.requestId ?? null,
          details: { method: req.method, path: req.path },
        }));
    } catch (e) {
      this.log.error({ err: e, request_id: req.requestId }, 'could not audit a context denial');
    }
  }
}
