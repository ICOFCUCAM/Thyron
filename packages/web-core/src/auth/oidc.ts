import * as oauth from 'oauth4webapi';
import { isLoopbackHttp, type RuntimeConfig } from '../config/runtime-config.js';

/** Authentication methods (RFC 8176 `amr`) that count as multi-factor by default (the API decides from its own configuration, OIDC_MFA_AMR_VALUES). */
const MFA_AMR = new Set(['mfa', 'otp', 'hwk', 'swk', 'sc', 'fpt', 'face', 'iris', 'retina', 'vbm']);
/** One record per sign-in in progress, named by its `state`, so two tabs (or an installed app and a tab) never overwrite each other's. */
const PENDING_PREFIX = 'thyron.oidc.pending.';
/** The single record of earlier versions; removed when seen. */
const LEGACY_PENDING_KEY = 'thyron.oidc.pending';
const PENDING_MAX_AGE_MS = 10 * 60_000;
/**
 * Session restore (M18): a marker that this browsing context has signed in,
 * so that a reload asks the identity provider again without showing it
 * (`prompt=none`). It holds no token and nothing secret: when it last signed
 * in and when a restore was last tried (the loop guard).
 */
export const SESSION_MARKER_KEY = 'thyron.session.active';
const RESTORE_RETRY_MS = 60_000;
/** Answers to `prompt=none` that mean the person has to sign in themselves (OIDC Core §3.1.2.6). */
const INTERACTION_NEEDED = new Set(['login_required', 'interaction_required', 'consent_required', 'account_selection_required']);
const MIN_RENEW_LEAD_MS = 60_000;

export type AuthStatus = 'initial' | 'signed_out' | 'redirecting' | 'completing' | 'signed_in' | 'renewing' | 'error';

export interface AuthUser {
  subject: string;
  name: string | null;
  email: string | null;
  /** The ID token says the sign-in used more than one factor. The API decides from the access token. */
  mfa: boolean;
}

export interface AuthError {
  /** A stable code: `auth.callback_invalid`, `auth.provider_error`, `auth.renewal_failed`, `auth.discovery_failed`. */
  code: string;
  /** The identity provider's `error` value, when it sent one. */
  providerError?: string;
}

export interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  /** When the access token expires (epoch milliseconds). */
  expiresAt: number | null;
  error: AuthError | null;
  /** Why the session ended, when it did not end by signing out. */
  endedBecause: 'expired' | 'renewal_failed' | null;
}

/** Short-lived storage for the PKCE verifier, state and nonce across the redirect; never tokens. */
export type TransientStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & Partial<Pick<Storage, 'key' | 'length'>>;

export interface TransientStorageEnvironment {
  sessionStorage?: TransientStorage | null;
  localStorage?: TransientStorage | null;
  /** The application runs installed (`display-mode: standalone`, or iOS's `navigator.standalone`). */
  standalone: boolean;
}

/** Whether this page runs as an installed application (home-screen app on iOS, installed app on Android and desktops). */
export function isStandaloneDisplay(g: { matchMedia?: (q: string) => { matches: boolean }; navigator?: unknown } = globalThis as never): boolean {
  try {
    if (g.matchMedia?.('(display-mode: standalone)').matches || g.matchMedia?.('(display-mode: fullscreen)').matches) return true;
  } catch { /* no media queries: not installed */ }
  return (g.navigator as { standalone?: unknown } | undefined)?.standalone === true;
}

function usable(s: TransientStorage | null | undefined): s is TransientStorage {
  if (!s) return false;
  try {
    const probe = `${PENDING_PREFIX}probe`;
    s.setItem(probe, '1');
    s.removeItem(probe);
    return true;
  } catch {
    return false; // blocked, full or disabled (private browsing on older Safari throws on setItem)
  }
}

/**
 * Where the sign-in in progress is kept across the redirect (M16, device
 * testing). A browser tab uses sessionStorage: the record never leaves the
 * tab. An installed application uses localStorage of its own origin: on
 * iOS an app added to the home screen loses its sessionStorage whenever the
 * system ends and relaunches it, which can happen while the person is in
 * another app reading the one-time code, and the identity provider's answer
 * may then reach a new browsing context of the same app. The record holds no
 * token; it is single use, named by its state, and dropped after ten
 * minutes. If the preferred storage is unusable the other is used.
 */
export function chooseTransientStorage(env: TransientStorageEnvironment): TransientStorage | null {
  const order = env.standalone ? [env.localStorage, env.sessionStorage] : [env.sessionStorage, env.localStorage];
  return order.find(usable) ?? null;
}

function defaultTransientStorage(): TransientStorage | null {
  const read = (name: 'sessionStorage' | 'localStorage') => { try { return globalThis[name] ?? null; } catch { return null; } };
  return chooseTransientStorage({ sessionStorage: read('sessionStorage'), localStorage: read('localStorage'), standalone: isStandaloneDisplay() });
}

/** Holds nothing: without usable storage the callback finds no sign-in and says so (`auth.callback_invalid`). */
const NO_STORAGE: TransientStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };

export interface AuthDeps {
  fetch?: typeof fetch;
  /** Leaves the page for the identity provider. */
  navigate?: (url: string) => void;
  /** Replaces the current address without reloading (removes code and state after the callback). */
  replaceUrl?: (url: string) => void;
  transientStorage?: TransientStorage;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** The application's origin, for default redirect addresses. */
  origin?: string;
}

export interface SignInOptions {
  /** Path inside this application to return to; anything else is ignored. */
  returnTo?: string;
  /** `none` to restore a session from the identity provider without showing it, if it allows. */
  prompt?: 'none' | 'login' | 'consent' | 'select_account';
  /** Ask again with the multi-factor `acr_values` of the configuration (after `auth.mfa_required`). */
  stepUp?: boolean;
  /** Language for the identity provider's pages (`ui_locales`). */
  uiLocales?: string[];
  /**
   * An application-initiated action at the identity provider (M22): `webauthn-register` registers a passkey
   * (Keycloak's `kc_action`). Only the listed actions are sent.
   */
  action?: 'webauthn-register';
}

export interface InitialiseOptions {
  /**
   * Restore a session after a reload (default true): when this browsing
   * context had signed in, ask the identity provider again with
   * `prompt=none`. No token is kept across the reload; the provider's own
   * session decides. If it needs the person, they are signed out.
   */
  restore?: boolean;
}

export interface Auth {
  getState(): AuthState;
  subscribe(listener: (s: AuthState) => void): () => void;
  /** The access token for the API, or null. Renews first if it is about to expire. */
  getAccessToken(): Promise<string | null>;
  signIn(options?: SignInOptions): Promise<void>;
  /** Whether this address is the identity provider's answer to our request. */
  isCallback(url: string): boolean;
  /** Completes sign-in on the callback address; returns the path to go to. */
  completeSignIn(url: string): Promise<string>;
  /**
   * Call once when the application starts: completes sign-in on the callback
   * address (returning the path to go to), otherwise marks the state signed
   * out and returns null. Where this browsing context had signed in, it first
   * tries to restore the session silently (`prompt=none`): the page then
   * leaves for the identity provider (status `redirecting`) and comes back to
   * the same address, signed in or signed out.
   */
  initialise(url: string, options?: InitialiseOptions): Promise<string | null>;
  /** Renews the access token with the refresh token (single flight). */
  renew(): Promise<void>;
  signOut(): Promise<void>;
  dispose(): void;
}

interface Pending {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
  stepUp: boolean;
  created: number;
  /** A silent restore (`prompt=none`): an answer that needs the person signs out quietly. */
  silent?: true;
}

interface Tokens {
  accessToken: string;
  refreshToken: string | undefined;
  idToken: string | undefined;
  expiresAt: number;
}

/** A path inside this application, never another origin (no open redirect). */
export function safeReturnPath(p: unknown): string {
  if (typeof p !== 'string' || !p.startsWith('/') || p.startsWith('//') || p.includes('\\') || /[\u0000-\u001f]/.test(p)) return '/';
  return p;
}

function userFromClaims(claims: oauth.IDToken | undefined): AuthUser | null {
  if (!claims) return null;
  const amr = Array.isArray(claims.amr) ? claims.amr : [];
  return {
    subject: claims.sub,
    name: typeof claims.name === 'string' ? claims.name : null,
    email: typeof claims.email === 'string' && claims.email_verified === true ? claims.email : null,
    mfa: amr.some((m) => typeof m === 'string' && MFA_AMR.has(m)),
  };
}

/**
 * OIDC sign-in for a browser application: authorisation code flow with PKCE
 * (S256) as a public client, through oauth4webapi. Tokens are held in this
 * closure only, never in localStorage, sessionStorage or cookies. A reload
 * restores the session (M18, specification 08): `initialise` sees the
 * non-secret session marker and asks the identity provider again with
 * `prompt=none` in a top-level redirect, so the provider's own session (its
 * cookie, on its origin) decides, with a fresh PKCE verifier, state and
 * nonce. A provider that needs the person (`login_required` and the like)
 * signs them out quietly; a restore is not retried within a minute (no
 * loop). This works with any OIDC provider, needs no third-party cookies
 * (unlike a hidden iframe) and no backend-for-frontend to operate. The
 * access token is renewed with the refresh token before it expires.
 */
export function createAuth(config: RuntimeConfig, deps: AuthDeps = {}): Auth {
  const issuer = new URL(config.issuer);
  const client: oauth.Client = { client_id: config.clientId };
  const clientAuth = oauth.None();
  const origin = deps.origin ?? globalThis.location?.origin ?? '';
  const redirectUri = config.redirectUri ?? `${origin}/auth/callback`;
  const postLogoutRedirectUri = config.postLogoutRedirectUri ?? `${origin}/`;
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const navigate = deps.navigate ?? ((url) => { globalThis.location.assign(url); });
  const replaceUrl = deps.replaceUrl ?? ((url) => { globalThis.history?.replaceState(null, '', url); });
  let chosen: TransientStorage | undefined;
  const storage = (): TransientStorage => (chosen ??= deps.transientStorage ?? defaultTransientStorage() ?? NO_STORAGE);
  // A development sign-in provider on this machine (tools/dev-idp) answers over plain http, which the
  // runtime configuration accepts on loopback hosts only; oauth4webapi must be told so. Any other issuer uses https.
  const httpOptions = {
    ...(deps.fetch ? { [oauth.customFetch]: deps.fetch } : {}),
    ...(isLoopbackHttp(issuer) ? { [oauth.allowInsecureRequests]: true } : {}),
  };
  const scopes = ['openid', ...(config.scopes ?? ['profile', 'email', 'offline_access'])].filter((s, i, a) => a.indexOf(s) === i);

  let as: oauth.AuthorizationServer | undefined;
  let tokens: Tokens | null = null;
  let renewTimer: unknown = null;
  let renewing: Promise<void> | null = null;
  let state: AuthState = { status: 'initial', user: null, expiresAt: null, error: null, endedBecause: null };
  const listeners = new Set<(s: AuthState) => void>();

  function set(next: Partial<AuthState>): void {
    state = { ...state, ...next };
    for (const l of listeners) l(state);
  }

  async function server(): Promise<oauth.AuthorizationServer> {
    if (as) return as;
    try {
      as = await oauth.processDiscoveryResponse(issuer, await oauth.discoveryRequest(issuer, { ...httpOptions, algorithm: 'oidc' }));
    } catch (e) {
      set({ status: 'error', error: { code: 'auth.discovery_failed' } });
      throw e;
    }
    return as;
  }

  function audienceParams(params: URLSearchParams): void {
    if (!config.audience) return;
    // RFC 8707 resource indicator when the audience is a URI; otherwise the common `audience` parameter.
    if (/^[a-z][a-z0-9+.-]*:/i.test(config.audience)) params.set('resource', config.audience);
    else params.set('audience', config.audience);
  }

  function clearTokens(): void {
    tokens = null;
    if (renewTimer !== null) clearTimer(renewTimer);
    renewTimer = null;
  }

  interface Marker { since: number; attempt?: number }
  function readMarker(): Marker | null {
    try {
      const m = JSON.parse(storage().getItem(SESSION_MARKER_KEY) ?? 'null') as Marker | null;
      return m && typeof m.since === 'number' ? m : null;
    } catch {
      return null;
    }
  }
  function writeMarker(m: Marker): void {
    try { storage().setItem(SESSION_MARKER_KEY, JSON.stringify(m)); } catch { /* storage full or blocked: no restore */ }
  }
  function clearMarker(): void {
    try { storage().removeItem(SESSION_MARKER_KEY); } catch { /* nothing to clear */ }
  }

  function accept(res: oauth.TokenEndpointResponse, keepUser: AuthUser | null): void {
    const lifetime = (res.expires_in ?? 300) * 1000;
    tokens = {
      accessToken: res.access_token,
      refreshToken: res.refresh_token ?? tokens?.refreshToken,
      idToken: res.id_token ?? tokens?.idToken,
      expiresAt: now() + lifetime,
    };
    const user = userFromClaims(oauth.getValidatedIdTokenClaims(res)) ?? keepUser;
    if (renewTimer !== null) clearTimer(renewTimer);
    renewTimer = null;
    if (tokens.refreshToken) {
      const lead = Math.max(MIN_RENEW_LEAD_MS, lifetime * 0.1);
      renewTimer = setTimer(() => { renewTimer = null; void renew().catch(() => undefined); }, Math.max(0, lifetime - lead));
    } else {
      // Without a refresh token the session ends with the access token; the application signs in again.
      renewTimer = setTimer(() => { renewTimer = null; clearTokens(); set({ status: 'signed_out', user: null, expiresAt: null, endedBecause: 'expired' }); }, lifetime);
    }
    writeMarker({ since: now() });
    set({ status: 'signed_in', user, expiresAt: tokens.expiresAt, error: null, endedBecause: null });
  }

  async function signIn(options: SignInOptions = {}, silent = false): Promise<void> {
    const a = await server();
    const pending: Pending = {
      state: oauth.generateRandomState(),
      nonce: oauth.generateRandomNonce(),
      verifier: oauth.generateRandomCodeVerifier(),
      returnTo: safeReturnPath(options.returnTo),
      stepUp: options.stepUp === true,
      created: now(),
      ...(silent ? { silent: true as const } : {}),
    };
    if (!a.authorization_endpoint) throw new Error('The identity provider has no authorization_endpoint');
    const url = new URL(a.authorization_endpoint);
    const p = url.searchParams;
    p.set('client_id', config.clientId);
    p.set('redirect_uri', redirectUri);
    p.set('response_type', 'code');
    p.set('scope', scopes.join(' '));
    p.set('state', pending.state);
    p.set('nonce', pending.nonce);
    p.set('code_challenge', await oauth.calculatePKCECodeChallenge(pending.verifier));
    p.set('code_challenge_method', 'S256');
    audienceParams(p);
    if (options.prompt) p.set('prompt', options.prompt);
    if (options.uiLocales?.length) p.set('ui_locales', options.uiLocales.join(' '));
    if (options.action === 'webauthn-register') p.set('kc_action', options.action);
    if (pending.stepUp) {
      if (config.mfaAcrValues) p.set('acr_values', config.mfaAcrValues);
      p.set('prompt', 'login');
    }
    sweepPending();
    storage().setItem(PENDING_PREFIX + pending.state, JSON.stringify(pending));
    set({ status: 'redirecting', error: null });
    navigate(url.href);
  }

  function isCallback(href: string): boolean {
    const u = new URL(href, origin || undefined);
    const r = new URL(redirectUri);
    return u.origin === r.origin && u.pathname === r.pathname && u.searchParams.has('state') && (u.searchParams.has('code') || u.searchParams.has('error'));
  }

  function parsePending(raw: string | null): Pending | null {
    if (!raw) return null;
    try {
      const p = JSON.parse(raw) as Pending;
      if (typeof p.state !== 'string' || typeof p.verifier !== 'string' || typeof p.nonce !== 'string' || typeof p.created !== 'number') return null;
      if (now() - p.created > PENDING_MAX_AGE_MS) return null;
      return p;
    } catch {
      return null;
    }
  }

  /** Drops sign-ins abandoned more than ten minutes ago (where the storage can list its keys). */
  function sweepPending(): void {
    const s = storage();
    s.removeItem(LEGACY_PENDING_KEY);
    if (typeof s.key !== 'function' || typeof s.length !== 'number') return;
    const keys: string[] = [];
    for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k?.startsWith(PENDING_PREFIX)) keys.push(k); }
    for (const k of keys) if (!parsePending(s.getItem(k))) s.removeItem(k);
  }

  /** The sign-in this answer belongs to, by its state; single use, whatever happens next. */
  function readPending(state: string | null): Pending | null {
    const s = storage();
    s.removeItem(LEGACY_PENDING_KEY);
    if (!state || state.length > 200) return null;
    const raw = s.getItem(PENDING_PREFIX + state);
    s.removeItem(PENDING_PREFIX + state);
    const p = parsePending(raw);
    return p && p.state === state ? p : null;
  }

  async function completeSignIn(href: string): Promise<string> {
    const a = await server();
    const url = new URL(href, origin || undefined);
    const pending = readPending(url.searchParams.get('state'));
    replaceUrl(url.pathname === new URL(redirectUri).pathname ? '/' : url.pathname); // code and state leave the address bar
    if (!pending) {
      set({ status: 'error', error: { code: 'auth.callback_invalid' } });
      throw new Error('No sign-in in progress, or it is too old');
    }
    set({ status: 'completing' });
    let params: URLSearchParams;
    try {
      params = oauth.validateAuthResponse(a, client, url.searchParams, pending.state);
    } catch (e) {
      const providerError = e instanceof oauth.AuthorizationResponseError ? e.error : undefined;
      if (pending.silent && providerError && INTERACTION_NEEDED.has(providerError)) {
        // The restore needs the person: signed out, quietly, on the page they were on.
        clearMarker();
        set({ status: 'signed_out', user: null, expiresAt: null, error: null, endedBecause: null });
        return pending.returnTo;
      }
      if (providerError === 'login_required') clearMarker();
      set({ status: providerError === 'login_required' ? 'signed_out' : 'error', error: providerError ? { code: 'auth.provider_error', providerError } : { code: 'auth.callback_invalid' } });
      throw e;
    }
    try {
      const res = await oauth.authorizationCodeGrantRequest(a, client, clientAuth, params, redirectUri, pending.verifier, httpOptions);
      const result = await oauth.processAuthorizationCodeResponse(a, client, res, { expectedNonce: pending.nonce, requireIdToken: true });
      accept(result, null);
    } catch (e) {
      clearTokens();
      const providerError = e instanceof oauth.ResponseBodyError ? e.error : undefined;
      set({ status: 'error', user: null, expiresAt: null, error: providerError ? { code: 'auth.provider_error', providerError } : { code: 'auth.callback_invalid' } });
      throw e;
    }
    return pending.returnTo;
  }

  function renew(): Promise<void> {
    if (renewing) return renewing;
    renewing = (async () => {
      const refresh = tokens?.refreshToken;
      if (!refresh) {
        clearTokens();
        set({ status: 'signed_out', user: null, expiresAt: null, endedBecause: 'expired' });
        return;
      }
      set({ status: 'renewing' });
      try {
        const a = await server();
        const params = new URLSearchParams();
        audienceParams(params);
        const res = await oauth.refreshTokenGrantRequest(a, client, clientAuth, refresh, { ...httpOptions, additionalParameters: params });
        accept(await oauth.processRefreshTokenResponse(a, client, res), state.user);
      } catch {
        clearTokens();
        set({ status: 'signed_out', user: null, expiresAt: null, error: { code: 'auth.renewal_failed' }, endedBecause: 'renewal_failed' });
      }
    })().finally(() => { renewing = null; });
    return renewing;
  }

  async function getAccessToken(): Promise<string | null> {
    if (renewing) await renewing;
    if (!tokens) return null;
    if (tokens.expiresAt - now() < 5_000) {
      if (!tokens.refreshToken) return null;
      await renew();
    }
    return tokens?.accessToken ?? null;
  }

  async function signOut(): Promise<void> {
    const ended = tokens;
    clearTokens();
    clearMarker();
    set({ status: 'signed_out', user: null, expiresAt: null, error: null, endedBecause: null });
    let a: oauth.AuthorizationServer | undefined;
    try { a = await server(); } catch { return; }
    if (ended?.refreshToken && a.revocation_endpoint) {
      try {
        await oauth.processRevocationResponse(await oauth.revocationRequest(a, client, clientAuth, ended.refreshToken, httpOptions));
      } catch { /* best effort: the token is gone from memory either way */ }
    }
    if (a.end_session_endpoint) {
      const u = new URL(a.end_session_endpoint);
      u.searchParams.set('client_id', config.clientId);
      u.searchParams.set('post_logout_redirect_uri', postLogoutRedirectUri);
      if (ended?.idToken) u.searchParams.set('id_token_hint', ended.idToken);
      navigate(u.href);
    }
  }

  return {
    getState: () => state,
    subscribe(l) { listeners.add(l); return () => { listeners.delete(l); }; },
    getAccessToken,
    signIn,
    isCallback,
    completeSignIn,
    async initialise(href, options = {}) {
      if (isCallback(href)) return completeSignIn(href);
      const marker = options.restore === false ? null : readMarker();
      if (marker && state.status === 'initial' && !(marker.attempt !== undefined && now() - marker.attempt < RESTORE_RETRY_MS)) {
        const u = new URL(href, origin || undefined);
        writeMarker({ ...marker, attempt: now() });
        try {
          await signIn({ prompt: 'none', returnTo: u.pathname + u.search }, true);
          return null;
        } catch {
          // Discovery failed: fall back to the sign-in page, which says so.
        }
      }
      if (state.status === 'initial') set({ status: 'signed_out' });
      return null;
    },
    renew,
    signOut,
    dispose() { clearTokens(); listeners.clear(); },
  };
}
