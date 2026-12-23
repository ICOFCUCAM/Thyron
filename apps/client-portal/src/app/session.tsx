import { type ApiClient } from '@thyron/web-core';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { OperationId } from '../generated/operation-rules.js';
import { collect } from '../lib/async.js';
import { accessTo, type Access } from '../lib/permissions.js';
import type { Me, Workspace } from '../lib/types.js';
import { useRuntime, useStore } from './context.js';

export interface Session {
  api: ApiClient;
  me: Me;
  workspaces: readonly Workspace[];
  workspaceId: string | null;
  workspace: Workspace | null;
  switchWorkspace: (id: string) => void;
  /** Ask the API again who the member is (after accepting an invitation, say). */
  reload: () => void;
  /** Modules the tenant has enabled, when the API told this member (else null: the API decides on each call). */
  modules: ReadonlySet<string> | null;
  access: (op: OperationId) => Access;
  can: (op: OperationId) => boolean;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession needs <SessionProvider>');
  return s;
}

type Loaded = { me: Me; workspaces: Workspace[]; modules: ReadonlySet<string> | null };

/**
 * Who the member is in the current workspace, as the API sees it
 * (GET /identity/me), the workspaces they can switch between
 * (GET /workspaces) and, where they may read them, the tenant's enabled
 * modules (GET /commercial/entitlements). Switching workspace asks again.
 */
export function SessionProvider({ children, loading, failed }: { children: ReactNode; loading: ReactNode; failed: (error: unknown, retry: () => void) => ReactNode }) {
  const { api, workspace } = useRuntime();
  const workspaceId = useStore(workspace);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    setError(null);
    (async () => {
      let me = await api.get('/identity/me', { signal: ctl.signal });
      const workspaces = await collect(api.paginate('/workspaces', { signal: ctl.signal }));
      if (!workspace.get()) {
        // A tenant-level member has no workspace of their own: work in the first one they can see.
        const chosen = me.workspace_id ?? workspaces.find((w) => w.status === 'active')?.id ?? null;
        if (chosen) {
          workspace.set(chosen);
          if (!me.workspace_id) me = await api.get('/identity/me', { signal: ctl.signal });
        }
      }
      let modules: ReadonlySet<string> | null = null;
      if (accessTo('listModuleEntitlements', me.roles, null) === 'allowed') {
        try {
          const rows = await collect(api.paginate('/commercial/entitlements', { signal: ctl.signal }));
          modules = new Set(rows.filter((r) => r.enabled && r.usable_here !== false && (!r.workspace_id || r.workspace_id === workspace.get())).map((r) => r.module_code));
        } catch { modules = null; }
      }
      if (!ctl.signal.aborted) setLoaded({ me, workspaces, modules });
    })().catch((e: unknown) => { if (!ctl.signal.aborted) setError(e); });
    return () => ctl.abort();
  }, [api, workspace, workspaceId, nonce]);

  const switchWorkspace = useCallback((id: string) => { setLoaded(null); workspace.set(id); }, [workspace]);
  const reload = useCallback(() => { setLoaded(null); setNonce((n) => n + 1); }, []);
  const value = useMemo<Session | null>(() => {
    if (!loaded) return null;
    const { me, workspaces, modules } = loaded;
    const access = (op: OperationId) => accessTo(op, me.roles, modules);
    return {
      api, me, workspaces, modules, workspaceId: me.workspace_id ?? workspaceId,
      workspace: workspaces.find((w) => w.id === (me.workspace_id ?? workspaceId)) ?? null,
      switchWorkspace, reload, access, can: (op) => access(op) === 'allowed',
    };
  }, [loaded, api, workspaceId, switchWorkspace, reload]);

  if (error) return <>{failed(error, () => setNonce((n) => n + 1))}</>;
  if (!value) return <>{loading}</>;
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
