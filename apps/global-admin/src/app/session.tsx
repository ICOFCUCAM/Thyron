import type { ApiClient } from '@thyron/web-core';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { StaffRole } from './access.js';

export interface Session {
  api: ApiClient;
  role: StaffRole;
  /**
   * The signed-in person's staff account id (global.platform_operators), once
   * the console has seen it on a record this person created in this session
   * (for example the `created_by` of a profile they drafted). Null until then:
   * the contract has no route that says who the signed-in staff member is.
   */
  operatorId: string | null;
  rememberOperator(id: string | null | undefined): void;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ api, role, children }: { api: ApiClient; role: StaffRole; children: ReactNode }) {
  const [operatorId, setOperatorId] = useState<string | null>(null);
  const rememberOperator = useCallback((id: string | null | undefined) => { if (id) setOperatorId(id); }, []);
  const value = useMemo(() => ({ api, role, operatorId, rememberOperator }), [api, role, operatorId, rememberOperator]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession needs a <SessionProvider> above it');
  return s;
}
