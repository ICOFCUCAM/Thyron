import { createApiClient, createAuth, type ApiClient, type ApiError, type Auth, type RuntimeConfig } from '@thyron/web-core';
import { createLiveFeed, type LiveFeed } from '../lib/live.js';

/** A tiny observable value, for state that lives outside React (the workspace the API client sends, a step-up request). */
export interface Store<T> {
  get(): T;
  set(v: T): void;
  subscribe(fn: () => void): () => void;
}

export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (v) => { if (v !== value) { value = v; for (const l of [...listeners]) l(); } },
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

export interface Runtime {
  config: RuntimeConfig;
  auth: Auth;
  api: ApiClient;
  /** The workspace sent as X-Workspace-Id. */
  workspace: Store<string | null>;
  /** Set when the API answered auth.mfa_required: the user must sign in again with a second factor. */
  stepUp: Store<ApiError | null>;
  /**
   * Opens a server-sent event stream of the API (GET, signed in, in the current workspace): the
   * response, or null when the API answered with anything other than an event stream, so the
   * caller falls back to asking again (M21: streamed AI drafts).
   */
  openStream: (path: string, signal: AbortSignal) => Promise<Response | null>;
  /** The live feed of intelligence changes (M21): one stream for the tab, opened by the screens that listen. */
  live: LiveFeed;
}

export function createRuntime(config: RuntimeConfig, deps: { fetch?: typeof fetch; auth?: Auth } = {}): Runtime {
  const auth = deps.auth ?? createAuth(config);
  const workspace = createStore<string | null>(null);
  const stepUp = createStore<ApiError | null>(null);
  const api = createApiClient({
    baseUrl: config.apiBaseUrl,
    getAccessToken: () => auth.getAccessToken(),
    onTokenExpired: () => auth.renew(),
    onMfaRequired: (e) => stepUp.set(e),
    getWorkspaceId: () => workspace.get(),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
  const fetchFn = deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const openStream = async (path: string, signal: AbortSignal): Promise<Response | null> => {
    const token = await auth.getAccessToken();
    const ws = workspace.get();
    try {
      const r = await fetchFn(`${config.apiBaseUrl}${path}`, { signal, headers: { Accept: 'text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(ws ? { 'X-Workspace-Id': ws } : {}) } });
      return r.ok && r.body && (r.headers.get('content-type') ?? '').startsWith('text/event-stream') ? r : null;
    } catch {
      return null;
    }
  };
  const live = createLiveFeed({
    baseUrl: config.apiBaseUrl, authorization: () => auth.getAccessToken(), onTokenExpired: () => auth.renew(), getWorkspaceId: () => workspace.get(),
    fetch: fetchFn,
  });
  // Another workspace, another stream: the server checks every event against the workspace sent.
  workspace.subscribe(() => live.restart());
  return { config, auth, api, workspace, stepUp, openStream, live };
}
