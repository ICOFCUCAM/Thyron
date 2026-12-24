import { Problems } from '../http/problem';
import { isUuid } from '../http/pagination';

/** One row of identity.resolve_principal(): one active membership. */
export interface PrincipalRow {
  user_id: string;
  display_name: string;
  mfa_enrolled: boolean;
  membership_id: string;
  tenant_id: string;
  tenant_type: string;
  workspace_id: string | null;
  role_code: string;
  role_scope: string;
  permissions: string[];
}

export interface Principal {
  userId: string;
  displayName: string;
  subject: string;
  tenantId: string;
  tenantType: string;
  workspaceId: string | null;
  /** 'tenant' when a tenant-level role applies: RLS then shows the whole tenant. */
  scope: 'tenant' | 'workspace';
  roles: string[];
  permissions: string[];
  membershipIds: string[];
  /** Set when a tenant-level role names a workspace it holds no membership in: the guard checks it exists. */
  workspaceNeedsCheck: boolean;
  /** How and when the person signed in (from the token), for step-up on binding decisions (M21). */
  signIn?: { mfa: boolean; authTime: number | null };
}

/** Roles above workspace level (tenant, national, platform) apply to the whole tenant. */
const isTenantLevel = (r: PrincipalRow) => r.workspace_id === null;

/**
 * Chooses the request's tenant and workspace from the caller's memberships.
 * The tenant comes from the token (never from a request parameter); the
 * workspace from X-Workspace-Id. Pure: no I/O, so every branch is unit-tested.
 */
export function selectContext(subject: string, rows: PrincipalRow[], tokenTenant: string | null, workspaceHeader: string | undefined): Principal {
  if (rows.length === 0) throw Problems.notProvisioned();

  const tenants = [...new Set(rows.map((r) => r.tenant_id))];
  let tenantId: string;
  if (tokenTenant !== null) {
    if (!tenants.includes(tokenTenant)) throw Problems.tenantNotPermitted();
    tenantId = tokenTenant;
  } else if (tenants.length === 1) {
    tenantId = tenants[0]!;
  } else {
    throw Problems.tenantRequired();
  }
  const inTenant = rows.filter((r) => r.tenant_id === tenantId);
  const tenantLevel = inTenant.filter(isTenantLevel);

  let workspaceId: string | null = null;
  let applicable: PrincipalRow[];
  let workspaceNeedsCheck = false;
  if (workspaceHeader !== undefined && workspaceHeader !== '') {
    if (!isUuid(workspaceHeader)) throw Problems.validation([{ field: 'X-Workspace-Id', message: 'must be a UUID' }]);
    workspaceId = workspaceHeader.toLowerCase();
    const wsRows = inTenant.filter((r) => r.workspace_id === workspaceId);
    if (wsRows.length === 0 && tenantLevel.length === 0) throw Problems.workspaceNotPermitted();
    workspaceNeedsCheck = wsRows.length === 0;
    applicable = [...tenantLevel, ...wsRows];
  } else if (tenantLevel.length > 0) {
    applicable = tenantLevel;
  } else {
    const workspaces = [...new Set(inTenant.map((r) => r.workspace_id))];
    if (workspaces.length !== 1) throw Problems.workspaceRequired();
    workspaceId = workspaces[0]!;
    applicable = inTenant;
  }

  const first = inTenant[0]!;
  return {
    userId: first.user_id,
    displayName: first.display_name,
    subject,
    tenantId,
    tenantType: first.tenant_type,
    workspaceId,
    scope: applicable.some(isTenantLevel) ? 'tenant' : 'workspace',
    roles: [...new Set(applicable.map((r) => r.role_code))].sort(),
    permissions: [...new Set(applicable.flatMap((r) => r.permissions))].sort(),
    membershipIds: applicable.map((r) => r.membership_id),
    workspaceNeedsCheck,
  };
}
