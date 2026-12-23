import { isApiError, type ApiClient } from '@thyron/web-core';

/**
 * The staff roles of the global control plane (ADR-0025, ADR-0026, ADR-0027).
 * `deployment_reporter` is a service account and never signs in here.
 */
export type StaffRole = 'platform_super_admin' | 'platform_operator' | 'national_admin' | 'commercial_admin';

export type Access =
  | { status: 'ready'; role: StaffRole }
  | { status: 'mfa_required' }
  | { status: 'not_staff'; error: unknown }
  | { status: 'error'; error: unknown };

/** A UUID that names nothing: used to ask whether a super-administrator-only read is allowed, never to find data. */
const NOTHING = '00000000-0000-0000-0000-000000000000';

const refusedForRole = (e: unknown) => isApiError(e) && e.code === 'auth.role_required';

async function allowed(call: () => Promise<unknown>): Promise<boolean> {
  try {
    await call();
    return true;
  } catch (e) {
    if (refusedForRole(e)) return false;
    // A read that names nothing may answer 404: the role was accepted.
    if (isApiError(e) && e.status === 404 && e.code === 'request.not_found') return true;
    throw e;
  }
}

/**
 * Finds the signed-in person's staff role. The contract has no "who am I" route
 * for staff (reported as a gap), so the console asks the read operations that
 * only some roles may call, and reads nothing it does not need:
 *
 *   GET /global/contracts            commercial administrators only
 *   GET /national/environments       super administrators, operators, national administrators
 *   GET /global/monitoring/deployments  super administrators and operators
 *   GET /global/tenants/{id}/addons  super administrators only (asked about a tenant that does not exist)
 *
 * The role only shapes the navigation; the API decides every request.
 */
export async function detectAccess(api: ApiClient): Promise<Access> {
  try {
    const [commercial, national] = await Promise.all([
      allowed(() => api.page('/global/contracts', { query: { limit: 1 } })),
      allowed(() => api.page('/national/environments', { query: { limit: 1 } })),
    ]);
    if (commercial) return { status: 'ready', role: 'commercial_admin' };
    if (!national) return { status: 'not_staff', error: null };
    if (!(await allowed(() => api.get('/global/monitoring/deployments')))) return { status: 'ready', role: 'national_admin' };
    const superAdmin = await allowed(() => api.page('/global/tenants/{tenantId}/addons', { path: { tenantId: NOTHING }, query: { limit: 1 } }));
    return { status: 'ready', role: superAdmin ? 'platform_super_admin' : 'platform_operator' };
  } catch (e) {
    if (isApiError(e) && e.mfaRequired) return { status: 'mfa_required' };
    if (isApiError(e) && (e.code === 'staff.not_provisioned' || e.code === 'auth.token_invalid')) return { status: 'not_staff', error: e };
    return { status: 'error', error: e };
  }
}

/** What each role may do, as the contract's x-thyron-roles say. Used to show or hide actions; the API still decides. */
export const can = {
  manageRegistries: (r: StaffRole) => r === 'platform_super_admin',
  readPlatform: (r: StaffRole) => r === 'platform_super_admin' || r === 'platform_operator',
  maintainDeployments: (r: StaffRole) => r === 'platform_super_admin' || r === 'platform_operator',
  readNational: (r: StaffRole) => r !== 'commercial_admin',
  editNational: (r: StaffRole) => r === 'platform_super_admin' || r === 'national_admin',
  superOnly: (r: StaffRole) => r === 'platform_super_admin',
  readTenants: (r: StaffRole) => r !== 'national_admin',
  manageTenants: (r: StaffRole) => r === 'platform_super_admin',
  commercial: (r: StaffRole) => r === 'commercial_admin',
  /** The partner registry and certifications (M15): super administrators keep them; every staff role reads them. */
  managePartners: (r: StaffRole) => r === 'platform_super_admin',
  /** The approval matrix and the named approvers (M18): super administrators name them; commercial administrators read them. */
  readApprovers: (r: StaffRole) => r === 'platform_super_admin' || r === 'commercial_admin',
};
