/**
 * Identity-provider conformance checker (M16). Checks a candidate identity
 * provider against docs/identity/requirements.md from what it publishes
 * (discovery document, key set), from how it answers authorisation requests
 * (optional probes) and from tokens an operator obtained by signing in as
 * test people. Every token is also given to core-api's own verifier, with
 * the core-api settings the deployment would use, so "the API refuses a
 * token without the required factor" is decided by the API's code itself.
 *
 * Tokens are credentials: the report names them by label only, never by value.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { REQUIREMENTS } from './requirements.mjs';

export const PROFILE_FORMAT = 'thyron.idp-conformance/1';
export const REPORT_FORMAT = 'thyron.idp-conformance-report/1';
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const CORE_API_DIST = join(REPO, 'services/core-api/dist');
/** RFC 8176 methods that resist phishing: proof of possession of a key (security keys, passkeys, smart cards). */
export const PHISHING_RESISTANT_AMR = new Set(['hwk', 'swk', 'sc']);
const DEFAULT_ACCESS_TOKEN_MAX_SECONDS = 900;
const PROBE_REDIRECT = 'https://conformance-probe.invalid/callback';
const REALM_KINDS = ['customer', 'staff'];
const EXPECTS = new Set(['accepted', 'mfa_required', 'invalid']);

/** core-api's compiled verifier and configuration (services/core-api/dist; `npm run build -w @thyron/core-api`). */
export async function loadCoreApi(dist = CORE_API_DIST) {
  const files = { verifier: join(dist, 'auth/token-verifier.js'), config: join(dist, 'config/config.js') };
  if (!existsSync(files.verifier) || !existsSync(files.config)) {
    throw new Error(`core-api is not built (${dist}): run npm run build -w @thyron/core-api`);
  }
  const verifier = await import(pathToFileURL(files.verifier).href);
  const config = await import(pathToFileURL(files.config).href);
  return {
    TokenVerifier: verifier.TokenVerifier ?? verifier.default.TokenVerifier,
    staffVerifierConfig: verifier.staffVerifierConfig ?? verifier.default.staffVerifierConfig,
    loadConfig: config.loadConfig ?? config.default.loadConfig,
    ALLOWED_ALGS: config.ALLOWED_ALGS ?? config.default.ALLOWED_ALGS,
  };
}

// ---------------------------------------------------------------- profile

/** Reads and checks a profile file; token files are read relative to it. */
export async function readProfile(file) {
  const profile = JSON.parse(await readFile(file, 'utf8'));
  const problems = validateProfile(profile);
  if (problems.length) throw new Error(`invalid profile: ${problems.join('; ')}`);
  const base = dirname(resolve(file));
  for (const kind of REALM_KINDS) {
    const realm = profile.realms[kind];
    if (!realm) continue;
    for (const t of realm.tokens ?? []) {
      const path = isAbsolute(t.file) ? t.file : join(base, t.file);
      t.value = (await readFile(path, 'utf8')).trim();
    }
  }
  return profile;
}

export function validateProfile(p) {
  const out = [];
  if (!p || typeof p !== 'object') return ['not a JSON object'];
  if (p.format !== PROFILE_FORMAT) out.push(`format must be ${PROFILE_FORMAT}`);
  if (typeof p.name !== 'string' || !p.name) out.push('name is required (the candidate being checked)');
  if (!p.realms || typeof p.realms !== 'object') return [...out, 'realms is required (customer and/or staff)'];
  const kinds = Object.keys(p.realms);
  if (kinds.length === 0) out.push('realms names no realm');
  for (const k of kinds) if (!REALM_KINDS.includes(k)) out.push(`realms.${k}: unknown realm (customer or staff)`);
  for (const kind of REALM_KINDS) {
    const r = p.realms[kind];
    if (r === undefined) continue;
    const at = `realms.${kind}`;
    if (typeof r.issuer !== 'string' || !URL.canParse(r.issuer)) out.push(`${at}.issuer must be a URL`);
    if (typeof r.audience !== 'string' || !r.audience) out.push(`${at}.audience is required`);
    for (const [key, value] of Object.entries(r.core_api ?? {})) {
      if (!/^(PLATFORM_)?OIDC_[A-Z_]+$/.test(key) || /^(PLATFORM_)?OIDC_(ISSUER|AUDIENCE|JWKS_URI)$/.test(key)) {
        out.push(`${at}.core_api.${key}: only identity settings (OIDC_*, PLATFORM_OIDC_*) other than the issuer, audience and key set address`);
      }
      if (typeof value !== 'string') out.push(`${at}.core_api.${key} must be a string, as in the environment`);
    }
    for (const [i, c] of (r.clients ?? []).entries()) {
      if (typeof c.client_id !== 'string' || typeof c.redirect_uri !== 'string' || !URL.canParse(c.redirect_uri)) out.push(`${at}.clients[${i}] needs client_id and redirect_uri`);
    }
    for (const [i, t] of (r.tokens ?? []).entries()) {
      if (typeof t.label !== 'string' || !t.label) out.push(`${at}.tokens[${i}].label is required`);
      if (typeof t.file !== 'string' || !t.file) out.push(`${at}.tokens[${i}].file is required (tokens are never written in the profile)`);
      if (!EXPECTS.has(t.expect)) out.push(`${at}.tokens[${i}].expect must be accepted, mfa_required or invalid`);
      if (t.kind !== undefined && t.kind !== 'access_token' && t.kind !== 'id_token') out.push(`${at}.tokens[${i}].kind must be access_token or id_token`);
    }
    if (r.phishing_resistant_acr !== undefined && !(Array.isArray(r.phishing_resistant_acr) && r.phishing_resistant_acr.every((x) => typeof x === 'string'))) {
      out.push(`${at}.phishing_resistant_acr must be a list of acr values`);
    }
    if (r.access_token_max_seconds !== undefined && !(Number.isInteger(r.access_token_max_seconds) && r.access_token_max_seconds > 0)) {
      out.push(`${at}.access_token_max_seconds must be a positive whole number`);
    }
  }
  return out;
}

// ---------------------------------------------------------------- helpers

function decodeJwt(token) {
  const parts = typeof token === 'string' ? token.split('.') : [];
  if (parts.length !== 3) return null;
  try {
    const part = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
    return { header: part(parts[0]), payload: part(parts[1]) };
  } catch {
    return null;
  }
}

const isLoopback = (u) => ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
function secureUrl(value, ctx) {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const u = new URL(value);
  return u.protocol === 'https:' || (ctx.allowLoopbackHttp && u.protocol === 'http:' && isLoopback(u));
}

async function getJson(url, ctx) {
  const res = await ctx.fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(ctx.timeoutMs) });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** RFC 7638 thumbprint of a public key, to compare key sets without trusting key ids. */
function thumbprint(k) {
  const members = { RSA: ['e', 'kty', 'n'], EC: ['crv', 'kty', 'x', 'y'], OKP: ['crv', 'kty', 'x'] }[k.kty];
  if (!members) return null;
  const canonical = JSON.stringify(Object.fromEntries(members.map((m) => [m, k[m]])));
  return createHash('sha256').update(canonical).digest('base64url');
}

const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'];

// ---------------------------------------------------------------- checks

class Results {
  constructor() { this.list = []; }
  add(requirement, realm, check, status, detail) { this.list.push({ requirement, realm, check, status, detail }); }
  pass(r, realm, check, detail) { this.add(r, realm, check, 'pass', detail); }
  fail(r, realm, check, detail) { this.add(r, realm, check, 'fail', detail); }
  warn(r, realm, check, detail) { this.add(r, realm, check, 'warn', detail); }
  skip(r, realm, check, detail) { this.add(r, realm, check, 'skip', detail); }
  ok(r, realm, check, cond, passDetail, failDetail, level = 'fail') {
    if (cond) this.pass(r, realm, check, passDetail); else this.add(r, realm, check, level, failDetail);
  }
}

function checkDiscovery(res, kind, realm, d, ctx, algs) {
  const note = (u) => (typeof u === 'string' && u.startsWith('http:') ? `${u} (plain http on this machine, allowed for local testing only)` : u);
  res.ok('IDP-01', kind, 'issuer is https', secureUrl(realm.issuer, ctx), note(realm.issuer), `${realm.issuer} is not an https address`);
  res.ok('IDP-01', kind, 'issuer matches exactly', d.issuer === realm.issuer, 'the discovery document names the same issuer',
    `the discovery document names issuer ${JSON.stringify(d.issuer)}, not ${JSON.stringify(realm.issuer)}`);
  for (const ep of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
    res.ok('IDP-01', kind, `${ep} over https`, secureUrl(d[ep], ctx), note(d[ep]), `${ep} is missing or not https`);
  }
  const responseTypes = d.response_types_supported ?? [];
  res.ok('IDP-02', kind, 'authorisation code flow', responseTypes.includes('code'), 'response type code supported', 'response type code is not supported');
  const methods = d.code_challenge_methods_supported;
  if (methods === undefined) res.warn('IDP-02', kind, 'PKCE S256 advertised', 'code_challenge_methods_supported is not published: the probes (--probe) or evidence must show S256 is enforced');
  else res.ok('IDP-02', kind, 'PKCE S256 advertised', methods.includes('S256'), `methods: ${methods.join(', ')}`, `S256 is not among ${JSON.stringify(methods)}`);
  if ((d.grant_types_supported ?? []).includes('password')) {
    res.warn('IDP-02', kind, 'no password grant', 'the password grant is offered by the provider: it must be off for every THYRON client (the probes test each client listed)');
  }
  const idAlgs = d.id_token_signing_alg_values_supported ?? [];
  res.ok('IDP-06', kind, 'no unsigned ID tokens', !idAlgs.includes('none'), `ID token algorithms: ${idAlgs.join(', ')}`, 'the provider offers unsigned (alg none) ID tokens');
  const hmac = idAlgs.filter((a) => /^HS/.test(a));
  res.ok('IDP-06', kind, 'no shared-secret ID tokens offered', hmac.length === 0, 'no HMAC algorithm offered',
    `the provider offers ${hmac.join(', ')} for ID tokens: each THYRON client must sign with an asymmetric algorithm (the ID tokens given are checked)`, 'warn');
  res.ok('IDP-06', kind, 'an allowed signing algorithm', idAlgs.some((a) => algs.includes(a)), 'an algorithm the API allows is supported',
    `none of ${JSON.stringify(idAlgs)} is in the API's allowlist (${algs.join(', ')})`);
  res.ok('IDP-15', kind, 'RP-initiated logout', secureUrl(d.end_session_endpoint, ctx), d.end_session_endpoint, 'end_session_endpoint is missing or not https');
  res.ok('IDP-15', kind, 'refresh-token revocation', secureUrl(d.revocation_endpoint, ctx), d.revocation_endpoint,
    'revocation_endpoint is missing: the applications cannot revoke the refresh token at sign-out', 'warn');
  const grants = d.grant_types_supported;
  if (grants === undefined) res.warn('IDP-16', kind, 'refresh tokens', 'grant_types_supported is not published');
  else res.ok('IDP-16', kind, 'refresh tokens', grants.includes('refresh_token'), 'refresh_token grant supported',
    'no refresh_token grant: people sign in again when the access token expires', 'warn');
  res.ok('IDP-13', kind, 'auth_time published', (d.claims_supported ?? []).includes('auth_time'), 'auth_time is among the claims',
    'claims_supported does not list auth_time: check the tokens', 'warn');
}

function checkJwks(res, kind, jwks, algs) {
  const keys = Array.isArray(jwks?.keys) ? jwks.keys : null;
  if (!keys || keys.length === 0) { res.fail('IDP-07', kind, 'key set has keys', 'the key set is empty or malformed'); return; }
  res.pass('IDP-07', kind, 'key set has keys', `${keys.length} key(s)`);
  const sig = keys.filter((k) => k.use === undefined || k.use === 'sig');
  const kids = sig.map((k) => k.kid);
  res.ok('IDP-07', kind, 'every key has a key id', kids.every((k) => typeof k === 'string' && k.length > 0), 'every signing key has a kid', 'a signing key has no kid (rotation needs key ids)');
  res.ok('IDP-07', kind, 'key ids are unique', new Set(kids).size === kids.length, 'no key id repeats', 'a key id appears twice');
  const priv = keys.filter((k) => PRIVATE_MEMBERS.some((m) => m in k));
  res.ok('IDP-07', kind, 'no private or symmetric key material', priv.length === 0 && !keys.some((k) => k.kty === 'oct'),
    'public keys only', `the key set publishes private or symmetric key material (${priv.length + keys.filter((k) => k.kty === 'oct').length} key(s))`);
  const weak = [];
  for (const k of sig) {
    if (k.kty === 'RSA') { if (typeof k.n !== 'string' || Buffer.from(k.n, 'base64url').length * 8 < 2048) weak.push(`${k.kid}: RSA below 2048 bits`); }
    else if (k.kty === 'EC') { if (!['P-256', 'P-384'].includes(k.crv)) weak.push(`${k.kid}: curve ${k.crv}`); }
    else if (k.kty === 'OKP') { if (k.crv !== 'Ed25519') weak.push(`${k.kid}: curve ${k.crv}`); }
    else if (k.kty !== 'oct') weak.push(`${k.kid}: key type ${k.kty}`);
  }
  res.ok('IDP-07', kind, 'key strength', weak.length === 0, 'RSA of 2048 bits or more, P-256, P-384 or Ed25519', weak.join('; '));
  const badAlg = sig.filter((k) => k.alg !== undefined && !algs.includes(k.alg));
  res.ok('IDP-06', kind, 'key algorithms in the allowlist', badAlg.length === 0, 'every key\'s alg is allowed',
    `key(s) ${badAlg.map((k) => k.kid).join(', ')} name an algorithm the API refuses`, 'warn');
}

function codeOf(e) {
  const c = e?.code;
  if (c === 'auth.mfa_required') return 'mfa_required';
  if (c === 'auth.token_invalid') return 'invalid';
  if (c === 'auth.token_expired') return 'expired';
  return `error: ${e instanceof Error ? e.message : String(e)}`;
}

async function verdict(verifier, setNow, token, evaluateAt) {
  const decoded = decodeJwt(token);
  setNow(evaluateAt === 'issue' && typeof decoded?.payload?.iat === 'number' ? (decoded.payload.iat + 1) * 1000 : Date.now());
  try {
    const v = await verifier.verify(token);
    // The rule the API applies to every person: customers (REQUIRE_MFA, always on in production) and staff.
    verifier.assertSignInStrength(v);
    return { result: 'accepted', verified: v };
  } catch (e) {
    return { result: codeOf(e), challenge: e?.headers?.['WWW-Authenticate'] };
  }
}

function coreApiEnv(kind, realm, jwksUri) {
  const placeholderDb = 'postgres://conformance.invalid/thyron';
  const base = { NODE_ENV: 'test', DATABASE_URL: placeholderDb, LOG_LEVEL: 'silent' };
  if (kind === 'customer') return { ...base, OIDC_ISSUER: realm.issuer, OIDC_AUDIENCE: realm.audience, OIDC_JWKS_URI: jwksUri, ...realm.core_api };
  return {
    ...base, OIDC_ISSUER: 'https://customers.conformance.invalid/', OIDC_AUDIENCE: 'conformance-placeholder', OIDC_JWKS_URI: 'https://customers.conformance.invalid/jwks',
    PLATFORM_OIDC_ISSUER: realm.issuer, PLATFORM_OIDC_AUDIENCE: realm.audience, PLATFORM_OIDC_JWKS_URI: jwksUri, PLATFORM_DATABASE_URL: placeholderDb, ...realm.core_api,
  };
}

async function checkTokens(res, kind, realm, state, ctx) {
  const { verifier, setNow, vcfg } = state;
  const tokens = realm.tokens ?? [];
  const accessMax = realm.access_token_max_seconds ?? DEFAULT_ACCESS_TOKEN_MAX_SECONDS;
  const algs = [...vcfg.OIDC_ALGORITHMS];
  const verdicts = [];
  for (const t of tokens) {
    const decoded = decodeJwt(t.value);
    const tokenKind = t.kind ?? 'access_token';
    if (!decoded) { res.fail('IDP-06', kind, `token "${t.label}" is a JWT`, 'not a signed JWT (three base64url parts)'); continue; }
    const { header, payload } = decoded;
    const v = await verdict(verifier, setNow, t.value, ctx.evaluateAt);
    verdicts.push({ t, tokenKind, header, payload, ...v });
    const requirement = tokenKind === 'id_token' ? 'IDP-05' : 'IDP-11';
    res.ok(requirement, kind, `core-api: token "${t.label}"`, v.result === t.expect, `expected ${t.expect}, core-api answered ${v.result}`,
      `expected ${t.expect}, core-api answered ${v.result}${v.challenge ? ` (${v.challenge})` : ''}`);
    if (tokenKind === 'id_token') {
      res.ok('IDP-06', kind, `ID token "${t.label}" algorithm`, algs.includes(header.alg), header.alg, `ID token signed with ${JSON.stringify(header.alg)}, not an allowed asymmetric algorithm`);
      const aud = [payload.aud].flat();
      res.ok('IDP-05', kind, `ID token "${t.label}" is not for the API`, !aud.includes(realm.audience), `audience ${aud.join(', ')}`,
        `the ID token's audience includes the API audience ${realm.audience}: the API could not tell it from an access token`);
      continue;
    }
    res.ok('IDP-06', kind, `token "${t.label}" algorithm and key id`, algs.includes(header.alg) && typeof header.kid === 'string' && header.kid.length > 0,
      `${header.alg}, kid present`, `alg ${JSON.stringify(header.alg)}${typeof header.kid === 'string' ? '' : ', no kid'}`);
    if (t.expect === 'accepted') {
      const aud = [payload.aud].flat();
      res.ok('IDP-05', kind, `token "${t.label}" audience`, aud.includes(realm.audience), `audience includes ${realm.audience}`, `audience ${JSON.stringify(payload.aud)} does not include ${realm.audience}`);
    }
    const lifetime = typeof payload.exp === 'number' && typeof payload.iat === 'number' ? payload.exp - payload.iat : null;
    res.ok('IDP-10', kind, `token "${t.label}" lifetime`, lifetime !== null && lifetime <= accessMax, `${lifetime} s (at most ${accessMax} s)`,
      lifetime === null ? 'exp or iat is missing' : `${lifetime} s, more than ${accessMax} s`);
    const subOk = typeof payload.sub === 'string' && payload.sub.length > 0 && payload.sub.length <= 255;
    res.ok('IDP-09', kind, `token "${t.label}" subject`, subOk, 'sub present, at most 255 characters', 'sub missing, empty or longer than 255 characters');
    if (subOk && /^[^@\s]+@[^@\s]+$/.test(payload.sub)) res.warn('IDP-09', kind, `token "${t.label}" subject is not an e-mail address`, 'sub looks like an e-mail address, which can change or be reassigned');
    const needsAuthTime = kind === 'staff' || vcfg.OIDC_MAX_AUTH_AGE_SECONDS !== undefined;
    res.ok('IDP-09', kind, `token "${t.label}" auth_time`, typeof payload.auth_time === 'number', 'auth_time present',
      'auth_time is missing: a maximum sign-in age cannot be applied', needsAuthTime ? 'fail' : 'warn');
    if ('email' in payload) {
      res.ok('IDP-09', kind, `token "${t.label}" email_verified`, typeof payload.email_verified === 'boolean', 'email_verified is a boolean',
        `email_verified is ${JSON.stringify(payload.email_verified)}: the API reads a verified address only from email_verified: true`);
    }
    if (payload.amr !== undefined) {
      res.ok('IDP-11', kind, `token "${t.label}" amr format`, Array.isArray(payload.amr) && payload.amr.every((m) => typeof m === 'string'),
        'amr is a list of strings (RFC 8176)', 'amr is not a list of strings: the API ignores it');
    }
  }
  const accepted = verdicts.filter((x) => x.tokenKind === 'access_token' && x.t.expect === 'accepted');
  const refused = verdicts.filter((x) => x.tokenKind === 'access_token' && x.t.expect === 'mfa_required');
  res.ok('IDP-11', kind, 'evidence: a multi-factor sign-in', accepted.length > 0, `${accepted.length} token(s)`,
    'no token from a multi-factor sign-in was given (expect: accepted)');
  res.ok('IDP-11', kind, 'evidence: a sign-in without the required factor', refused.length > 0, `${refused.length} token(s)`,
    'no token from a sign-in without the required factor was given (expect: mfa_required): the API\'s refusal is unproven');
  for (const x of accepted.filter((a) => a.result === 'accepted')) {
    if (realm.expect?.verified_email) res.ok('IDP-09', kind, `token "${x.t.label}" verified e-mail`, x.verified.verifiedEmail !== null,
      'the API reads a verified e-mail address', 'the API reads no verified e-mail address (invitations need one)');
    if (realm.expect?.tenant_claim) res.ok('IDP-09', kind, `token "${x.t.label}" tenant`, x.verified.tenantId !== null,
      'the API reads the tenant', `the API reads no tenant from ${vcfg.OIDC_TENANT_CLAIM ?? 'tenant_id'}`);
  }
  return verdicts;
}

function checkPhishingResistance(res, kind, realm, vcfg, verdicts) {
  const amr = [...(vcfg.OIDC_MFA_AMR_VALUES ?? [])];
  const acr = [...(vcfg.OIDC_MFA_ACR_VALUES ?? [])];
  const prAcr = new Set(realm.phishing_resistant_acr ?? []);
  const prAccepted = amr.some((m) => PHISHING_RESISTANT_AMR.has(m)) || acr.some((a) => prAcr.has(a));
  if (kind === 'customer') {
    res.ok('IDP-12', kind, 'a phishing-resistant factor counts', prAccepted, 'the API accepts a security key or passkey sign-in',
      'none of the accepted amr or acr values is phishing-resistant: customers using a security key or passkey would be refused');
    return;
  }
  const weakAmr = amr.filter((m) => !PHISHING_RESISTANT_AMR.has(m));
  const weakAcr = acr.filter((a) => !prAcr.has(a));
  res.ok('IDP-12', kind, 'staff: only phishing-resistant factors count', prAccepted && weakAmr.length === 0 && weakAcr.length === 0,
    `accepted: ${[...amr, ...acr].join(', ')}`,
    `the staff settings also accept ${[...weakAmr, ...weakAcr].join(', ') || 'nothing phishing-resistant'} (set PLATFORM_OIDC_MFA_AMR_VALUES, and PLATFORM_OIDC_MFA_ACR_VALUES with phishing_resistant_acr)`);
  const weaker = verdicts.filter((x) => x.tokenKind === 'access_token' && x.t.expect === 'mfa_required' && Array.isArray(x.payload.amr)
    && x.payload.amr.some((m) => typeof m === 'string' && !PHISHING_RESISTANT_AMR.has(m) && !['pwd', 'pin', 'kba', 'user'].includes(m)));
  res.ok('IDP-12', kind, 'evidence: a weaker second factor is refused for staff', weaker.length > 0 && weaker.every((x) => x.result === 'mfa_required'),
    `${weaker.length} token(s) with a second factor that is not phishing-resistant, refused`,
    weaker.length === 0 ? 'no staff token with a weaker second factor (for example a one-time code, expect: mfa_required) was given' : 'a weaker second factor was accepted');
}

function classify(res, redirectUri) {
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location');
    if (!loc) return 'refused';
    let u;
    try { u = new URL(loc, 'https://relative.invalid/'); } catch { return 'refused'; }
    const target = new URL(redirectUri);
    const toClient = u.origin === target.origin && u.pathname === target.pathname;
    const params = new URLSearchParams(u.search + (u.hash ? `&${u.hash.slice(1)}` : ''));
    if (toClient) return params.has('error') ? 'refused' : 'issued';
    return 'sign-in page';
  }
  if (res.status >= 400) return 'refused';
  return 'sign-in page';
}

async function probe(ctx, authz, client, params) {
  const u = new URL(authz);
  const p = { client_id: client.client_id, redirect_uri: client.redirect_uri, response_type: 'code', scope: 'openid', state: 'conformance-state', nonce: 'conformance-nonce', ...params };
  for (const [k, v] of Object.entries(p)) if (v !== null) u.searchParams.set(k, v);
  const res = await ctx.fetch(u.href, { redirect: 'manual', signal: AbortSignal.timeout(ctx.timeoutMs) });
  const out = { outcome: classify(res, p.redirect_uri ?? client.redirect_uri), location: res.headers.get('location') };
  await res.body?.cancel?.();
  return out;
}

async function runProbes(res, kind, realm, d, ctx) {
  const clients = realm.clients ?? [];
  if (!ctx.probe) { res.skip('IDP-02', kind, 'authorisation probes', 'not run (use --probe with clients in the profile)'); return; }
  if (clients.length === 0) { res.fail('IDP-02', kind, 'authorisation probes', 'no clients in the profile to probe'); return; }
  const challenge = createHash('sha256').update('conformance-verifier-0123456789-0123456789-abcdef').digest('base64url');
  for (const c of clients) {
    const name = c.client_id;
    try {
      const control = await probe(ctx, d.authorization_endpoint, c, { code_challenge: challenge, code_challenge_method: 'S256' });
      if (control.outcome !== 'sign-in page') {
        res.fail('IDP-02', kind, `${name}: a correct request is accepted`, `a correct PKCE S256 request was ${control.outcome}: check client_id and redirect_uri; the other probes cannot be judged`);
        continue;
      }
      res.pass('IDP-02', kind, `${name}: a correct request is accepted`, 'the sign-in page is shown');
      const cases = [
        ['IDP-02', 'a request without PKCE is refused', {}],
        ['IDP-02', 'PKCE plain is refused', { code_challenge: 'conformance-plain-challenge-0123456789-0123456789', code_challenge_method: 'plain' }],
        ['IDP-02', 'the implicit flow is refused', { response_type: 'token', code_challenge: challenge, code_challenge_method: 'S256' }],
        ['IDP-02', 'a hybrid response with tokens is refused', { response_type: 'code id_token token', code_challenge: challenge, code_challenge_method: 'S256' }],
      ];
      for (const [req, label, params] of cases) {
        const r = await probe(ctx, d.authorization_endpoint, c, params);
        res.ok(req, kind, `${name}: ${label}`, r.outcome === 'refused', 'refused', `the provider answered with ${r.outcome}`);
      }
      const evil = await probe(ctx, d.authorization_endpoint, c, { redirect_uri: PROBE_REDIRECT, code_challenge: challenge, code_challenge_method: 'S256' });
      const toEvil = evil.location && evil.location.startsWith(PROBE_REDIRECT);
      res.ok('IDP-03', kind, `${name}: an unregistered redirect address is refused`, evil.outcome === 'refused' && !toEvil, 'refused without redirecting',
        toEvil ? 'the provider redirected to an address the client never registered' : `the provider answered with ${evil.outcome}`);
      const pw = await ctx.fetch(d.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(ctx.timeoutMs),
        body: new URLSearchParams({ grant_type: 'password', client_id: c.client_id, username: 'conformance-probe-no-such-person', password: 'conformance-probe-not-a-password', scope: 'openid' }) });
      const pwError = (await pw.json().catch(() => ({}))).error;
      res.ok('IDP-02', kind, `${name}: the password grant is refused`, pw.status >= 400 && ['unauthorized_client', 'unsupported_grant_type', 'invalid_client'].includes(pwError),
        `refused (${pwError})`, pwError === 'invalid_grant' ? 'the client may use the password grant (the provider only refused the made-up credentials)' : `the provider answered ${pw.status} ${pwError ?? ''}`);
      const near = new URL(c.redirect_uri); near.pathname += 'x';
      const nearR = await probe(ctx, d.authorization_endpoint, c, { redirect_uri: near.href, code_challenge: challenge, code_challenge_method: 'S256' });
      res.ok('IDP-03', kind, `${name}: redirect addresses match exactly`, nearR.outcome === 'refused', 'a near-match is refused',
        `a redirect address differing from the registered one was ${nearR.outcome === 'sign-in page' ? 'accepted (prefix or wildcard matching)' : nearR.outcome}`);
    } catch (e) {
      res.fail('IDP-02', kind, `${name}: probes`, `could not reach the authorisation endpoint: ${e.message}`);
    }
  }
}

async function checkRealm(res, kind, realm, ctx, core) {
  let d;
  const discoveryUrl = `${realm.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`;
  try { d = await getJson(discoveryUrl, ctx); } catch (e) {
    res.fail('IDP-01', kind, 'discovery document', `could not read ${discoveryUrl}: ${e.message}`);
    return null;
  }
  res.pass('IDP-01', kind, 'discovery document', discoveryUrl);
  const env = coreApiEnv(kind, realm, d.jwks_uri);
  let cfg;
  try { cfg = core.loadConfig(env); } catch (e) {
    res.fail('IDP-11', kind, 'core-api accepts these settings', e.message);
    return null;
  }
  res.pass('IDP-11', kind, 'core-api accepts these settings', 'loadConfig passed');
  const vcfg = kind === 'customer' ? cfg : core.staffVerifierConfig(cfg);
  checkDiscovery(res, kind, realm, d, ctx, [...vcfg.OIDC_ALGORITHMS]);
  let jwks = null;
  try { jwks = await getJson(d.jwks_uri, ctx); } catch (e) { res.fail('IDP-07', kind, 'key set', `could not read ${d.jwks_uri}: ${e.message}`); }
  if (jwks) checkJwks(res, kind, jwks, [...vcfg.OIDC_ALGORITHMS]);
  let at = Date.now();
  const verifier = new core.TokenVerifier(vcfg, { now: () => at });
  const state = { verifier, setNow: (t) => { at = t; }, vcfg };
  const verdicts = await checkTokens(res, kind, realm, state, ctx);
  checkPhishingResistance(res, kind, realm, vcfg, verdicts);
  if ((vcfg.OIDC_MFA_ACR_VALUES ?? []).length > 0) {
    const supported = d.acr_values_supported ?? [];
    const missing = vcfg.OIDC_MFA_ACR_VALUES.filter((a) => !supported.includes(a));
    res.ok('IDP-13', kind, 'accepted acr values are offered', missing.length === 0, 'acr_values_supported lists them',
      `acr_values_supported does not list ${missing.join(', ')}`, 'warn');
  }
  await runProbes(res, kind, realm, d, ctx);
  return { discovery: d, jwks, state, verdicts };
}

async function checkSeparation(res, profile, done) {
  const { customer, staff } = profile.realms;
  if (!customer || !staff || !done.customer || !done.staff) {
    res.skip('IDP-19', 'both', 'staff and customer separation', 'needs both realms in the profile, each readable');
    return;
  }
  res.ok('IDP-19', 'both', 'different issuers', customer.issuer !== staff.issuer, 'the issuers differ', 'staff and customers share an issuer');
  res.ok('IDP-19', 'both', 'different audiences', customer.audience !== staff.audience, 'the audiences differ', 'staff and customers share an audience');
  const prints = (jwks) => new Set((jwks?.keys ?? []).map(thumbprint).filter(Boolean));
  const a = prints(done.customer.jwks);
  const shared = [...prints(done.staff.jwks)].filter((t) => a.has(t));
  res.ok('IDP-19', 'both', 'different signing keys', shared.length === 0, 'no key appears in both key sets', `${shared.length} key(s) sign for both staff and customers`);
  for (const [from, to] of [['customer', 'staff'], ['staff', 'customer']]) {
    for (const x of done[from].verdicts.filter((v) => v.tokenKind === 'access_token' && v.t.expect === 'accepted')) {
      const v = await verdict(done[to].state.verifier, done[to].state.setNow, x.t.value, 'issue');
      res.ok('IDP-19', 'both', `a ${from} token is refused by the ${to} verifier ("${x.t.label}")`, v.result === 'invalid', 'refused as invalid', `core-api answered ${v.result}`);
    }
  }
}

function summarise(results) {
  return REQUIREMENTS.map((r) => {
    const mine = results.filter((x) => x.requirement === r.id);
    const fails = mine.filter((x) => x.status === 'fail').length;
    const warns = mine.filter((x) => x.status === 'warn').length;
    const passes = mine.filter((x) => x.status === 'pass').length;
    let status;
    if (fails > 0) status = 'fail';
    else if (r.check === 'evidence') status = 'evidence required';
    else if (passes === 0) status = 'not checked';
    else if (r.check === 'partly') status = 'automated part passed; evidence required';
    else status = warns > 0 ? 'pass with warnings' : 'pass';
    return { id: r.id, level: r.level, title: r.title, check: r.check, status, ...(r.evidence ? { evidence: r.evidence } : {}) };
  });
}

/**
 * Runs every check. `ctx`: fetch (default global fetch), probe (send
 * authorisation probes), evaluateAt ('now' or 'issue': judge each token as
 * at its issue time, for tokens captured earlier), allowLoopbackHttp (tests
 * and local providers only), timeoutMs, core (core-api, default loadCoreApi()).
 */
export async function runConformance(profile, options = {}) {
  const ctx = { fetch: options.fetch ?? globalThis.fetch, probe: options.probe === true, evaluateAt: options.evaluateAt ?? 'now',
    allowLoopbackHttp: options.allowLoopbackHttp === true, timeoutMs: options.timeoutMs ?? 10_000 };
  if (!['now', 'issue'].includes(ctx.evaluateAt)) throw new Error('evaluateAt must be now or issue');
  const core = options.core ?? (await loadCoreApi());
  const res = new Results();
  const done = {};
  for (const kind of REALM_KINDS) {
    if (profile.realms[kind]) done[kind] = await checkRealm(res, kind, profile.realms[kind], ctx, core);
  }
  await checkSeparation(res, profile, done);
  const requirements = summarise(res.list);
  const count = (s) => res.list.filter((x) => x.status === s).length;
  return {
    format: REPORT_FORMAT,
    candidate: profile.name,
    checked_at: new Date().toISOString(),
    tokens_evaluated_at: ctx.evaluateAt === 'issue' ? 'each token\'s issue time' : 'the time of the check',
    probes: ctx.probe,
    summary: { pass: count('pass'), fail: count('fail'), warn: count('warn'), skip: count('skip'),
      evidence_required: requirements.filter((r) => r.status.includes('evidence')).length },
    requirements,
    results: res.list,
  };
}

/** A plain-text report, one line per check, then the requirements. */
export function formatReport(report) {
  const lines = [`Identity-provider conformance: ${report.candidate}`, `checked ${report.checked_at}; tokens judged at ${report.tokens_evaluated_at}; probes ${report.probes ? 'sent' : 'not sent'}`, ''];
  for (const r of report.results) lines.push(`${r.status.toUpperCase().padEnd(4)}  ${r.requirement}  ${r.realm.padEnd(8)}  ${r.check}${r.detail ? ` — ${r.detail}` : ''}`);
  lines.push('', 'Requirements:');
  for (const r of report.requirements) lines.push(`  ${r.id}  ${r.level.padEnd(6)}  ${r.status.padEnd(42)}  ${r.title}`);
  const s = report.summary;
  lines.push('', `${s.pass} passed, ${s.fail} failed, ${s.warn} warnings, ${s.skip} skipped; ${s.evidence_required} requirement(s) need evidence from the operator`);
  return lines.join('\n');
}
