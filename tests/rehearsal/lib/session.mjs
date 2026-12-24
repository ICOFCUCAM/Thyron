// Signing in as the personas, and calling the API as them.
//
// Two drivers, both through the authorisation-code flow with PKCE that the
// applications use, so the tokens carry the same claims (amr pwd + otp):
//  - keycloak: a headless browser on the identity provider's own sign-in
//    pages (password, then the one-time code; at the first sign-in it sets up
//    the authenticator and keeps its secret in the credentials file). The
//    redirect back to the application is intercepted: the application itself
//    is never loaded, the code is exchanged here. As walk.js and
//    tests/e2e/synthetic/journeys.mjs do it.
//  - dev-idp: the development provider (tools/dev-idp), on this machine only.
// Tokens are kept in memory only, never printed and never written.
import { randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jwtClaims, pkce, problemCode, totp, totpWindow } from './core.mjs';

/** Playwright, from the end-to-end suite's dependencies (tests/e2e) or the repository's. */
async function loadPlaywright() {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const base of [join(here, '../../e2e/package.json'), join(here, '../../../package.json')]) {
    try { return await import(createRequire(base).resolve('playwright')); } catch { /* next */ }
  }
  throw new Error('Playwright is not installed: npm ci in tests/e2e, then npx playwright install chromium');
}

export class Credentials {
  constructor(path) {
    this.path = path;
    this.data = path ? JSON.parse(readFileSync(path, 'utf8')) : { realms: {} };
    if (path && this.data.format !== 'thyron.rehearsal-credentials/1') throw new Error('the credentials file is not one tests/rehearsal/personas.py wrote');
  }
  entry(realm, username) {
    const e = this.data.realms?.[realm]?.[username];
    if (!e) throw new Error(`no credentials for ${username} in ${realm}: run tests/rehearsal/personas.py`);
    return e;
  }
  /** Everything secret in the file, so that the report can be checked to hold none of it. */
  literals() {
    const out = [];
    for (const realm of Object.values(this.data.realms ?? {})) for (const e of Object.values(realm)) out.push(e.password, e.totp_secret);
    return out.filter(Boolean);
  }
  save() {
    if (!this.path) return;
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.path);
  }
}

const form = (o) => new URLSearchParams(o).toString();

/** Waits for the next one-time-code window when this person already used a code in the current one (codes are single use). */
async function freshWindow(entry, creds) {
  while (entry.last_otp_window !== undefined && totpWindow() <= entry.last_otp_window) {
    await new Promise((r) => setTimeout(r, 30000 - (Date.now() % 30000) + 250));
  }
  // Kept in the file (not secret), so that the next run does not reuse a code of this window either.
  entry.last_otp_window = totpWindow();
  creds?.save();
}

export class SignIn {
  /**
   * @param cfg readConfig()'s settings
   * @param creds Credentials
   * @param log one line per step (never a secret)
   */
  constructor(cfg, creds, log = () => {}) {
    this.cfg = cfg;
    this.creds = creds;
    this.log = log;
    this.browser = null;
  }

  realmOf(persona) { return persona.staff ? 'thyron-staff' : 'thyron'; }
  issuerOf(persona) { return persona.staff ? this.cfg.staffIssuer : this.cfg.customerIssuer; }
  clientOf(persona) {
    if (this.cfg.signIn === 'dev-idp') return { id: persona.staff ? 'thyron-global-admin' : 'thyron-web-dev', app: persona.staff ? this.cfg.adminUrl : this.cfg.clientUrl };
    return persona.staff ? { id: this.cfg.staffClientId, app: this.cfg.adminUrl } : { id: this.cfg.customerClientId, app: this.cfg.clientUrl };
  }

  /** A fresh sign-in: { access_token, refresh_token, expires_at, claims }. */
  async signIn(persona) {
    const v = pkce();
    const { id: clientId, app } = this.clientOf(persona);
    const redirect = `${app}/auth/callback`;
    const issuer = this.issuerOf(persona);
    const code = this.cfg.signIn === 'dev-idp' ? await this.devIdpCode(issuer, clientId, redirect, v.challenge, persona)
      : await this.keycloakCode(issuer, clientId, redirect, v.challenge, persona);
    const tokenUrl = this.cfg.signIn === 'dev-idp' ? `${issuer}/token` : `${issuer}/protocol/openid-connect/token`;
    const r = await fetch(tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({ grant_type: 'authorization_code', code, code_verifier: v.verifier, client_id: clientId, redirect_uri: redirect }) });
    if (!r.ok) throw new Error(`the token exchange for ${persona.username} was refused (${r.status})`);
    const tok = this.tokens(await r.json(), tokenUrl, clientId);
    // A sign-in that set the authenticator up proves the password only (Keycloak's amr): sign in once more
    // with the new one-time code, as a person would.
    if (this.justSetUp?.has(persona.username)) {
      this.justSetUp.delete(persona.username);
      if (!(tok.claims.amr ?? []).includes('otp')) return this.signIn(persona);
    }
    return tok;
  }

  tokens(t, tokenUrl, clientId) {
    return { access_token: t.access_token, refresh_token: t.refresh_token ?? null, expires_at: Date.now() + (t.expires_in ?? 300) * 1000,
      claims: jwtClaims(t.access_token), tokenUrl, clientId };
  }

  async refresh(tok) {
    if (!tok.refresh_token) return null;
    const r = await fetch(tok.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: tok.clientId }) });
    if (!r.ok) return null;
    return this.tokens(await r.json(), tok.tokenUrl, tok.clientId);
  }

  async devIdpCode(issuer, clientId, redirect, challenge, persona) {
    const r = await fetch(`${issuer}/authorize`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({ response_type: 'code', client_id: clientId, redirect_uri: redirect, scope: 'openid', state: 's', nonce: randomBytes(8).toString('hex'),
        code_challenge: challenge, code_challenge_method: 'S256', sub: persona.subject }) });
    const code = new URL(r.headers.get('location') ?? '', issuer).searchParams.get('code');
    if (!code) throw new Error(`the development provider gave no code for ${persona.username} (${r.status})`);
    return code;
  }

  async keycloakCode(issuer, clientId, redirect, challenge, persona) {
    const entry = this.creds.entry(this.realmOf(persona), persona.username);
    if (!this.browser) {
      const pw = await loadPlaywright();
      const chromium = pw.chromium ?? pw.default?.chromium;
      const opts = {};
      if (this.cfg.chromium) opts.executablePath = this.cfg.chromium;
      if (process.env.HTTPS_PROXY) opts.proxy = { server: process.env.HTTPS_PROXY, bypass: process.env.NO_PROXY ?? '127.0.0.1,localhost' };
      this.browser = await chromium.launch(opts);
    }
    const ctx = await this.browser.newContext({ locale: 'en' });
    const page = await ctx.newPage();
    page.setDefaultTimeout(this.cfg.timeoutMs);
    let code = null;
    // The provider's redirect back to the application carries the code: taken from the request itself
    // (a redirect is not always routed), and the application's page is never loaded.
    const take = (url) => { if (!code && url.startsWith(`${redirect}?`)) code = new URL(url).searchParams.get('code'); };
    page.on('request', (r) => take(r.url()));
    await page.route(`${redirect}**`, async (route) => {
      take(route.request().url());
      await route.fulfill({ status: 200, contentType: 'text/plain', body: 'signed in' });
    });
    const auth = new URL(`${issuer}/protocol/openid-connect/auth`);
    for (const [k, v] of Object.entries({ client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: 'openid', state: randomBytes(8).toString('hex'),
      nonce: randomBytes(8).toString('hex'), code_challenge: challenge, code_challenge_method: 'S256', prompt: 'login' })) auth.searchParams.set(k, v);
    try {
      await page.goto(auth.toString());
      for (let step = 0; step < 8 && !code; step++) {
        await page.waitForLoadState('domcontentloaded').catch(() => {});
        if (code) break;
        if (await page.locator('#username').count()) {
          await page.fill('#username', persona.username);
          if (await page.locator('#password').count()) await page.fill('#password', entry.password);
          await page.click('#kc-login');
        } else if (await page.locator('#totp').count() && await page.locator('#userLabel').count()) {
          // First sign-in: set up the authenticator and keep its secret (the file is the persona's authenticator).
          if (await page.locator('#mode-manual').count()) await page.click('#mode-manual');
          const secret = (await page.locator('#kc-totp-secret-key').innerText()).replace(/\s+/g, '');
          await freshWindow(entry, this.creds);
          await page.fill('#totp', totp(secret));
          await page.fill('#userLabel', 'rehearsal runner');
          entry.totp_secret = secret;
          this.creds.save();
          (this.justSetUp ??= new Set()).add(persona.username);
          await page.click('#saveTOTPBtn');
          this.log(`${persona.username}: authenticator set up (secret kept in the credentials file)`);
        } else if (await page.locator('#otp').count()) {
          if (!entry.totp_secret) throw new Error(`${persona.username} has an authenticator whose secret is not in the credentials file (personas.py --reset-otp)`);
          await freshWindow(entry, this.creds);
          await page.fill('#otp', totp(entry.totp_secret));
          await page.click('#kc-login');
        } else if (await page.locator('#password-new').count()) {
          throw new Error(`${persona.username} must change their password first (run personas.py again)`);
        } else if (await page.locator('#password').count()) {
          await page.fill('#password', entry.password);
          await page.click('#kc-login');
        } else {
          const err = (await page.locator('#input-error, .kc-feedback-text, .alert-error').first().innerText({ timeout: 1000 }).catch(() => '')).slice(0, 120);
          const ids = await page.$$eval('input[id], button[id]', (els) => els.map((e) => e.id).slice(0, 12).join(',')).catch(() => '');
          const at = (() => { try { const u = new URL(page.url()); return `${u.origin}${u.pathname}`; } catch { return 'unknown'; } })();
          throw new Error(`unexpected sign-in page for ${persona.username} at ${at} ("${(await page.title()).slice(0, 60)}", fields ${ids || 'none'})${err ? `: ${err}` : ''}`);
        }
        await page.waitForTimeout(300);
      }
      if (!code) {
        const err = (await page.locator('#input-error, .kc-feedback-text, .alert-error').first().innerText().catch(() => '')).slice(0, 120);
        throw new Error(`no code for ${persona.username}${err ? `: ${err}` : ''}`);
      }
      return code;
    } finally {
      await ctx.close();
    }
  }

  async close() { if (this.browser) await this.browser.close(); }
}

const lastSignIn = new Map();

/** The API as one persona: bearer token (refreshed when needed), workspace and device headers. */
export class Api {
  constructor(cfg, signIn, persona, opts = {}) {
    this.cfg = cfg;
    this.signInDriver = signIn;
    this.persona = persona;
    this.workspaceId = opts.workspaceId ?? null;
    this.device = opts.device ?? randomBytes(18).toString('base64url');
    this.tok = null;
  }

  async token() {
    if (this.tok && Date.now() < this.tok.expires_at - 20000) return this.tok.access_token;
    if (this.tok) this.tok = await this.signInDriver.refresh(this.tok);
    if (!this.tok) this.tok = await this.signInDriver.signIn(this.persona);
    lastSignIn.set(this.persona.username, Date.now());
    return this.tok.access_token;
  }
  /**
   * Signs in again (a new session), for the step-up and revocation items. At
   * least a second after the persona's last sign-in: a provider without session
   * ids (the development one) tells sessions apart by their sign-in time.
   */
  async reSignIn() {
    const last = lastSignIn.get(this.persona.username) ?? 0;
    if (Date.now() - last < 1100) await new Promise((r) => setTimeout(r, 1100 - (Date.now() - last)));
    this.tok = await this.signInDriver.signIn(this.persona);
    lastSignIn.set(this.persona.username, Date.now());
    return this.tok.claims;
  }
  claims() { return this.tok?.claims ?? null; }

  /**
   * One request. Returns { status, ok, data, body, code, headers, bytes? }. The
   * caller decides what is a failure. `raw` sends bytes; `binary` reads bytes.
   */
  async call(method, path, body, opts = {}) {
    const headers = { authorization: `Bearer ${await this.token()}`, 'x-thyron-device': opts.device ?? this.device, accept: 'application/json, */*' };
    const ws = opts.workspaceId === undefined ? this.workspaceId : opts.workspaceId;
    if (ws) headers['x-workspace-id'] = ws;
    let payload;
    if (opts.raw) { payload = opts.raw; headers['content-type'] = opts.contentType ?? 'application/octet-stream'; }
    else if (body !== undefined) { payload = JSON.stringify(body); headers['content-type'] = 'application/json'; }
    const r = await fetch(`${this.cfg.api}/api/v1${path}`, { method, headers, body: payload, signal: AbortSignal.timeout(this.cfg.timeoutMs) });
    const type = r.headers.get('content-type') ?? '';
    let parsed = null; let bytes = null;
    if (opts.binary && r.ok) bytes = Buffer.from(await r.arrayBuffer());
    else {
      const text = await r.text();
      if (/json/.test(type) && text) { try { parsed = JSON.parse(text); } catch { parsed = null; } }
    }
    return { status: r.status, ok: r.ok, body: parsed, data: parsed?.data, code: r.ok ? null : problemCode(r.status, parsed), headers: r.headers, bytes, type };
  }
  get(p, o) { return this.call('GET', p, undefined, o); }
  post(p, b, o) { return this.call('POST', p, b ?? {}, o); }
  put(p, b, o) { return this.call('PUT', p, b ?? {}, o); }
  patch(p, b, o) { return this.call('PATCH', p, b ?? {}, o); }
}

/** A refused request as an error the item records (its code, never the body). */
export class ApiError extends Error {
  constructor(what, res) {
    super(`${what}: ${res.status} ${res.code ?? ''}`.trim());
    this.status = res.status;
    this.code = res.code;
  }
}

/** The data of a successful answer, or an ApiError. */
export function must(what, res) {
  if (!res.ok) throw new ApiError(what, res);
  return res.data;
}
