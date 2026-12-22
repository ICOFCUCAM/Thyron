import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { s256, startDevIdp, validateSetup } from '../src/idp.mjs';

// The staff users file (staff-users.json) drives a second instance of the
// provider that stands in for THYRON's own staff identity provider (ADR-0025).
const { users } = JSON.parse(readFileSync(new URL('../staff-users.json', import.meta.url), 'utf8'));
const customers = JSON.parse(readFileSync(new URL('../users.json', import.meta.url), 'utf8')).users;
const REDIRECT = 'http://127.0.0.1:4174/auth/callback';
const CLIENT = 'thyron-global-admin-test';
const AUDIENCE = 'thyron-global-admin';
const MFA = new Set(['mfa', 'otp', 'hwk', 'swk', 'sc', 'fpt', 'face', 'iris', 'retina', 'vbm']);

describe('staff users file', () => {
  it('is a valid user file with staff subjects only', () => {
    validateSetup({ users, clients: [{ client_id: CLIENT, redirect_uris: [REDIRECT] }], audience: AUDIENCE });
    for (const u of users) assert.match(u.sub, /^staff\|/);
  });

  it('shares no subject with the customer users', () => {
    const subs = new Set(customers.map((u) => u.sub));
    for (const u of users) assert.equal(subs.has(u.sub), false, u.sub);
  });

  it('has two super administrators with a second factor, and one person without', () => {
    const mfa = (u) => (u.amr ?? []).some((m) => MFA.has(m));
    assert.ok(users.filter((u) => u.sub.startsWith('staff|super-') && mfa(u)).length >= 2);
    assert.equal(mfa(users.find((u) => u.sub === 'staff|super-no-mfa')), false);
  });
});

describe('a staff instance', () => {
  let idp;
  before(async () => {
    idp = await startDevIdp({ users, audience: AUDIENCE, env: { THYRON_DEV_IDP: '1' },
      clients: [{ client_id: CLIENT, redirect_uris: [REDIRECT] }] });
  });
  after(async () => { await idp?.close(); });

  it('issues access tokens for the staff audience with the user\'s amr', async () => {
    const verifier = randomBytes(32).toString('base64url');
    const form = (o) => new URLSearchParams(o).toString();
    const r = await fetch(`${idp.issuer}/authorize`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({ response_type: 'code', client_id: CLIENT, redirect_uri: REDIRECT, scope: 'openid', state: 's', nonce: 'n',
        code_challenge: s256(verifier), code_challenge_method: 'S256', sub: 'staff|super-b' }) });
    assert.equal(r.status, 302);
    const code = new URL(r.headers.get('location')).searchParams.get('code');
    const t = await fetch(`${idp.issuer}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: CLIENT, redirect_uri: REDIRECT }) });
    assert.equal(t.status, 200);
    const { access_token } = await t.json();
    const claims = JSON.parse(Buffer.from(access_token.split('.')[1], 'base64url').toString('utf8'));
    assert.equal(claims.aud, AUDIENCE);
    assert.equal(claims.sub, 'staff|super-b');
    assert.equal(claims.iss, idp.issuer);
    assert.deepEqual(claims.amr, ['pwd', 'otp']);
  });
});
