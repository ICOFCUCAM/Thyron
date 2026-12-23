/**
 * A local OpenID Connect provider for the checker's tests: discovery, key set
 * and an authorisation endpoint that behaves like a well-configured provider
 * (exact redirects, PKCE S256 only, code flow only), unless told to fail in
 * a named way. Tokens are minted directly (the checker reads tokens an
 * operator obtained; it does not sign in). 127.0.0.1 only; keys in memory.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

/**
 * `signInAs`: when set, the authorisation endpoint signs this person in at
 * once (claims for sign()) and redirects with a code, as after a real sign-in.
 */
export async function startMockIdp({ path = '/realms/test', audience = 'thyron-api', clients = [], faults = [], alg = 'RS256', signInAs = null } = {}) {
  const codes = new Map();
  const fault = new Set(faults);
  const keys = [];
  const addKey = async (kid) => {
    const kp = await generateKeyPair(alg);
    keys.push({ kid, ...kp, jwk: { ...(await exportJWK(kp.publicKey)), kid, alg, use: 'sig' } });
    return kp;
  };
  await addKey('mock-1');
  let base = '';
  const issuer = () => `${base}${path}`;

  const discovery = () => ({
    issuer: fault.has('issuer-mismatch') ? `${issuer()}/other` : issuer(),
    authorization_endpoint: `${issuer()}/authorize`,
    token_endpoint: `${issuer()}/token`,
    jwks_uri: `${issuer()}/jwks`,
    ...(fault.has('no-end-session') ? {} : { end_session_endpoint: `${issuer()}/logout` }),
    ...(fault.has('no-revocation') ? {} : { revocation_endpoint: `${issuer()}/revoke` }),
    response_types_supported: fault.has('implicit') ? ['code', 'token', 'id_token token'] : ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token', ...(fault.has('password-grant') ? ['password'] : [])],
    code_challenge_methods_supported: fault.has('no-s256') ? ['plain'] : ['S256'],
    id_token_signing_alg_values_supported: fault.has('alg-none') ? [alg, 'none'] : [alg],
    acr_values_supported: ['phr', 'https://loa.example/high'],
    claims_supported: ['sub', 'iss', 'aud', 'exp', 'iat', 'auth_time', 'amr', 'acr', 'email', 'email_verified', 'name'],
    subject_types_supported: ['public'],
  });

  const jwks = () => {
    const out = keys.map((k) => ({ ...k.jwk }));
    if (fault.has('no-kid')) delete out[0].kid;
    if (fault.has('duplicate-kid')) out.push({ ...out[0] });
    if (fault.has('private-in-jwks')) out[0].d = 'c2VjcmV0';
    if (fault.has('oct-in-jwks')) out.push({ kty: 'oct', kid: 'shared', k: 'c2VjcmV0c2VjcmV0' });
    if (fault.has('weak-rsa')) out.push({ kty: 'RSA', kid: 'weak', n: Buffer.alloc(128, 7).toString('base64url'), e: 'AQAB', use: 'sig' });
    return { keys: out };
  };

  const authorize = (url, res) => {
    const q = url.searchParams;
    const client = clients.find((c) => c.client_id === q.get('client_id'));
    const redirect = q.get('redirect_uri') ?? '';
    const redirectOk = client && (redirect === client.redirect_uri || fault.has('open-redirect')
      || (fault.has('prefix-redirect') && redirect.startsWith(client.redirect_uri)));
    if (!client || !redirectOk) { res.writeHead(400, { 'content-type': 'text/plain' }).end('invalid redirect_uri'); return; }
    const back = (error) => {
      const u = new URL(redirect);
      u.searchParams.set('error', error);
      u.searchParams.set('state', q.get('state') ?? '');
      res.writeHead(302, { location: u.href }).end();
    };
    if (q.get('response_type') !== 'code' && !fault.has('implicit')) return back('unsupported_response_type');
    if (!q.get('code_challenge') && !fault.has('accept-no-pkce')) return back('invalid_request');
    if (q.get('code_challenge') && q.get('code_challenge_method') !== 'S256' && !fault.has('accept-plain')) return back('invalid_request');
    if (signInAs) {
      const code = randomBytes(16).toString('base64url');
      codes.set(code, { client: client.client_id, redirect, challenge: q.get('code_challenge'), nonce: q.get('nonce') });
      const u = new URL(redirect);
      u.searchParams.set('code', code);
      u.searchParams.set('state', q.get('state') ?? '');
      res.writeHead(302, { location: u.href }).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Sign in</title><form></form>');
  };

  const token = async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const f = new URLSearchParams(raw);
    const json = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (f.get('grant_type') === 'password') return json(400, { error: fault.has('password-grant') ? 'invalid_grant' : 'unauthorized_client' });
    if (f.get('grant_type') !== 'authorization_code') return json(400, { error: 'unsupported_grant_type' });
    const c = codes.get(f.get('code'));
    codes.delete(f.get('code'));
    const pkce = c && createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === c.challenge;
    if (!c || !pkce || c.client !== f.get('client_id') || c.redirect !== f.get('redirect_uri')) return json(400, { error: 'invalid_grant' });
    return json(200, { access_token: await api.sign(signInAs), id_token: await api.sign({ ...signInAs, aud: c.client, nonce: c.nonce }),
      refresh_token: 'mock-refresh', token_type: 'Bearer', expires_in: 300 });
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url, base);
    const json = (body) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (url.pathname === `${path}/.well-known/openid-configuration`) return json(discovery());
    if (url.pathname === `${path}/jwks`) return json(jwks());
    if (url.pathname === `${path}/authorize`) return authorize(url, res);
    if (url.pathname === `${path}/token` && req.method === 'POST') return void token(req, res);
    if (url.pathname === `${path}/revoke` && req.method === 'POST') { revoked += 1; res.writeHead(200).end(); return; }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  let revoked = 0;

  const api = {
    get revoked() { return revoked; },
    get issuer() { return issuer(); },
    audience,
    addKey,
    /** A token as this provider would issue it after a sign-in with the given methods. */
    async sign({ sub = 'idp|person', amr = ['pwd', 'otp'], lifetime = 300, aud = audience, iss, kid = 'mock-1', header = {}, issuedAt, ...claims } = {}) {
      const key = keys.find((k) => k.kid === kid) ?? keys[0];
      const now = issuedAt ?? Math.floor(Date.now() / 1000);
      const body = { auth_time: now - 10, ...(amr === null ? {} : { amr }), ...claims };
      return new SignJWT(body).setProtectedHeader({ alg, kid, ...header }).setSubject(sub).setIssuer(iss ?? issuer()).setAudience(aud)
        .setIssuedAt(now).setExpirationTime(now + lifetime).sign(key.privateKey);
    },
    close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); },
  };
  return api;
}
