import type { Auth, AuthState } from '@thyron/web-core';
import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';

const AuthContext = createContext<Auth | null>(null);

/** Makes the sign-in store of @thyron/web-core available to the application. */
export function AuthProvider({ auth, children }: { auth: Auth; children: ReactNode }) {
  return <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>;
}

/** The sign-in store and its current state; re-renders when the state changes. Tokens are never part of the state. */
export function useAuth(): { auth: Auth; state: AuthState } {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('useAuth needs an <AuthProvider> above it');
  const state = useSyncExternalStore(auth.subscribe, auth.getState, auth.getState);
  return { auth, state };
}

/** The sign-in store, or null outside an AuthProvider (the shell offers sign-out only where there is a sign-in). */
export function useOptionalAuth(): Auth | null {
  return useContext(AuthContext);
}
