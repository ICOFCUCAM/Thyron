// @ts-check
/**
 * THYRON development sign-in provider. LOCAL DEVELOPMENT AND TESTS ONLY.
 *
 * A minimal OpenID Connect provider for a public browser client:
 * discovery, JWKS, the authorisation code flow with PKCE (S256 only),
 * tokens and refresh-token rotation. People sign in by choosing a test user
 * from a list (no passwords). It refuses to start unless THYRON_DEV_IDP=1,
 * refuses NODE_ENV=production, and binds only to 127.0.0.1. Its signing key
 * is generated at start-up and lives only in memory.
 *
 * Node standard library only.
 */
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

export const HOST = '127.0.0.1';
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9\-_]{43}$/;
const SUB = /^[\x21-\x7e]{1,255}$/;
const CLIENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * @typedef {{ sub: string, name: string, email?: string, email_verified?: boolean, amr?: string[],
 *   tenant_id?: string, locale?: string, zoneinfo?: string, description?: string }} DevUser
 * @typedef {{ client_id: string, redirect_uris: string[], post_logout_redirect_uris?: string[] }} DevClient
 * @typedef {{ users: DevUser[], clients: DevClient[], audience: string, port?: number,
 *   accessTokenSeconds?: number, idTokenSeconds?: number, codeSeconds?: number, refreshTokenSeconds?: number, sessionSeconds?: number,
 *   now?: () => number, env?: Record<string, string | undefined> }} DevIdpOptions
 */

export class DevIdpRefused extends Error {}

const b64url = (/** @type {Buffer | string} */ b) => Buffer.from(b).toString('base64url');
const random = (n = 32) => randomBytes(n).toString('base64url');

/** BASE64URL(SHA-256(verifier)), RFC 7636 section 4.2. */
export function s256(verifier) {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

function sameString(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Checks a test-user and client file before anything listens. */
export function validateSetup(/** @type {DevIdpOptions} */ o) {
  if (!Array.isArray(o.users) || o.users.length === 0) throw new DevIdpRefused('at least one test user is required');
  const subs = new Set();
  for (const u of o.users) {
    if (!u || typeof u.sub !== 'string' || !SUB.test(u.sub)) throw new DevIdpRefused('every user needs a sub of 1-255 printable characters');
    if (typeof u.name !== 'string' || u.name.length === 0 || u.name.length > 200) throw new DevIdpRefused(`user ${u.sub}: name required`);
    if (subs.has(u.sub)) throw new DevIdpRefused(`user ${u.sub} listed twice`);
    if (u.amr !== undefined && (!Array.isArray(u.amr) || !u.amr.every((m) => typeof m === 'string'))) throw new DevIdpRefused(`user ${u.sub}: amr must be a list of strings`);
    subs.add(u.sub);
  }
  if (!Array.isArray(o.clients) || o.clients.length === 0) throw new DevIdpRefused('at least one client is required');
  for (const c of o.clients) {
    if (!c || typeof c.client_id !== 'string' || !CLIENT_ID.test(c.client_id)) throw new DevIdpRefused('every client needs a client_id');
    if (!Array.isArray(c.redirect_uris) || c.redirect_uris.length === 0) throw new DevIdpRefused(`client ${c.client_id}: redirect_uris required`);
    for (const r of [...c.redirect_uris, ...(c.post_logout_redirect_uris ?? [])]) {
      let u;
      try { u = new URL(r); } catch { throw new DevIdpRefused(`client ${c.client_id}: ${r} is not a URL`); }
      // Local development only: the redirect must stay on this machine.
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new DevIdpRefused(`client ${c.client_id}: redirect must be http(s)`);
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new DevIdpRefused(`client ${c.client_id}: redirects must point at this machine (127.0.0.1 or localhost)`);
      if (u.hash) throw new DevIdpRefused(`client ${c.client_id}: redirect must not have a fragment`);
    }
  }
  if (typeof o.audience !== 'string' || o.audience.length === 0) throw new DevIdpRefused('audience required');
}

/** The start-up guard: explicit opt-in, never production. */
export function assertAllowed(env = process.env) {
  if (env.THYRON_DEV_IDP !== '1') throw new DevIdpRefused('the development sign-in provider runs only with THYRON_DEV_IDP=1 (local development and tests only)');
  if (env.NODE_ENV === 'production') throw new DevIdpRefused('the development sign-in provider never runs with NODE_ENV=production');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
}

async function readForm(req, limit = 16 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new Error('body too large');
    chunks.push(c);
  }
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') return null;
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Starts the provider. Resolves once it listens on 127.0.0.1.
 * @param {DevIdpOptions} options
 */
export async function startDevIdp(options) {
  assertAllowed(options.env ?? process.env);
  validateSetup(options);
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const ttl = {
    access: options.accessTokenSeconds ?? 300,
    id: options.idTokenSeconds ?? 300,
    code: options.codeSeconds ?? 60,
    refresh: options.refreshTokenSeconds ?? 3600,
    session: options.sessionSeconds ?? 8 * 3600,
  };
  const users = new Map(options.users.map((u) => [u.sub, u]));
  const clients = new Map(options.clients.map((c) => [c.client_id, c]));
  const allowedOrigins = new Set(options.clients.flatMap((c) => c.redirect_uris.map((r) => new URL(r).origin)));

  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = random(12);
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };

  /** @type {Map<string, any>} */ const codes = new Map();
  /** @type {Map<string, any>} */ const refreshTokens = new Map();
  /**
   * The provider's own sign-in sessions (M18, session restore): an HttpOnly,
   * SameSite=Lax cookie on the provider's origin names one, so that a
   * `prompt=none` request after a page reload is answered without the page.
   * @type {Map<string, { sub: string, auth_time: number, exp: number }>}
   */
  const sessions = new Map();
  const SESSION_COOKIE = 'thyron_dev_idp_session';
  const sessionCookie = (id, maxAge) => `${SESSION_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
  function currentSession(req) {
    const m = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([A-Za-z0-9_-]{16,128})`).exec(req.headers.cookie ?? '');
    const s = m ? sessions.get(m[1]) : undefined;
    if (!m || !s) return null;
    if (now() >= s.exp || !users.has(s.sub)) { sessions.delete(m[1]); return null; }
    return { id: m[1], ...s };
  }
  /** Token families revoked because a code or refresh token was replayed. */
  const revokedFamilies = new Set();
  let issuer = '';

  function signJwt(payload, typ = 'JWT') {
    const head = b64url(JSON.stringify({ alg: 'RS256', typ, kid }));
    const body = b64url(JSON.stringify(payload));
    const sig = cryptoSign('sha256', Buffer.from(`${head}.${body}`), privateKey);
    return `${head}.${body}.${b64url(sig)}`;
  }

  function issueTokens(grant) {
    const user = users.get(grant.sub);
    const t = now();
    const amr = user.amr ?? ['pwd', 'otp'];
    const profile = {
      ...(user.name ? { name: user.name } : {}),
      ...(user.email ? { email: user.email, email_verified: user.email_verified ?? true } : {}),
      ...(user.locale ? { locale: user.locale } : {}),
      ...(user.zoneinfo ? { zoneinfo: user.zoneinfo } : {}),
    };
    const access = signJwt({
      iss: issuer, sub: user.sub, aud: options.audience, client_id: grant.client_id, scope: grant.scope,
      iat: t, nbf: t, exp: t + ttl.access, jti: random(16), auth_time: grant.auth_time, amr,
      ...(user.tenant_id ? { tenant_id: user.tenant_id } : {}), ...profile,
    }, 'at+jwt');
    const out = { access_token: access, token_type: 'Bearer', expires_in: ttl.access, scope: grant.scope };
    if (grant.scope.split(' ').includes('openid')) {
      out.id_token = signJwt({
        iss: issuer, sub: user.sub, aud: grant.client_id, iat: t, exp: t + ttl.id, auth_time: grant.auth_time, amr,
        ...(grant.nonce ? { nonce: grant.nonce } : {}),
        at_hash: createHash('sha256').update(access).digest().subarray(0, 16).toString('base64url'), ...profile,
      });
    }
    const refresh = random(32);
    refreshTokens.set(refresh, { ...grant, exp: t + ttl.refresh, used: false });
    out.refresh_token = refresh;
    return out;
  }

  const discovery = () => ({
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/jwks`,
    end_session_endpoint: `${issuer}/logout`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'],
    scopes_supported: ['openid', 'profile', 'email', 'offline_access'],
    claims_supported: ['sub', 'name', 'email', 'email_verified', 'amr', 'auth_time', 'tenant_id', 'locale', 'zoneinfo'],
    authorization_response_iss_parameter_supported: true,
  });

  function send(res, status, body, headers = {}) {
    res.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(body);
  }
  const json = (res, status, obj, headers = {}) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json', ...headers });
  const cors = (req) => {
    const o = req.headers.origin;
    return typeof o === 'string' && allowedOrigins.has(o) ? { 'Access-Control-Allow-Origin': o, Vary: 'Origin' } : { Vary: 'Origin' };
  };
  const tokenError = (res, req, error, description) => json(res, 400, { error, error_description: description }, cors(req));

  function page(res, status, title, bodyHtml, formTargetOrigin) {
    // No scripts, no inline styles; forms post here and are then redirected to the client.
    const csp = `default-src 'none'; form-action 'self'${formTargetOrigin ? ` ${formTargetOrigin}` : ''}; frame-ancestors 'none'; base-uri 'none'`;
    send(res, status, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title></head>
<body><main><h1>${escapeHtml(title)}</h1>
<p><strong>Development sign-in provider.</strong> For local development and tests only; never for real people or data.</p>
${bodyHtml}</main></body></html>`, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp, 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
  }

  /** Validates an authorisation request. Returns { error } (shown, never redirected), { redirectError } or { ok }. */
  function checkAuthorize(p) {
    const client = clients.get(p.get('client_id') ?? '');
    if (!client) return { error: 'Unknown client.' };
    const redirect = p.get('redirect_uri') ?? '';
    if (!client.redirect_uris.includes(redirect)) return { error: 'The redirect address is not registered for this client.' };
    const state = p.get('state');
    const fail = (error, description) => ({ redirectError: { redirect, state, error, description } });
    if (p.get('response_type') !== 'code') return fail('unsupported_response_type', 'only response_type=code');
    if (p.get('code_challenge_method') !== 'S256') return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required');
    if (!CHALLENGE.test(p.get('code_challenge') ?? '')) return fail('invalid_request', 'code_challenge must be a base64url SHA-256');
    const scope = (p.get('scope') ?? '').split(' ').filter(Boolean);
    if (!scope.includes('openid')) return fail('invalid_scope', 'scope must include openid');
    return { ok: { client, redirect, state, scope: scope.join(' '), challenge: p.get('code_challenge'), nonce: p.get('nonce') } };
  }

  function redirectWith(res, redirect, params, headers = {}) {
    const u = new URL(redirect);
    for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined) u.searchParams.set(k, v);
    send(res, 302, '', { Location: u.toString(), ...headers });
  }
  function issueCode(a, sub, authTime) {
    const code = random(32);
    codes.set(code, { client_id: a.client.client_id, redirect_uri: a.redirect, challenge: a.challenge, sub, nonce: a.nonce,
      scope: a.scope, exp: now() + ttl.code, used: false, family: random(12), auth_time: authTime });
    return code;
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? '/', issuer);
    const path = url.pathname;
    if (req.method === 'OPTIONS') {
      return send(res, 204, '', { ...cors(req), 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Max-Age': '600' });
    }
    if (req.method === 'GET' && path === '/.well-known/openid-configuration') return json(res, 200, discovery(), cors(req));
    if (req.method === 'GET' && path === '/jwks') return json(res, 200, { keys: [jwk] }, cors(req));

    if (path === '/authorize' && (req.method === 'GET' || req.method === 'POST')) {
      const p = req.method === 'GET' ? url.searchParams : await readForm(req);
      if (!p) return page(res, 400, 'Sign-in refused', '<p>Send the form as application/x-www-form-urlencoded.</p>');
      const r = checkAuthorize(p);
      if (r.error) return page(res, 400, 'Sign-in refused', `<p>${escapeHtml(r.error)}</p>`);
      if (r.redirectError) {
        const e = r.redirectError;
        return redirectWith(res, e.redirect, { error: e.error, error_description: e.description, state: e.state, iss: issuer });
      }
      const a = r.ok;
      if (req.method === 'POST') {
        const sub = p.get('sub') ?? '';
        if (!users.has(sub)) return page(res, 400, 'Sign-in refused', '<p>Unknown test user.</p>');
        const sid = random(24);
        sessions.set(sid, { sub, auth_time: now(), exp: now() + ttl.session });
        return redirectWith(res, a.redirect, { code: issueCode(a, sub, now()), state: a.state, iss: issuer }, { 'Set-Cookie': sessionCookie(sid, ttl.session) });
      }
      const prompt = (p.get('prompt') ?? '').split(' ');
      if (prompt.includes('none')) {
        // OIDC Core 3.1.2.1: answer without any page, from the provider's session, or say it needs the person.
        const s = currentSession(req);
        if (!s) return redirectWith(res, a.redirect, { error: 'login_required', state: a.state, iss: issuer });
        return redirectWith(res, a.redirect, { code: issueCode(a, s.sub, s.auth_time), state: a.state, iss: issuer });
      }
      const hidden = ['response_type', 'client_id', 'redirect_uri', 'scope', 'state', 'nonce', 'code_challenge', 'code_challenge_method']
        .filter((k) => p.get(k) !== null)
        .map((k) => `<input type="hidden" name="${k}" value="${escapeHtml(p.get(k))}">`).join('');
      const list = options.users.map((u) => `<li><form method="post" action="/authorize">${hidden}
<input type="hidden" name="sub" value="${escapeHtml(u.sub)}">
<button type="submit" data-sub="${escapeHtml(u.sub)}">Sign in as ${escapeHtml(u.name)} (${escapeHtml(u.sub)})</button>${u.description ? ` <span>${escapeHtml(u.description)}</span>` : ''}</form></li>`).join('\n');
      return page(res, 200, 'Choose a test user', `<p>Signing in to <code>${escapeHtml(a.client.client_id)}</code>.</p><ul>${list}</ul>`, new URL(a.redirect).origin);
    }

    if (path === '/token' && req.method === 'POST') {
      let p;
      try { p = await readForm(req); } catch { return tokenError(res, req, 'invalid_request', 'body too large'); }
      if (!p) return tokenError(res, req, 'invalid_request', 'send application/x-www-form-urlencoded');
      const client = clients.get(p.get('client_id') ?? '');
      if (!client) return json(res, 401, { error: 'invalid_client' }, cors(req));
      const grantType = p.get('grant_type');
      if (grantType === 'authorization_code') {
        const code = p.get('code') ?? '';
        const g = codes.get(code);
        if (!g) return tokenError(res, req, 'invalid_grant', 'unknown code');
        if (g.used) {
          // Replay (RFC 6749 section 4.1.2): refuse, and revoke what the code produced.
          revokedFamilies.add(g.family);
          return tokenError(res, req, 'invalid_grant', 'code already used');
        }
        g.used = true;
        if (now() >= g.exp) return tokenError(res, req, 'invalid_grant', 'code expired');
        if (g.client_id !== client.client_id || g.redirect_uri !== p.get('redirect_uri')) return tokenError(res, req, 'invalid_grant', 'client or redirect_uri does not match');
        const verifier = p.get('code_verifier') ?? '';
        if (!VERIFIER.test(verifier)) return tokenError(res, req, 'invalid_grant', 'code_verifier must be 43-128 unreserved characters');
        if (!sameString(s256(verifier), g.challenge)) return tokenError(res, req, 'invalid_grant', 'code_verifier does not match the code_challenge');
        return json(res, 200, issueTokens(g), cors(req));
      }
      if (grantType === 'refresh_token') {
        const token = p.get('refresh_token') ?? '';
        const g = refreshTokens.get(token);
        if (!g || g.client_id !== client.client_id) return tokenError(res, req, 'invalid_grant', 'unknown refresh token');
        if (revokedFamilies.has(g.family)) return tokenError(res, req, 'invalid_grant', 'refresh token revoked');
        if (g.used) {
          // A rotated token came back: someone else may hold it. Revoke the whole family.
          revokedFamilies.add(g.family);
          return tokenError(res, req, 'invalid_grant', 'refresh token already used');
        }
        g.used = true;
        if (now() >= g.exp) return tokenError(res, req, 'invalid_grant', 'refresh token expired');
        if (!users.has(g.sub)) return tokenError(res, req, 'invalid_grant', 'user no longer listed');
        return json(res, 200, issueTokens(g), cors(req));
      }
      return tokenError(res, req, 'unsupported_grant_type', 'authorization_code or refresh_token');
    }

    if (path === '/logout' && req.method === 'GET') {
      const ended = currentSession(req);
      if (ended) sessions.delete(ended.id);
      const clear = { 'Set-Cookie': sessionCookie('', 0) };
      const target = url.searchParams.get('post_logout_redirect_uri');
      const client = clients.get(url.searchParams.get('client_id') ?? '');
      if (target && client && (client.post_logout_redirect_uris ?? []).includes(target)) {
        return redirectWith(res, target, { state: url.searchParams.get('state') }, clear);
      }
      res.setHeader('Set-Cookie', clear['Set-Cookie']);
      return page(res, 200, 'Signed out', '<p>You are signed out of the development sign-in provider.</p>');
    }
    return json(res, 404, { error: 'not_found' });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) json(res, 500, { error: 'server_error' }); else res.end(); });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, HOST, () => resolve(undefined));
  });
  const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
  issuer = `http://${HOST}:${addr.port}`;
  return {
    issuer,
    port: addr.port,
    jwksUri: `${issuer}/jwks`,
    /** Test helper: pending codes and refresh tokens (no secrets beyond this process). */
    stats: () => ({ codes: codes.size, refreshTokens: refreshTokens.size, sessions: sessions.size }),
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve(undefined)); }),
  };
}
