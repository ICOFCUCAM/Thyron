import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { recordAudit } from '@thyron/audit-sdk';
import type { Logger } from '@thyron/observability';
import type { Request } from 'express';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { ApiProblem, Problems } from '../http/problem';
import { LOGGER } from '../logger.provider';
import { IS_PUBLIC } from './decorators';
import { selectContext, type PrincipalRow } from './principal';
import { bearerToken, TokenVerifier } from './token-verifier';

export const TOKEN_VERIFIER = Symbol('TOKEN_VERIFIER');

/**
 * Global guard: every route needs a valid token unless marked @Public.
 * Order: token → MFA → principal (memberships) → tenant and workspace → request.principal.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Inject(LOGGER) private readonly log: Logger,
    private readonly db: DbService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<Request>();

    const token = bearerToken(req.headers.authorization);
    if (!token) throw Problems.tokenMissing();
    const verified = await this.verifier.verify(token);
    if (this.cfg.REQUIRE_MFA && !verified.mfa) throw Problems.mfaRequired();

    const { rows } = await this.db.query<PrincipalRow & Record<string, unknown>>('SELECT * FROM identity.resolve_principal($1)', [verified.subject]);
    const wsHeader = req.header('x-workspace-id');
    let principal;
    try {
      principal = selectContext(verified.subject, rows, verified.tenantId, wsHeader);
      if (principal.workspaceNeedsCheck) await this.assertWorkspaceInTenant(principal.tenantId, principal.userId, principal.workspaceId!);
    } catch (e) {
      if (e instanceof ApiProblem) await this.recordDenial(req, e, rows, verified.tenantId, wsHeader);
      throw e;
    }
    req.principal = principal;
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
