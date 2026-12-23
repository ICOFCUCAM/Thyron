// Sign-in for the rehearsal: how a synthetic user's access token is obtained.
//
//   token      tokens obtained out of band and given in the environment
//              (REHEARSAL_<ROLE>_TOKEN). Works with any identity provider.
//   oidc-form  the authorisation code flow with PKCE (S256) as a public
//              client, the way the web applications sign in, filling in the
//              identity provider's HTML forms: user name and password, then
//              the one-time code computed from the user's TOTP secret. A
//              reference for the test site's Keycloak (infra/test-site/id),
//              not a choice of identity provider: the production provider is
//              an open owner decision, and another one plugs in here.
//
// Either way the harness then checks that the token says a second factor was
// used (`amr`) and that the API accepts it.
import { createHash, randomBytes } from 'node:crypto';
import { totp } from './totp.ts';

export interface OidcClient { issuer: string; clientId: string; redirectUri: string; audience?: string; scope?: string }
export interface Credentials { username: string; password: string; totpSecret: string }

export class SignInError extends Error {}

const b64url = (b: Buffer) => b.toString('base64url');

/** The claims of a JWT, unverified (the API verifies; the harness only reads `amr`, `iss`, `sub`, `exp`). */
export function jwtClaims(token: string): Record<string, unknown> {
  const part = token.split('.')[1];
  if (!part) throw new SignInError('the token is not a JWT');
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new SignInError('the token is not a JWT');
  }
}

/** RFC 8176 methods that count as a second factor, as core-api counts them. */
const MFA_AMR = new Set(['mfa', 'otp', 'hwk', 'swk', 'sc', 'fpt', 'face', 'iris', 'retina', 'vbm']);
export function usedSecondFactor(claims: Record<string, unknown>): boolean {
  return Array.isArray(claims.amr) && claims.amr.some((m) => typeof m === 'string' && MFA_AMR.has(m));
}

// ---------------------------------------------------------------- a minimal browser: cookies, forms, redirects

class CookieJar {
  private readonly jar = new Map<string, Map<string, string>>();
  store(url: URL, res: Response) {
    const set = res.headers.getSetCookie?.() ?? [];
    for (const line of set) {
      const [pair] = line.split(';');
      const i = pair!.indexOf('=');
      if (i <= 0) continue;
      const host = url.host;
      if (!this.jar.has(host)) this.jar.set(host, new Map());
      const name = pair!.slice(0, i).trim();
      const value = pair!.slice(i + 1).trim();
      if (/;\s*max-age=0/i.test(line) || value === '') this.jar.get(host)!.delete(name);
      else this.jar.get(host)!.set(name, value);
    }
  }
  header(url: URL): string | undefined {
    const c = this.jar.get(url.host);
    return c && c.size ? [...c].map(([k, v]) => `${k}=${v}`).join('; ') : undefined;
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", '#x27': "'", '#x2F': '/', '#47': '/' };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e: string) => {
    if (ENTITIES[e] !== undefined) return ENTITIES[e]!;
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return m;
  });
}

export interface HtmlForm { action: string; method: string; fields: Map<string, string>; inputs: string[] }

/** The forms of a page: action, method, hidden values and every input's name. Enough for an identity provider's sign-in pages. */
export function parseForms(html: string): HtmlForm[] {
  const forms: HtmlForm[] = [];
  for (const m of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const attrs = m[1]!;
    const attr = (name: string, from: string) => {
      const a = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(from);
      return a ? decodeEntities(a[2] ?? a[3] ?? a[4] ?? '') : null;
    };
    const fields = new Map<string, string>();
    const inputs: string[] = [];
    for (const i of m[2]!.matchAll(/<input\b([^>]*)>/gi)) {
      const name = attr('name', i[1]!);
      if (!name) continue;
      inputs.push(name);
      const type = (attr('type', i[1]!) ?? 'text').toLowerCase();
      if (type === 'checkbox' || type === 'radio') { if (/\bchecked\b/i.test(i[1]!)) fields.set(name, attr('value', i[1]!) ?? 'on'); continue; }
      if (type !== 'submit' && type !== 'button') fields.set(name, attr('value', i[1]!) ?? '');
    }
    forms.push({ action: attr('action', attrs) ?? '', method: (attr('method', attrs) ?? 'get').toLowerCase(), fields, inputs });
  }
  return forms;
}

/** Fields that mean the account needs setting up first (a new password, an authenticator): the rehearsal does not enrol anyone. */
const SET_UP_FIELDS = ['password-new', 'password-confirm', 'totpSecret', 'totpSecretEncoded'];
const OTP_FIELDS = ['otp', 'totp', 'code', 'one-time-code'];

export async function oidcFormSignIn(client: OidcClient, cred: Credentials, opts: { fetch?: typeof fetch; now?: () => number; maxSteps?: number } = {}): Promise<{ accessToken: string; idToken?: string }> {
  const f = opts.fetch ?? fetch;
  const jar = new CookieJar();
  const issuer = client.issuer.replace(/\/$/, '');
  const disc = await f(`${issuer}/.well-known/openid-configuration`);
  if (!disc.ok) throw new SignInError(`discovery at the identity provider failed (${disc.status})`);
  const meta = await disc.json() as { authorization_endpoint?: string; token_endpoint?: string; issuer?: string };
  if (!meta.authorization_endpoint || !meta.token_endpoint) throw new SignInError('the identity provider publishes no authorisation or token endpoint');
  const verifier = b64url(randomBytes(32));
  const state = b64url(randomBytes(16));
  const nonce = b64url(randomBytes(16));
  const auth = new URL(meta.authorization_endpoint);
  const q = auth.searchParams;
  q.set('client_id', client.clientId);
  q.set('redirect_uri', client.redirectUri);
  q.set('response_type', 'code');
  q.set('scope', client.scope ?? 'openid profile email');
  q.set('state', state);
  q.set('nonce', nonce);
  q.set('code_challenge', b64url(createHash('sha256').update(verifier).digest()));
  q.set('code_challenge_method', 'S256');
  if (client.audience) q.set(/^[a-z][a-z0-9+.-]*:/i.test(client.audience) ? 'resource' : 'audience', client.audience);

  let url = auth;
  let method = 'GET';
  let body: URLSearchParams | undefined;
  let otpSent = false;
  let passwordSent = false;
  for (let step = 0; step < (opts.maxSteps ?? 12); step++) {
    const res = await f(url, { method, body, redirect: 'manual', headers: { ...(jar.header(url) ? { cookie: jar.header(url)! } : {}),
      ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), accept: 'text/html,application/xhtml+xml' } });
    jar.store(url, res);
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new SignInError(`a redirect without a location (${res.status})`);
      const next = new URL(loc, url);
      if (next.href.startsWith(client.redirectUri)) {
        const p = next.searchParams;
        if (p.get('error')) throw new SignInError(`the identity provider refused: ${p.get('error')}`);
        if (p.get('state') !== state) throw new SignInError('the answer\'s state does not match the request');
        const code = p.get('code');
        if (!code) throw new SignInError('the answer carries no code');
        return exchange(f, meta.token_endpoint, client, code, verifier);
      }
      url = next; method = 'GET'; body = undefined;
      continue;
    }
    const html = await res.text();
    if (res.status >= 400) throw new SignInError(`the identity provider answered ${res.status}`);
    const form = parseForms(html).find((x) => x.method === 'post');
    if (!form) throw new SignInError('the identity provider\'s page has no sign-in form');
    if (form.inputs.some((n) => SET_UP_FIELDS.includes(n))) {
      throw new SignInError('the account must be set up first (a new password or an authenticator): sign it in once by hand, or reset it, before the rehearsal');
    }
    const fields = new URLSearchParams([...form.fields]);
    let filled = false;
    if (form.inputs.includes('password')) {
      // Asked again after it was sent: refused.
      if (passwordSent) throw new SignInError('the user name or password was refused');
      fields.set('password', cred.password);
      passwordSent = true; filled = true;
    }
    if (form.inputs.includes('username')) { fields.set('username', cred.username); filled = true; }
    const otpField = form.inputs.find((n) => OTP_FIELDS.includes(n));
    if (otpField) {
      if (otpSent) throw new SignInError('the one-time code was refused (check the TOTP secret and the clock)');
      fields.set(otpField, totp(cred.totpSecret, (opts.now ?? Date.now)()));
      otpSent = true; filled = true;
    }
    if (!filled) throw new SignInError('the identity provider\'s page asks for something the rehearsal cannot give');
    url = new URL(form.action || url.href, url);
    method = 'POST';
    body = fields;
  }
  throw new SignInError('the sign-in did not finish in the expected number of pages');
}

async function exchange(f: typeof fetch, tokenEndpoint: string, client: OidcClient, code: string, verifier: string) {
  const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: client.redirectUri, client_id: client.clientId, code_verifier: verifier });
  const res = await f(tokenEndpoint, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' } });
  if (!res.ok) throw new SignInError(`the token endpoint answered ${res.status}`);
  const t = await res.json() as { access_token?: string; id_token?: string };
  if (!t.access_token) throw new SignInError('the token endpoint gave no access token');
  return { accessToken: t.access_token, idToken: t.id_token };
}
