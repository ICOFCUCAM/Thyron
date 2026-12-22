import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuth, loadRuntimeConfig, parseRuntimeConfig, safeReturnPath, type AuthDeps, type RuntimeConfig } from '../src/index.js';

const ISSUER = 'https://id.example.test';
const ORIGIN = 'https://app.example.test';
const config: RuntimeConfig = { issuer: ISSUER, clientId: 'portal', apiBaseUrl: 'https://api.example.test/api/v1', audience: 'https://api.example.test', mfaAcrValues: 'mfa' };

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

function idToken(claims: Record<string, unknown>): string {
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: ISSUER, aud: 'portal', sub: 'user-1', iat: now, exp: now + 600, ...claims })}.c2lnbmF0dXJl`;
}

class MemoryStorage {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

interface Idp {
  deps: AuthDeps;
  storage: MemoryStorage;
  navigated: string[];
  replaced: string[];
  tokenRequests: URLSearchParams[];
  revoked: string[];
  nextToken: () => Record<string, unknown> | Response;
  nonce: () => string;
}

function fakeIdp(): Idp {
  const storage = new MemoryStorage();
  const idp: Idp = {
    storage, navigated: [], replaced: [], tokenRequests: [], revoked: [],
    nonce: () => new URL(idp.navigated.at(-1)!).searchParams.get('nonce')!,
    nextToken: () => ({ access_token: 'at-1', token_type: 'Bearer', expires_in: 600, refresh_token: 'rt-1', id_token: idToken({ nonce: idp.nonce(), name: 'Amina', amr: ['pwd', 'otp'], email: 'a@example.test', email_verified: true }) }),
    deps: {} as AuthDeps,
  };
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.pathname === '/.well-known/openid-configuration') {
      return json({
        issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, revocation_endpoint: `${ISSUER}/revoke`,
        end_session_endpoint: `${ISSUER}/logout`, jwks_uri: `${ISSUER}/jwks`, code_challenge_methods_supported: ['S256'],
      });
    }
    const body = new URLSearchParams(init?.body instanceof URLSearchParams ? init.body : String(init?.body ?? ''));
    if (url.pathname === '/token') {
      idp.tokenRequests.push(body);
      const t = idp.nextToken();
      return t instanceof Response ? t : json(t);
    }
    if (url.pathname === '/revoke') { idp.revoked.push(body.get('token')!); return new Response(null, { status: 200 }); }
    return new Response('not found', { status: 404 });
  });
  idp.deps = {
    fetch: fetch as unknown as typeof globalThis.fetch,
    navigate: (u) => idp.navigated.push(u),
    replaceUrl: (u) => idp.replaced.push(u),
    transientStorage: storage,
    origin: ORIGIN,
  };
  return idp;
}

async function signedIn(idp: Idp, deps: Partial<AuthDeps> = {}) {
  const auth = createAuth(config, { ...idp.deps, ...deps });
  await auth.signIn({ returnTo: '/content?tab=drafts' });
  const state = new URL(idp.navigated[0]!).searchParams.get('state')!;
  const back = await auth.completeSignIn(`${ORIGIN}/auth/callback?code=abc&state=${state}&iss=${encodeURIComponent(ISSUER)}`);
  return { auth, back };
}

describe('runtime configuration', () => {
  it('is loaded from /config.json by default', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify(config), { headers: { 'Content-Type': 'application/json' } }));
    await expect(loadRuntimeConfig(undefined, f as unknown as typeof fetch)).resolves.toMatchObject({ clientId: 'portal' });
    expect(f).toHaveBeenCalledWith('/config.json', expect.anything());
  });

  it('accepts a valid configuration and refuses secrets, http and missing fields', () => {
    expect(parseRuntimeConfig({ ...config, scopes: ['profile'] })).toMatchObject({ issuer: ISSUER, scopes: ['profile'] });
    expect(parseRuntimeConfig({ issuer: 'http://localhost:8080/realms/dev', clientId: 'x', apiBaseUrl: 'http://127.0.0.1:3000/api/v1' }).issuer).toContain('localhost');
    expect(() => parseRuntimeConfig({ issuer: 'http://id.example.test', clientId: '', apiBaseUrl: 'nope', clientSecret: 's' }))
      .toThrow(/issuer must use https.*apiBaseUrl is not a URL.*clientId is required.*clientSecret must not be/);
  });
});

describe('a development sign-in provider on this machine', () => {
  it('may answer over plain http on a loopback host (tools/dev-idp); discovery then works', async () => {
    const local = 'http://127.0.0.1:38085';
    const fetch = vi.fn(async () => new Response(JSON.stringify({ issuer: local, authorization_endpoint: `${local}/authorize`, token_endpoint: `${local}/token`, jwks_uri: `${local}/jwks` }),
      { headers: { 'Content-Type': 'application/json' } }));
    const navigated: string[] = [];
    const auth = createAuth({ ...config, issuer: local }, { fetch: fetch as unknown as typeof globalThis.fetch, navigate: (u) => navigated.push(u), transientStorage: new MemoryStorage(), origin: 'http://127.0.0.1:41661' });
    await auth.signIn();
    expect(new URL(navigated[0]!).origin).toBe(local);
  });

  it('is refused over http anywhere else', async () => {
    const remote = 'http://id.example.test';
    const fetch = vi.fn(async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } }));
    const auth = createAuth({ ...config, issuer: remote }, { fetch: fetch as unknown as typeof globalThis.fetch, navigate: () => {}, transientStorage: new MemoryStorage(), origin: ORIGIN });
    await expect(auth.signIn()).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('sign-in with PKCE', () => {
  let idp: Idp;
  beforeEach(() => { idp = fakeIdp(); });

  it('sends the authorisation request with S256 PKCE, state, nonce and the audience', async () => {
    const auth = createAuth(config, idp.deps);
    await auth.signIn({ uiLocales: ['ar', 'fr'] });
    const u = new URL(idp.navigated[0]!);
    expect(u.origin + u.pathname).toBe(`${ISSUER}/authorize`);
    const p = u.searchParams;
    expect(p.get('response_type')).toBe('code');
    expect(p.get('client_id')).toBe('portal');
    expect(p.get('redirect_uri')).toBe(`${ORIGIN}/auth/callback`);
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.get('scope')!.split(' ')).toContain('openid');
    expect(p.get('resource')).toBe('https://api.example.test');
    expect(p.get('ui_locales')).toBe('ar fr');
    expect(p.get('state')).toBeTruthy();
    // The verifier is kept only for the redirect, in transient storage, and is not in the address.
    const pending = JSON.parse(idp.storage.getItem('thyron.oidc.pending')!);
    expect(u.href).not.toContain(pending.verifier);
    expect(auth.getState().status).toBe('redirecting');
  });

  it('step-up asks for the multi-factor acr values and a fresh login', async () => {
    const auth = createAuth(config, idp.deps);
    await auth.signIn({ stepUp: true });
    const p = new URL(idp.navigated[0]!).searchParams;
    expect(p.get('acr_values')).toBe('mfa');
    expect(p.get('prompt')).toBe('login');
  });

  it('completes on the callback: exchanges the code with the verifier, keeps tokens in memory only, returns to the path', async () => {
    const localSet = vi.fn();
    vi.stubGlobal('localStorage', { setItem: localSet, getItem: () => null, removeItem: () => undefined });
    try {
      const { auth, back } = await signedIn(idp);
      expect(back).toBe('/content?tab=drafts');
      const req = idp.tokenRequests[0]!;
      expect(req.get('grant_type')).toBe('authorization_code');
      expect(req.get('code')).toBe('abc');
      expect(req.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
      expect(req.get('client_secret')).toBeNull();
      expect(await auth.getAccessToken()).toBe('at-1');
      expect(auth.getState()).toMatchObject({ status: 'signed_in', user: { subject: 'user-1', name: 'Amina', email: 'a@example.test', mfa: true } });
      expect(JSON.stringify(auth.getState())).not.toContain('at-1');
      expect(idp.storage.map.size).toBe(0);
      expect(localSet).not.toHaveBeenCalled();
      expect(idp.replaced).toEqual(['/']);
      expect(auth.isCallback(`${ORIGIN}/auth/callback?code=x&state=y`)).toBe(true);
      expect(auth.isCallback(`${ORIGIN}/content?code=x&state=y`)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses a callback whose state does not match, and a replayed callback', async () => {
    const auth = createAuth(config, idp.deps);
    await auth.signIn();
    await expect(auth.completeSignIn(`${ORIGIN}/auth/callback?code=abc&state=forged`)).rejects.toThrow();
    expect(auth.getState()).toMatchObject({ status: 'error', error: { code: 'auth.callback_invalid' } });
    await expect(auth.completeSignIn(`${ORIGIN}/auth/callback?code=abc&state=forged`)).rejects.toThrow(/No sign-in in progress/);
    expect(idp.tokenRequests).toHaveLength(0);
  });

  it('refuses an ID token with the wrong nonce', async () => {
    idp.nextToken = () => ({ access_token: 'at', token_type: 'Bearer', expires_in: 600, id_token: idToken({ nonce: 'other' }) });
    const auth = createAuth(config, idp.deps);
    await auth.signIn();
    const state = new URL(idp.navigated[0]!).searchParams.get('state')!;
    await expect(auth.completeSignIn(`${ORIGIN}/auth/callback?code=abc&state=${state}`)).rejects.toThrow();
    expect(await auth.getAccessToken()).toBeNull();
  });

  it('reports a provider error (login_required after a silent attempt) as signed out', async () => {
    const auth = createAuth(config, idp.deps);
    await auth.signIn({ prompt: 'none' });
    const state = new URL(idp.navigated[0]!).searchParams.get('state')!;
    await expect(auth.completeSignIn(`${ORIGIN}/auth/callback?error=login_required&state=${state}`)).rejects.toThrow();
    expect(auth.getState()).toMatchObject({ status: 'signed_out', error: { code: 'auth.provider_error', providerError: 'login_required' } });
  });

  it('never returns to another origin', () => {
    expect(safeReturnPath('/a/b?c')).toBe('/a/b?c');
    for (const bad of ['https://evil.example', '//evil.example', '/\\evil', 'javascript:alert(1)', 42]) expect(safeReturnPath(bad)).toBe('/');
  });

  it('initialise() completes on the callback and marks signed out otherwise', async () => {
    const auth = createAuth(config, idp.deps);
    expect(await auth.initialise(`${ORIGIN}/dashboard`)).toBeNull();
    expect(auth.getState().status).toBe('signed_out');
  });
});

describe('silent renewal and sign-out', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('renews with the refresh token before expiry and notifies subscribers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const idp = fakeIdp();
    const { auth } = await signedIn(idp);
    const seen: string[] = [];
    auth.subscribe((s) => seen.push(s.status));
    idp.nextToken = () => ({ access_token: 'at-2', token_type: 'Bearer', expires_in: 600, refresh_token: 'rt-2' });
    // 600 s lifetime, renewed 60 s before.
    await vi.advanceTimersByTimeAsync(539_000);
    expect(idp.tokenRequests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(idp.tokenRequests).toHaveLength(2);
    const r = idp.tokenRequests[1]!;
    expect(r.get('grant_type')).toBe('refresh_token');
    expect(r.get('refresh_token')).toBe('rt-1');
    expect(await auth.getAccessToken()).toBe('at-2');
    expect(seen).toEqual(['renewing', 'signed_in']);
    expect(auth.getState().user?.name).toBe('Amina'); // kept from the ID token of the sign-in
    auth.dispose();
  });

  it('concurrent renewals share one request; a failed renewal signs out', async () => {
    const idp = fakeIdp();
    const { auth } = await signedIn(idp);
    idp.nextToken = () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    await Promise.all([auth.renew(), auth.renew(), auth.renew()]);
    expect(idp.tokenRequests).toHaveLength(2);
    expect(auth.getState()).toMatchObject({ status: 'signed_out', endedBecause: 'renewal_failed', error: { code: 'auth.renewal_failed' } });
    expect(await auth.getAccessToken()).toBeNull();
  });

  it('without a refresh token the session ends at expiry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const idp = fakeIdp();
    idp.nextToken = () => ({ access_token: 'short', token_type: 'Bearer', expires_in: 120, id_token: idToken({ nonce: idp.nonce() }) });
    const { auth } = await signedIn(idp);
    expect(await auth.getAccessToken()).toBe('short');
    await vi.advanceTimersByTimeAsync(121_000);
    expect(auth.getState()).toMatchObject({ status: 'signed_out', endedBecause: 'expired' });
    expect(await auth.getAccessToken()).toBeNull();
  });

  it('sign-out forgets the tokens, revokes the refresh token and goes to the end-session endpoint', async () => {
    const idp = fakeIdp();
    const { auth } = await signedIn(idp);
    await auth.signOut();
    expect(await auth.getAccessToken()).toBeNull();
    expect(idp.revoked).toEqual(['rt-1']);
    const end = new URL(idp.navigated.at(-1)!);
    expect(end.origin + end.pathname).toBe(`${ISSUER}/logout`);
    expect(end.searchParams.get('post_logout_redirect_uri')).toBe(`${ORIGIN}/`);
    expect(end.searchParams.get('id_token_hint')).toBeTruthy();
    expect(auth.getState()).toMatchObject({ status: 'signed_out', user: null });
  });
});
