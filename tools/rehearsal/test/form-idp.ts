// A small OIDC provider for the rehearsal's own tests and its local-stack
// run: authorisation code with PKCE (S256), a user name and password page,
// then a one-time code page (TOTP), as an identity provider's hosted sign-in
// does. RS256 keys and the users' TOTP secrets are generated when it starts;
// nothing here is a credential of any real environment. 127.0.0.1 only.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { base32Encode, totp } from '../lib/totp.ts';

export interface FormIdpUser { username: string; sub: string; amr?: string[]; email?: string; name?: string }
export interface FormIdp {
  issuer: string;
  jwksUri: string;
  /** Each user's generated password and TOTP secret (base32), by user name. */
  credentials: Map<string, { password: string; totpSecret: string }>;
  /** Signs a token directly, for tests that need one without the forms. */
  token(sub: string, claims?: Record<string, unknown>): string;
  stats: { otpRefused: number; signIns: number };
  close(): Promise<void>;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  let s = '';
  for await (const c of req) s += c;
  return new URLSearchParams(s);
}

export async function startFormIdp(opts: { audience: string; clientId: string; redirectUri: string; users: FormIdpUser[]; ttlSeconds?: number }): Promise<FormIdp> {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = randomBytes(8).toString('hex');
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
  const credentials = new Map<string, { password: string; totpSecret: string }>();
  for (const u of opts.users) credentials.set(u.username, { password: randomBytes(12).toString('base64url'), totpSecret: base32Encode(randomBytes(20)) });
  const sessions = new Map<string, { username: string; params: URLSearchParams; stage: 'otp' }>();
  const codes = new Map<string, { sub: string; challenge: string; redirect: string; nonce: string | null }>();
  const stats = { otpRefused: 0, signIns: 0 };
  let issuer = '';
  const now = () => Math.floor(Date.now() / 1000);

  const jwt = (payload: Record<string, unknown>) => {
    const head = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url')}`;
  };
  const token = (sub: string, claims: Record<string, unknown> = {}) => {
    const u = opts.users.find((x) => x.sub === sub);
    return jwt({ iss: issuer, aud: opts.audience, sub, iat: now(), auth_time: now(), exp: now() + (opts.ttlSeconds ?? 900), amr: u?.amr ?? ['pwd', 'otp'],
      email: u?.email, email_verified: u?.email ? true : undefined, name: u?.name, ...claims });
  };

  const page = (res: ServerResponse, status: number, body: string, cookie?: string) => {
    res.statusCode = status;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (cookie) res.setHeader('set-cookie', `idp_session=${cookie}; Path=/; HttpOnly; SameSite=Lax`);
    res.end(`<!doctype html><html><body>${body}</body></html>`);
  };
  const loginPage = (res: ServerResponse, sid: string, error?: string) => page(res, error ? 200 : 200,
    `${error ? `<p class="error">${esc(error)}</p>` : ''}<form id="kc-form-login" method="post" action="/login-actions/authenticate?session_code=${sid}&amp;tab_id=x">
<input type="text" name="username" value=""><input type="password" name="password"><input type="hidden" name="credentialId" value="">
<input type="submit" name="login" value="Sign in"></form>`, sid);
  const otpPage = (res: ServerResponse, sid: string, error?: string) => page(res, 200,
    `${error ? `<p class="error">${esc(error)}</p>` : ''}<form id="kc-otp-login-form" method="post" action="/login-actions/authenticate?session_code=${sid}">
<input type="text" name="otp" autocomplete="one-time-code"><input type="submit" name="login" value="Sign in"></form>`, sid);
  const redirect = (res: ServerResponse, to: string) => { res.statusCode = 302; res.setHeader('location', to); res.end(); };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    try {
      if (url.pathname === '/.well-known/openid-configuration') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
          code_challenge_methods_supported: ['S256'], response_types_supported: ['code'] }));
      }
      if (url.pathname === '/jwks') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ keys: [jwk] })); }
      if (url.pathname === '/auth' && req.method === 'GET') {
        const p = url.searchParams;
        if (p.get('client_id') !== opts.clientId || p.get('redirect_uri') !== opts.redirectUri || p.get('response_type') !== 'code'
          || p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge')) return page(res, 400, '<p>Invalid request</p>');
        const sid = randomBytes(12).toString('hex');
        sessions.set(sid, { username: '', params: p, stage: 'otp' });
        return loginPage(res, sid);
      }
      if (url.pathname === '/login-actions/authenticate' && req.method === 'POST') {
        const sid = url.searchParams.get('session_code') ?? '';
        const s = sessions.get(sid);
        const cookie = /idp_session=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1];
        if (!s || cookie !== sid) return page(res, 400, '<p>Session expired</p>');
        const f = await form(req);
        if (f.has('username')) {
          const c = credentials.get(f.get('username') ?? '');
          if (!c || c.password !== f.get('password')) return loginPage(res, sid, 'Invalid username or password.');
          s.username = f.get('username')!;
          return otpPage(res, sid);
        }
        if (f.has('otp') && s.username) {
          const c = credentials.get(s.username)!;
          const t = Date.now();
          if (![t - 30_000, t, t + 30_000].some((at) => totp(c.totpSecret, at) === f.get('otp'))) { stats.otpRefused++; return otpPage(res, sid, 'Invalid authenticator code.'); }
          sessions.delete(sid);
          const code = randomBytes(16).toString('hex');
          const u = opts.users.find((x) => x.username === s.username)!;
          codes.set(code, { sub: u.sub, challenge: s.params.get('code_challenge')!, redirect: s.params.get('redirect_uri')!, nonce: s.params.get('nonce') });
          stats.signIns++;
          const to = new URL(s.params.get('redirect_uri')!);
          to.searchParams.set('code', code);
          to.searchParams.set('state', s.params.get('state') ?? '');
          return redirect(res, to.href);
        }
        return page(res, 400, '<p>Invalid request</p>');
      }
      if (url.pathname === '/token' && req.method === 'POST') {
        const f = await form(req);
        res.setHeader('content-type', 'application/json');
        const g = codes.get(f.get('code') ?? '');
        codes.delete(f.get('code') ?? '');
        const verifier = f.get('code_verifier') ?? '';
        if (!g || f.get('client_id') !== opts.clientId || f.get('redirect_uri') !== g.redirect
          || createHash('sha256').update(verifier).digest('base64url') !== g.challenge) { res.statusCode = 400; return res.end('{"error":"invalid_grant"}'); }
        return res.end(JSON.stringify({ access_token: token(g.sub), token_type: 'Bearer', expires_in: opts.ttlSeconds ?? 900 }));
      }
      res.statusCode = 404; res.end('{}');
    } catch {
      res.statusCode = 500; res.end('{}');
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { issuer, jwksUri: `${issuer}/jwks`, credentials, token, stats,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
