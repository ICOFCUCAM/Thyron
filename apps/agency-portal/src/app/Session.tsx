import type { ApiClient, Auth } from '@thyron/web-core';
import { environmentLocale, type EnvironmentLocale } from '../lib/locale.js';
import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { collect, perWorkspace } from '../lib/collect.js';
import { allows, type GuardedOperation } from '../lib/roles.js';
import { useSignal } from './signal.js';
import type { LanguagePack, Me, Organisation, Workspace } from './types.js';
import { workspaceStore } from './workspace-store.js';

/** At most this many workspaces are read for the header and the screens that work across workspaces. */
export const WORKSPACE_CAP = 500;
/** Roles are read workspace by workspace (GET /identity/me with X-Workspace-Id) for at most this many. */
const ROLE_LOOKUP_CAP = 100;

export interface SessionData {
  me: Me;
  /** The caller's tenant-level roles (none when the caller holds workspace roles only). */
  tenantRoles: string[];
  workspaces: Workspace[];
  workspacesTruncated: boolean;
  /** Null when the caller's roles do not read organisations. */
  organisations: Organisation[] | null;
  /** The caller's roles in each workspace, as the API reports them for that workspace. */
  rolesByWorkspace: Record<string, string[]>;
  /** Enabled module codes (tenant-wide or per workspace); null when the caller cannot read entitlements. */
  modules: { tenant: string[]; byWorkspace: Record<string, string[]> } | null;
  languagePacks: LanguagePack[];
  /** The national environment's languages, time zones and currency (GET /organisation/locale); null if they cannot be read. */
  environment: EnvironmentLocale | null;
}

/** Reads what the shell needs once the caller is signed in. */
export async function loadSession(api: ApiClient): Promise<SessionData> {
  const me = await api.get('/identity/me', { workspaceId: null });
  const tenantRoles = me.scope === 'tenant' ? me.roles : [];
  const [ws, packs] = await Promise.all([
    collect(api.paginate('/workspaces', { query: { limit: 200 } }), WORKSPACE_CAP),
    collect(api.paginate('/global/language-packs', { query: { limit: 200 } }), 500).catch(() => ({ items: [], truncated: false })),
  ]);
  const environment = await api.get('/organisation/locale', { workspaceId: null }).then(environmentLocale, () => null);
  const workspaces = ws.items;
  const organisations = allows('listOrganisations', tenantRoles)
    ? (await collect(api.paginate('/organisations', { query: { limit: 200 } }), 1000)).items
    : null;
  const rolesByWorkspace: Record<string, string[]> = {};
  if (me.scope === 'workspace' && me.workspace_id) rolesByWorkspace[me.workspace_id] = me.roles;
  const lookups = await perWorkspace(workspaces.slice(0, ROLE_LOOKUP_CAP).filter((w) => !(w.id in rolesByWorkspace)),
    (w) => api.get('/identity/me', { workspaceId: w.id }));
  for (const r of lookups) rolesByWorkspace[r.workspace.id] = r.value ? r.value.roles.filter((role) => !tenantRoles.includes(role)) : [];
  let modules: SessionData['modules'] = null;
  const canReadEntitlements = allows('listModuleEntitlements', [...tenantRoles, ...Object.values(rolesByWorkspace).flat()]);
  if (canReadEntitlements) {
    try {
      const ents = (await collect(api.paginate('/commercial/entitlements', { query: { limit: 200 } }), 2000)).items.filter((e) => e.enabled);
      const byWorkspace: Record<string, string[]> = {};
      for (const e of ents) if (e.workspace_id) (byWorkspace[e.workspace_id] ??= []).push(e.module_code);
      modules = { tenant: ents.filter((e) => !e.workspace_id).map((e) => e.module_code), byWorkspace };
    } catch {
      modules = null;
    }
  }
  return { me, tenantRoles, workspaces, workspacesTruncated: ws.truncated, organisations, rolesByWorkspace, modules, languagePacks: packs.items, environment };
}

export interface Session extends SessionData {
  api: ApiClient;
  auth: Auth;
  /** The workspace chosen in the header; null for every workspace. */
  workspaceId: string | null;
  setWorkspaceId: (id: string | null) => void;
  /** The caller's roles in a workspace (tenant roles included). */
  rolesIn: (workspaceId: string | null) => string[];
  /** Every role the caller holds anywhere in the tenant. */
  allRoles: string[];
  /** The workspaces (within the header's choice) in which the caller's roles allow the operation. */
  workspacesFor: (op: GuardedOperation) => Workspace[];
  /** Whether the operation is allowed somewhere (tenant-wide or in some workspace). */
  can: (op: GuardedOperation) => boolean;
  /** False only when the entitlements are known and the module is off everywhere. */
  moduleAvailable: (code: string) => boolean;
  workspaceName: (id: string | null | undefined) => string;
  organisationName: (id: string | null | undefined) => string;
  reload: () => void;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ api, auth, data, reload, children }: { api: ApiClient; auth: Auth; data: SessionData; reload: () => void; children: ReactNode }) {
  const workspaceId = useSignal(workspaceStore);
  const setWorkspaceId = useCallback((id: string | null) => workspaceStore.set(id), []);
  const value = useMemo<Session>(() => {
    const rolesIn = (id: string | null) => (id ? [...data.tenantRoles, ...(data.rolesByWorkspace[id] ?? [])] : [...data.tenantRoles]);
    const allRoles = [...new Set([...data.tenantRoles, ...Object.values(data.rolesByWorkspace).flat()])];
    const inScope = workspaceId ? data.workspaces.filter((w) => w.id === workspaceId) : data.workspaces;
    const wsById = new Map(data.workspaces.map((w) => [w.id, w]));
    const orgById = new Map((data.organisations ?? []).map((o) => [o.id, o]));
    return {
      ...data, api, auth, workspaceId, setWorkspaceId, rolesIn, allRoles, reload,
      workspacesFor: (op) => inScope.filter((w) => allows(op, rolesIn(w.id))),
      can: (op) => allows(op, allRoles),
      moduleAvailable: (code) => !data.modules || data.modules.tenant.includes(code) || Object.values(data.modules.byWorkspace).some((m) => m.includes(code)),
      workspaceName: (id) => (id ? wsById.get(id)?.name ?? id : ''),
      organisationName: (id) => (id ? orgById.get(id)?.legal_name ?? id : ''),
    };
  }, [data, api, auth, workspaceId, setWorkspaceId, reload]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession needs a <SessionProvider> above it');
  return s;
}
