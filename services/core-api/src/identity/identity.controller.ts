import { Controller, Get, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService } from '../db/db.service';
import { envelope } from '../http/envelope';
import { encodeCursor, isUuid, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';

@Controller('api/v1')
export class IdentityController {
  constructor(private readonly db: DbService) {}

  /** The caller as the server sees this request: tenant, workspace, roles and permissions. */
  @Get('identity/me')
  me(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, {
      user: { id: p.userId, display_name: p.displayName },
      tenant_id: p.tenantId,
      tenant_type: p.tenantType,
      workspace_id: p.workspaceId,
      scope: p.scope,
      roles: p.roles,
      permissions: p.permissions,
    });
  }

  /** Memberships visible in the request context; row-level security decides which. */
  @Get('memberships')
  @Roles('tenant_owner', 'client_admin', 'auditor')
  async listMemberships(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() query: Record<string, unknown>) {
    const { limit, after } = parsePage(query);
    const status = query.status;
    if (status !== undefined && !['invited', 'active', 'suspended', 'revoked'].includes(String(status))) {
      throw Problems.validation([{ field: '/status', message: 'must be invited, active, suspended or revoked' }]);
    }
    const userFilter = query.user_id;
    if (userFilter !== undefined && !isUuid(userFilter)) throw Problems.validation([{ field: '/user_id', message: 'must be a UUID' }]);

    const rows = await this.db.withContext({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope }, async (c) =>
      (await c.query(
        `SELECT id, tenant_id, user_id, workspace_id, role_code, status, granted_by, granted_at, expires_at
           FROM identity.memberships
          WHERE ($1::uuid IS NULL OR id > $1::uuid)
            AND ($2::text IS NULL OR status = $2::text)
            AND ($3::uuid IS NULL OR user_id = $3::uuid)
          ORDER BY id
          LIMIT $4`,
        [after, status ?? null, userFilter ?? null, limit + 1],
      )).rows);
    const page = rows.slice(0, limit);
    const nextCursor = rows.length > limit ? encodeCursor(page[page.length - 1]!.id) : null;
    return envelope(req, page, { nextCursor });
  }
}
