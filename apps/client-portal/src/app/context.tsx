import { createContext, useContext, useSyncExternalStore } from 'react';
import type { Runtime, Store } from './runtime.js';

export const RuntimeContext = createContext<Runtime | null>(null);

/** The runtime of the application: configuration, sign-in, API client and the stores outside React. */
export function useRuntime(): Runtime {
  const r = useContext(RuntimeContext);
  if (!r) throw new Error('useRuntime needs a <RuntimeContext.Provider> above it');
  return r;
}

export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
