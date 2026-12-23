#!/usr/bin/env node
/**
 * Captures the tokens of one sign-in for the conformance checker, through the
 * authorisation code flow with PKCE S256, as the browser applications do.
 *
 *   node tools/idp-conformance/src/capture.mjs --issuer URL --client-id ID --out-dir DIR --name LABEL \
 *     [--redirect http://127.0.0.1:8976/auth/callback] [--scope "openid profile email"] [--prompt login] [--acr-values V]
 *
 * It listens on the loopback redirect address (RFC 8252), prints the address
 * to open in a browser, and after the sign-in writes LABEL.access.jwt (and
 * LABEL.id.jwt) into DIR, readable by the owner only. Tokens are never
 * printed. For a candidate's conformance clients (a staging copy), never a
 * production client; delete the files once the check is recorded.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const b64url = (buf) => Buffer.from(buf).toString('base64url');

/**
 * Starts a sign-in and resolves with the tokens once the provider redirects
 * back. `onUrl` receives the address to open. Options: issuer, clientId,
 * redirect (a loopback http address), scope, prompt, acrValues, timeoutMs, fetch.
 */
export async function capture(o) {
  const fetchFn = o.fetch ?? globalThis.fetch;
  const redirect = new URL(o.redirect ?? 'http://127.0.0.1:8976/auth/callback');
  if (redirect.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(redirect.hostname)) throw new Error('--redirect must be a loopback http address');
  const d = await (await fetchFn(`${o.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`)).json();
  if (d.issuer !== o.issuer) throw new Error('the discovery document names another issuer');
  const verifier = b64url(randomBytes(32));
  const state = b64url(randomBytes(16));
  const nonce = b64url(randomBytes(16));
  const u = new URL(d.authorization_endpoint);
  const params = { client_id: o.clientId, redirect_uri: redirect.href, response_type: 'code', scope: o.scope ?? 'openid profile email', state, nonce,
    code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' };
  if (o.prompt) params.prompt = o.prompt;
  if (o.acrValues) params.acr_values = o.acrValues;
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);

  const code = await new Promise((resolveCode, reject) => {
    const server = createServer((req, res) => {
      const got = new URL(req.url, redirect);
      if (got.pathname !== redirect.pathname) { res.writeHead(404).end(); return; }
      const finish = (err, value) => {
        res.writeHead(err ? 400 : 200, { 'content-type': 'text/plain', connection: 'close' }).end(err ? 'Sign-in failed; see the terminal.' : 'Signed in; you can close this page.');
        clearTimeout(timer);
        // Close kept-alive connections too: a later capture on the same address must not be answered by this one.
        server.close();
        server.closeAllConnections();
        if (err) reject(err); else resolveCode(value);
      };
      if (got.searchParams.get('state') !== state) return finish(new Error('state does not match'));
      if (got.searchParams.get('error')) return finish(new Error(`the provider answered ${got.searchParams.get('error')}`));
      const c = got.searchParams.get('code');
      return c ? finish(null, c) : finish(new Error('no code in the redirect'));
    });
    const timer = setTimeout(() => { server.close(); server.closeAllConnections(); reject(new Error('no sign-in within the time allowed')); }, o.timeoutMs ?? 300_000);
    server.on('error', reject);
    server.listen(Number(redirect.port || 80), redirect.hostname.replace(/^\[|\]$/g, ''), () => o.onUrl(u.href));
  });

  const res = await fetchFn(d.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirect.href, client_id: o.clientId, code_verifier: verifier }) });
  const body = await res.json();
  if (!res.ok || typeof body.access_token !== 'string') throw new Error(`the token endpoint refused the code (${body.error ?? res.status})`);
  // Sign-in sessions this creates are left to expire; revoke the refresh token so it cannot be used later.
  // (keepRefreshToken, from code only: the caller tests refresh-token rotation itself and revokes it.)
  if (o.keepRefreshToken) return { accessToken: body.access_token, idToken: body.id_token ?? null, refreshToken: body.refresh_token ?? null, nonce, discovery: d };
  if (body.refresh_token && d.revocation_endpoint) {
    await fetchFn(d.revocation_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: body.refresh_token, token_type_hint: 'refresh_token', client_id: o.clientId }) }).catch(() => undefined);
  }
  return { accessToken: body.access_token, idToken: body.id_token ?? null, nonce };
}

async function main() {
  const { values: a } = parseArgs({ options: {
    issuer: { type: 'string' }, 'client-id': { type: 'string' }, 'out-dir': { type: 'string' }, name: { type: 'string' },
    redirect: { type: 'string' }, scope: { type: 'string' }, prompt: { type: 'string' }, 'acr-values': { type: 'string' },
  } });
  if (!a.issuer || !a['client-id'] || !a['out-dir'] || !a.name || !/^[A-Za-z0-9_-]{1,64}$/.test(a.name)) {
    console.error('usage: capture.mjs --issuer URL --client-id ID --out-dir DIR --name LABEL [--redirect URL] [--scope S] [--prompt login] [--acr-values V]');
    return 2;
  }
  const t = await capture({ issuer: a.issuer, clientId: a['client-id'], redirect: a.redirect, scope: a.scope, prompt: a.prompt, acrValues: a['acr-values'],
    onUrl: (url) => console.error(`Open this address in a browser and sign in as the test person:\n${url}`) });
  await mkdir(a['out-dir'], { recursive: true, mode: 0o700 });
  await writeFile(join(a['out-dir'], `${a.name}.access.jwt`), t.accessToken, { mode: 0o600 });
  if (t.idToken) await writeFile(join(a['out-dir'], `${a.name}.id.jwt`), t.idToken, { mode: 0o600 });
  console.error(`written: ${a.name}.access.jwt${t.idToken ? ` and ${a.name}.id.jwt` : ''} in ${a['out-dir']}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((c) => { process.exitCode = c; }, (e) => { console.error(e.message); process.exitCode = 1; });
}
