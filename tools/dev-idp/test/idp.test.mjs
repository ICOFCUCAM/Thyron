import assert from 'node:assert/strict';
import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { assertAllowed, DevIdpRefused, s256, startDevIdp, validateSetup } from '../src/idp.mjs';

const REDIRECT = 'http://127.0.0.1:4173/auth/callback';
const CLIENT = 'thyron-web-test';
const users = [
  { sub: 'idp|author', name: 'Author A', email: 'author@a.test', amr: ['pwd', 'otp'], tenant_id: 'a0000000-0000-0000-0000-000000000000', locale: 'en-GH' },
  { sub: 'idp|plain', name: 'Plain', amr: ['pwd'] },
];
const clients = [{ client_id: CLIENT, redirect_uris: [REDIRECT], post_logout_redirect_uris: ['http://127.0.0.1:4173/'] }];
const env = { THYRON_DEV_IDP: '1' };

let clock = 1_900_000_000;
let idp;
before(async () => { idp = await startDevIdp({ users, clients, audience: 'thyron-api', env, now: () => clock }); });
after(async () => { await idp?.close(); });

const verifierPair = () => { const v = randomBytes(32).toString('base64url'); return { verifier: v, challenge: s256(v) }; };
const form = (o) => new URLSearchParams(o).toString();
const post = (path, body, headers = {}) => fetch(`${idp.issuer}${path}`, { method: 'POST', redirect: 'manual',
  headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: form(body) });

function authParams(challenge, extra = {}) {
  return { response_type: 'code', client_id: CLIENT, redirect_uri: REDIRECT, scope: 'openid profile email offline_access',
    state: 'st-1', nonce: 'n-1', code_challenge: challenge, code_challenge_method: 'S256', ...extra };
}

async function signIn(sub = 'idp|author', extra = {}) {
  const pair = verifierPair();
  const r = await post('/authorize', { ...authParams(pair.challenge, extra), sub });
  assert.equal(r.status, 302);
  const loc = new URL(r.headers.get('location'));
  return { ...pair, loc, code: loc.searchParams.get('code') };
}

const exchange = (code, verifier, extra = {}) => post('/token', { grant_type: 'authorization_code', code, code_verifier: verifier,
  client_id: CLIENT, redirect_uri: REDIRECT, ...extra });

function decode(jwt) {
  const [h, p] = jwt.split('.');
  return { header: JSON.parse(Buffer.from(h, 'base64url')), payload: JSON.parse(Buffer.from(p, 'base64url')) };
}

describe('start-up guard', () => {
  it('refuses to start without THYRON_DEV_IDP=1', async () => {
    await assert.rejects(startDevIdp({ users, clients, audience: 'a', env: {} }), DevIdpRefused);
    await assert.rejects(startDevIdp({ users, clients, audience: 'a', env: { THYRON_DEV_IDP: 'true' } }), DevIdpRefused);
  });
  it('refuses production', () => {
    assert.throws(() => assertAllowed({ THYRON_DEV_IDP: '1', NODE_ENV: 'production' }), DevIdpRefused);
  });
  it('binds only to 127.0.0.1', () => {
    assert.match(idp.issuer, /^http:\/\/127\.0\.0\.1:\d+$/);
  });
  it('refuses redirects that leave this machine, and bad users', () => {
    assert.throws(() => validateSetup({ users, audience: 'a', clients: [{ client_id: 'c', redirect_uris: ['https://portal.example/cb'] }] }), /this machine/);
    assert.throws(() => validateSetup({ users: [], clients, audience: 'a' }), DevIdpRefused);
    assert.throws(() => validateSetup({ users: [users[0], users[0]], clients, audience: 'a' }), /twice/);
  });
});

describe('discovery and keys', () => {
  it('publishes discovery with S256 only and a public client', async () => {
    const d = await (await fetch(`${idp.issuer}/.well-known/openid-configuration`)).json();
    assert.equal(d.issuer, idp.issuer);
    assert.deepEqual(d.code_challenge_methods_supported, ['S256']);
    assert.deepEqual(d.token_endpoint_auth_methods_supported, ['none']);
    assert.equal(d.jwks_uri, `${idp.issuer}/jwks`);
  });
  it('serves a public RSA key only', async () => {
    const { keys } = await (await fetch(`${idp.issuer}/jwks`)).json();
    assert.equal(keys.length, 1);
    assert.equal(keys[0].kty, 'RSA');
    assert.equal(keys[0].d, undefined);
  });
});

describe('authorisation code with PKCE', () => {
  it('lists the test users on the sign-in page', async () => {
    const q = new URLSearchParams(authParams(verifierPair().challenge));
    const r = await fetch(`${idp.issuer}/authorize?${q}`);
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.match(html, /Sign in as Author A \(idp\|author\)/);
    assert.match(html, /Sign in as Plain/);
    assert.doesNotMatch(r.headers.get('content-security-policy'), /script-src/);
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
  });

  it('issues tokens core-api accepts: issuer, audience, subject, MFA, tenant, verified signature', async () => {
    const { code, verifier, loc } = await signIn();
    assert.equal(loc.searchParams.get('state'), 'st-1');
    assert.equal(loc.searchParams.get('iss'), idp.issuer);
    const r = await exchange(code, verifier, {});
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const t = await r.json();
    assert.equal(t.token_type, 'Bearer');
    assert.ok(t.refresh_token);
    const at = decode(t.access_token);
    assert.equal(at.header.alg, 'RS256');
    assert.equal(at.header.typ, 'at+jwt');
    assert.equal(at.payload.iss, idp.issuer);
    assert.equal(at.payload.aud, 'thyron-api');
    assert.equal(at.payload.sub, 'idp|author');
    assert.deepEqual(at.payload.amr, ['pwd', 'otp']);
    assert.equal(at.payload.tenant_id, 'a0000000-0000-0000-0000-000000000000');
    assert.equal(at.payload.email_verified, true);
    assert.equal(at.payload.locale, 'en-GH');
    assert.equal(at.payload.exp - at.payload.iat, 300);
    const id = decode(t.id_token);
    assert.equal(id.payload.aud, CLIENT);
    assert.equal(id.payload.nonce, 'n-1');
    const { keys } = await (await fetch(`${idp.issuer}/jwks`)).json();
    const key = createPublicKey({ key: keys[0], format: 'jwk' });
    const [h, p, s] = t.access_token.split('.');
    assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url')));
  });

  it('refuses a wrong verifier', async () => {
    const { code } = await signIn();
    const r = await exchange(code, verifierPair().verifier);
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error, 'invalid_grant');
  });

  it('refuses a missing or malformed verifier', async () => {
    const { code } = await signIn();
    assert.equal((await exchange(code, '')).status, 400);
    const second = await signIn();
    assert.equal((await exchange(second.code, 'short')).status, 400);
  });

  it('refuses a reused code, and revokes what the code produced', async () => {
    const { code, verifier } = await signIn();
    const first = await exchange(code, verifier);
    assert.equal(first.status, 200);
    const { refresh_token } = await first.json();
    const again = await exchange(code, verifier);
    assert.equal(again.status, 400);
    assert.match((await again.json()).error_description, /already used/);
    const r = await post('/token', { grant_type: 'refresh_token', refresh_token, client_id: CLIENT });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error_description, /revoked/);
  });

  it('refuses an expired code', async () => {
    const { code, verifier } = await signIn();
    clock += 61;
    try {
      const r = await exchange(code, verifier);
      assert.equal(r.status, 400);
      assert.match((await r.json()).error_description, /expired/);
    } finally { clock -= 61; }
  });

  it('refuses another redirect_uri or client at the token endpoint', async () => {
    const a = await signIn();
    assert.equal((await exchange(a.code, a.verifier, { redirect_uri: 'http://127.0.0.1:4173/other' })).status, 400);
    const b = await signIn();
    assert.equal((await exchange(b.code, b.verifier, { client_id: 'someone-else' })).status, 401);
  });

  it('refuses plain PKCE and requests without PKCE (redirected back with an error)', async () => {
    const { verifier } = verifierPair();
    const plain = await post('/authorize', { ...authParams(verifier, { code_challenge_method: 'plain' }), sub: 'idp|author' });
    assert.equal(plain.status, 302);
    assert.equal(new URL(plain.headers.get('location')).searchParams.get('error'), 'invalid_request');
    const none = await fetch(`${idp.issuer}/authorize?${new URLSearchParams({ response_type: 'code', client_id: CLIENT, redirect_uri: REDIRECT, scope: 'openid' })}`, { redirect: 'manual' });
    assert.equal(new URL(none.headers.get('location')).searchParams.get('error'), 'invalid_request');
  });

  it('never redirects to an unregistered address', async () => {
    const r = await fetch(`${idp.issuer}/authorize?${new URLSearchParams(authParams(verifierPair().challenge, { redirect_uri: 'http://127.0.0.1:9999/steal' }))}`, { redirect: 'manual' });
    assert.equal(r.status, 400);
    assert.equal(r.headers.get('location'), null);
  });

  it('gives allowed browser origins CORS on the token endpoint only for registered clients', async () => {
    const { code, verifier } = await signIn();
    const ok = await exchange(code, verifier, {}, );
    assert.equal(ok.headers.get('access-control-allow-origin'), null);
    const b = await signIn();
    const withOrigin = await post('/token', { grant_type: 'authorization_code', code: b.code, code_verifier: b.verifier, client_id: CLIENT, redirect_uri: REDIRECT },
      { origin: 'http://127.0.0.1:4173' });
    assert.equal(withOrigin.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4173');
    const other = await fetch(`${idp.issuer}/jwks`, { headers: { origin: 'https://evil.example' } });
    assert.equal(other.headers.get('access-control-allow-origin'), null);
  });
});

describe('refresh', () => {
  it('rotates refresh tokens and refuses a replayed one (revoking the family)', async () => {
    const { code, verifier } = await signIn('idp|plain');
    const t1 = await (await exchange(code, verifier)).json();
    const r2 = await post('/token', { grant_type: 'refresh_token', refresh_token: t1.refresh_token, client_id: CLIENT });
    assert.equal(r2.status, 200);
    const t2 = await r2.json();
    assert.notEqual(t2.refresh_token, t1.refresh_token);
    assert.deepEqual(decode(t2.access_token).payload.amr, ['pwd']);
    const replay = await post('/token', { grant_type: 'refresh_token', refresh_token: t1.refresh_token, client_id: CLIENT });
    assert.equal(replay.status, 400);
    const after = await post('/token', { grant_type: 'refresh_token', refresh_token: t2.refresh_token, client_id: CLIENT });
    assert.equal(after.status, 400, 'the family is revoked after a replay');
  });

  it('refuses an expired refresh token', async () => {
    const { code, verifier } = await signIn();
    const t = await (await exchange(code, verifier)).json();
    clock += 3601;
    try {
      const r = await post('/token', { grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: CLIENT });
      assert.equal(r.status, 400);
      assert.match((await r.json()).error_description, /expired/);
    } finally { clock -= 3601; }
  });

  it('access tokens expire after their lifetime', async () => {
    const { code, verifier } = await signIn();
    const t = await (await exchange(code, verifier)).json();
    const { payload } = decode(t.access_token);
    assert.equal(payload.exp, clock + 300);
  });
});

describe('session restore with prompt=none (M18)', () => {
  const get = (path, params, headers = {}) => fetch(`${idp.issuer}${path}?${form(params)}`, { redirect: 'manual', headers });
  it('without a provider session the answer is login_required, never a page', async () => {
    const r = await get('/authorize', authParams(verifierPair().challenge, { prompt: 'none' }));
    assert.equal(r.status, 302);
    const loc = new URL(r.headers.get('location'));
    assert.equal(loc.searchParams.get('error'), 'login_required');
    assert.equal(loc.searchParams.get('state'), 'st-1');
    assert.equal(loc.searchParams.get('code'), null);
  });
  it('signing in sets an HttpOnly, SameSite=Lax session cookie; prompt=none then answers with a code for the same person', async () => {
    const pair = verifierPair();
    const r = await post('/authorize', { ...authParams(pair.challenge), sub: 'idp|author' });
    const cookie = r.headers.get('set-cookie');
    assert.match(cookie, /^thyron_dev_idp_session=[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/);
    const jar = cookie.split(';')[0];
    const again = verifierPair();
    const s = await get('/authorize', authParams(again.challenge, { prompt: 'none', state: 'st-2', nonce: 'n-2' }), { cookie: jar });
    const loc = new URL(s.headers.get('location'));
    assert.equal(loc.searchParams.get('state'), 'st-2');
    const t = await (await exchange(loc.searchParams.get('code'), again.verifier)).json();
    assert.equal(decode(t.id_token).payload.sub, 'idp|author');
    assert.equal(decode(t.id_token).payload.nonce, 'n-2');
    // A forged or unknown cookie is not a session.
    const forged = await get('/authorize', authParams(verifierPair().challenge, { prompt: 'none' }), { cookie: 'thyron_dev_idp_session=AAAAAAAAAAAAAAAAAAAAAAAA' });
    assert.equal(new URL(forged.headers.get('location')).searchParams.get('error'), 'login_required');
    // Signing out ends the session and clears the cookie.
    const out = await get('/logout', { client_id: CLIENT, post_logout_redirect_uri: 'http://127.0.0.1:4173/' }, { cookie: jar });
    assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
    const after = await get('/authorize', authParams(verifierPair().challenge, { prompt: 'none' }), { cookie: jar });
    assert.equal(new URL(after.headers.get('location')).searchParams.get('error'), 'login_required');
  });
  it('the session ends after its lifetime', async () => {
    const r = await post('/authorize', { ...authParams(verifierPair().challenge), sub: 'idp|plain' });
    const jar = r.headers.get('set-cookie').split(';')[0];
    clock += 9 * 3600;
    const s = await get('/authorize', authParams(verifierPair().challenge, { prompt: 'none' }), { cookie: jar });
    assert.equal(new URL(s.headers.get('location')).searchParams.get('error'), 'login_required');
  });
});
