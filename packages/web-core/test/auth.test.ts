import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseTransientStorage, createAuth, isStandaloneDisplay, loadRuntimeConfig, parseRuntimeConfig, safeReturnPath, type AuthDeps, type RuntimeConfig } from '../src/index.js';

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
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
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
    const pending = JSON.parse(idp.storage.getItem(`thyron.oidc.pending.${p.get('state')}`)!);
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
      expect([...idp.storage.map.keys()]).toEqual(['thyron.session.active']); // the sign-in record is gone; only the non-secret session marker stays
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

describe('sign-in from an installed application (M16, device testing)', () => {
  const blocked = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => undefined };

  it('a browser tab keeps the sign-in in sessionStorage; an installed app in its own localStorage; an unusable one is skipped', () => {
    const session = new MemoryStorage();
    const local = new MemoryStorage();
    expect(chooseTransientStorage({ sessionStorage: session, localStorage: local, standalone: false })).toBe(session);
    expect(chooseTransientStorage({ sessionStorage: session, localStorage: local, standalone: true })).toBe(local);
    expect(chooseTransientStorage({ sessionStorage: blocked, localStorage: local, standalone: false })).toBe(local);
    expect(chooseTransientStorage({ sessionStorage: session, localStorage: blocked, standalone: true })).toBe(session);
    expect(chooseTransientStorage({ sessionStorage: null, localStorage: blocked, standalone: true })).toBeNull();
    expect(session.map.size + local.map.size).toBe(0);
  });

  it('knows an installed application by its display mode, or iOS\'s navigator.standalone', () => {
    const mq = (standalone: boolean) => (q: string) => ({ matches: standalone && q === '(display-mode: standalone)' });
    expect(isStandaloneDisplay({ matchMedia: mq(true) })).toBe(true);
    expect(isStandaloneDisplay({ matchMedia: mq(false) })).toBe(false);
    expect(isStandaloneDisplay({ matchMedia: mq(false), navigator: { standalone: true } })).toBe(true);
    expect(isStandaloneDisplay({ navigator: {} })).toBe(false);
    expect(isStandaloneDisplay({ matchMedia: () => { throw new Error('no media queries'); } })).toBe(false);
  });

  it('completes when the answer reaches a new browsing context of the same app (the app was ended and relaunched)', async () => {
    const idp = fakeIdp();
    await createAuth(config, idp.deps).signIn({ returnTo: '/inbox' });
    const state = new URL(idp.navigated[0]!).searchParams.get('state')!;
    // A fresh instance, as after a relaunch: nothing in memory, the record in the app's storage.
    const relaunched = createAuth(config, idp.deps);
    expect(await relaunched.initialise(`${ORIGIN}/auth/callback?code=abc&state=${state}&iss=${encodeURIComponent(ISSUER)}`)).toBe('/inbox');
    expect(relaunched.getState().status).toBe('signed_in');
    expect([...idp.storage.map.keys()]).toEqual(['thyron.session.active']); // the sign-in record is gone; only the non-secret session marker stays
  });

  it('two sign-ins in progress (two tabs, or the app and a tab, sharing storage) do not overwrite each other', async () => {
    const idp = fakeIdp();
    const a = createAuth(config, idp.deps);
    const b = createAuth(config, idp.deps);
    await a.signIn({ returnTo: '/a' });
    const stateA = new URL(idp.navigated[0]!).searchParams.get('state')!;
    await b.signIn({ returnTo: '/b' });
    const stateB = new URL(idp.navigated[1]!).searchParams.get('state')!;
    expect(idp.storage.map.size).toBe(2);
    // The ID token's nonce follows the last request; answer b first, then a with its own nonce.
    expect(await b.completeSignIn(`${ORIGIN}/auth/callback?code=b&state=${stateB}&iss=${encodeURIComponent(ISSUER)}`)).toBe('/b');
    const nonceA = new URL(idp.navigated[0]!).searchParams.get('nonce')!;
    idp.nextToken = () => ({ access_token: 'at-a', token_type: 'Bearer', expires_in: 600, id_token: idToken({ nonce: nonceA }) });
    expect(await a.completeSignIn(`${ORIGIN}/auth/callback?code=a&state=${stateA}&iss=${encodeURIComponent(ISSUER)}`)).toBe('/a');
    expect(await a.getAccessToken()).toBe('at-a');
    expect([...idp.storage.map.keys()]).toEqual(['thyron.session.active']); // the sign-in record is gone; only the non-secret session marker stays
  });

  it('drops abandoned sign-ins after ten minutes and the single record of earlier versions; never keeps a token', async () => {
    const idp = fakeIdp();
    let t = Date.now();
    const auth = createAuth(config, { ...idp.deps, now: () => t });
    idp.storage.setItem('thyron.oidc.pending', '{"state":"old"}');
    await auth.signIn();
    const first = new URL(idp.navigated[0]!).searchParams.get('state')!;
    t += 11 * 60_000;
    await auth.signIn();
    const second = new URL(idp.navigated[1]!).searchParams.get('state')!;
    expect([...idp.storage.map.keys()]).toEqual([`thyron.oidc.pending.${second}`]);
    await expect(auth.completeSignIn(`${ORIGIN}/auth/callback?code=abc&state=${first}`)).rejects.toThrow(/No sign-in in progress/);
    const kept = idp.storage.getItem(`thyron.oidc.pending.${second}`)!;
    expect(Object.keys(JSON.parse(kept)).sort()).toEqual(['created', 'nonce', 'returnTo', 'state', 'stepUp', 'verifier']);
  });

  it('without any usable storage the answer is refused as no sign-in in progress, never accepted', async () => {
    const idp = fakeIdp();
    const auth = createAuth(config, { ...idp.deps, transientStorage: undefined });
    vi.stubGlobal('sessionStorage', blocked);
    vi.stubGlobal('localStorage', blocked);
    try {
      await auth.signIn();
      const state = new URL(idp.navigated[0]!).searchParams.get('state')!;
      await expect(auth.completeSignIn(`${ORIGIN}/auth/callback?code=abc&state=${state}`)).rejects.toThrow(/No sign-in in progress/);
      expect(idp.tokenRequests).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('session restore after a reload (M18, specification 08)', () => {
  it('a reload asks the identity provider again with prompt=none and returns to the same page; no token is stored', async () => {
    const idp = fakeIdp();
    const { auth } = await signedIn(idp);
    const marker = JSON.parse(idp.storage.getItem('thyron.session.active')!);
    expect(Object.keys(marker)).toEqual(['since']);
    for (const v of idp.storage.map.values()) expect(v).not.toMatch(/at-1|rt-1|eyJ/);
    auth.dispose();
    // The page reloads: a new instance, the same tab's storage.
    const reloaded = createAuth(config, idp.deps);
    expect(await reloaded.initialise(`${ORIGIN}/content?tab=drafts`)).toBeNull();
    expect(reloaded.getState().status).toBe('redirecting');
    const silent = new URL(idp.navigated.at(-1)!);
    expect(silent.searchParams.get('prompt')).toBe('none');
    expect(silent.searchParams.get('code_challenge_method')).toBe('S256');
    const state = silent.searchParams.get('state')!;
    const again = createAuth(config, idp.deps);
    expect(await again.initialise(`${ORIGIN}/auth/callback?code=def&state=${state}&iss=${encodeURIComponent(ISSUER)}`)).toBe('/content?tab=drafts');
    expect(again.getState()).toMatchObject({ status: 'signed_in', user: { subject: 'user-1' } });
    expect(await again.getAccessToken()).toBe('at-1');
  });

  it('when the provider needs the person, the restore signs out quietly on the same page and is not retried in a loop', async () => {
    const idp = fakeIdp();
    let t = Date.now();
    const { auth } = await signedIn(idp, { now: () => t });
    auth.dispose();
    const reloaded = createAuth(config, { ...idp.deps, now: () => t });
    await reloaded.initialise(`${ORIGIN}/reports`);
    const state = new URL(idp.navigated.at(-1)!).searchParams.get('state')!;
    const back = createAuth(config, { ...idp.deps, now: () => t });
    expect(await back.initialise(`${ORIGIN}/auth/callback?error=login_required&state=${state}`)).toBe('/reports');
    expect(back.getState()).toMatchObject({ status: 'signed_out', error: null });
    expect(idp.storage.getItem('thyron.session.active')).toBeNull();
    // Signed out: the next reload goes straight to the sign-in page.
    const navigations = idp.navigated.length;
    const next = createAuth(config, { ...idp.deps, now: () => t });
    await next.initialise(`${ORIGIN}/reports`);
    expect(next.getState().status).toBe('signed_out');
    expect(idp.navigated).toHaveLength(navigations);
    // A restore that never came back (the provider hung) is not tried again within a minute.
    idp.storage.setItem('thyron.session.active', JSON.stringify({ since: t, attempt: t }));
    const stuck = createAuth(config, { ...idp.deps, now: () => t + 30_000 });
    await stuck.initialise(`${ORIGIN}/reports`);
    expect(stuck.getState().status).toBe('signed_out');
    expect(idp.navigated).toHaveLength(navigations);
    t += 61_000;
    const later = createAuth(config, { ...idp.deps, now: () => t });
    await later.initialise(`${ORIGIN}/reports`);
    expect(later.getState().status).toBe('redirecting');
  });

  it('signing out forgets the session marker; restore can be turned off', async () => {
    const idp = fakeIdp();
    const { auth } = await signedIn(idp);
    await auth.signOut();
    expect(idp.storage.getItem('thyron.session.active')).toBeNull();
    const idp2 = fakeIdp();
    const { auth: a2 } = await signedIn(idp2);
    a2.dispose();
    const off = createAuth(config, idp2.deps);
    await off.initialise(`${ORIGIN}/`, { restore: false });
    expect(off.getState().status).toBe('signed_out');
  });
});
