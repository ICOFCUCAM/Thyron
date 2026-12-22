import { collect, perWorkspace } from '../lib/collect.js';
import { allows, type GuardedOperation } from '../lib/roles.js';
import type { Session } from './Session.js';
import type { Workspace } from './types.js';

export interface AcrossResult<I> {
  items: I[];
  /** Workspaces whose part could not be read, with the API's answer. */
  failures: { workspace: Workspace; error: unknown }[];
  /** Workspaces left out because the caller's roles there do not allow the operation. */
  notPermitted: Workspace[];
  /** Some collection was longer than the cap and was cut. */
  truncated: boolean;
}

/** Per workspace at most this many items are read for the screens that work across workspaces. */
export const ITEM_CAP = 1000;

/**
 * Reads a workspace-scoped collection across the workspaces in the header's
 * choice. A tenant-level role that allows the operation reads the whole
 * tenant in one go (row-level security shows the tenant); otherwise each
 * workspace in which the caller's roles allow it is read with its own
 * X-Workspace-Id.
 */
export async function across<I extends { workspace_id?: string | null }>(
  s: Pick<Session, 'workspaces' | 'workspaceId' | 'tenantRoles' | 'rolesIn'>,
  op: GuardedOperation,
  read: (workspaceId: string | null) => AsyncIterable<I>,
): Promise<AcrossResult<I>> {
  const scope = s.workspaceId ? s.workspaces.filter((w) => w.id === s.workspaceId) : s.workspaces;
  if (allows(op, s.tenantRoles)) {
    const r = await collect(read(s.workspaceId), ITEM_CAP * Math.max(1, scope.length));
    const ids = new Set(scope.map((w) => w.id));
    return { items: r.items.filter((i) => !i.workspace_id || ids.has(i.workspace_id)), failures: [], notPermitted: [], truncated: r.truncated };
  }
  const permitted = scope.filter((w) => allows(op, s.rolesIn(w.id)));
  const results = await perWorkspace(permitted, (w) => collect(read(w.id), ITEM_CAP));
  const out: AcrossResult<I> = { items: [], failures: [], notPermitted: scope.filter((w) => !permitted.includes(w)), truncated: false };
  for (const r of results) {
    if (r.value) {
      out.items.push(...r.value.items.map((i) => ({ ...i, workspace_id: i.workspace_id ?? r.workspace.id })));
      out.truncated ||= r.value.truncated;
    } else {
      out.failures.push({ workspace: r.workspace, error: r.error });
    }
  }
  return out;
}
