import { OPERATION_RULES, type OperationId } from '../generated/operation-rules.js';

/**
 * Whether the signed-in member may use an operation, as far as the browser
 * can tell: from the roles the API reported (GET /identity/me) and, when the
 * API reported them, the tenant's enabled modules. It only decides what to
 * show; the API enforces both and a refusal is shown as its problem.
 */
export type Access = 'allowed' | 'role_missing' | 'module_off';

export function accessTo(op: OperationId, roles: readonly string[], modules: ReadonlySet<string> | null): Access {
  const rule = OPERATION_RULES[op];
  const allowed: readonly string[] = rule.roles;
  const byRole = allowed.includes('any_authenticated') || allowed.some((r) => roles.includes(r));
  if (!byRole) return 'role_missing';
  if (rule.module && modules && !modules.has(rule.module)) return 'module_off';
  return 'allowed';
}

/** The module an operation needs, if any. */
export function moduleOf(op: OperationId): string | null {
  return OPERATION_RULES[op].module;
}
