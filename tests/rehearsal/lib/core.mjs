// The rehearsal runner's pure parts (no network, no files): configuration,
// one-time codes, PKCE, unique run names, recording of results, and the
// report. Tested by tests/rehearsal/test/core.test.mjs.
import { createHash, createHmac, randomBytes } from 'node:crypto';

export const OUTCOMES = ['pass', 'fail', 'skip'];

export class ConfigError extends Error {}

/** RFC 6238 time-based one-time code (SHA-1, 6 digits, 30 s). */
export function totp(base32, now = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of String(base32).replace(/[\s=-]/g, '').toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new ConfigError('a one-time code secret is not base32');
    bits += v.toString(2).padStart(5, '0');
  }
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30000)));
  const h = createHmac('sha1', key).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, '0');
}

/** The 30-second window a time falls in (a code is used once per window and person). */
export const totpWindow = (now = Date.now()) => Math.floor(now / 30000);

/** PKCE S256 (RFC 7636): a verifier and its challenge. */
export function pkce(verifier = randomBytes(32).toString('base64url')) {
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/**
 * A name for this run's records: short, sortable and unique, so that each run
 * creates its own records and a second run never collides with the first.
 */
export function runTag(now = new Date(), rand = randomBytes(3).toString('hex')) {
  const iso = now.toISOString();
  return `R${iso.slice(2, 10).replaceAll('-', '')}${iso.slice(11, 16).replace(':', '')}-${rand}`;
}

/** The date of a report file (UTC), YYYY-MM-DD. */
export const reportDate = (now = new Date()) => now.toISOString().slice(0, 10);

/** Decodes a JWT's claims without checking it (only to read sub, amr and auth_time of our own tokens). */
export function jwtClaims(token) {
  const part = String(token).split('.')[1];
  if (!part) throw new Error('not a JWT');
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

const SECRET_KEYS = /(password|secret|token|authorization|cookie|code_verifier|refresh|api_key|key_value|upload_ref|verification_code)/i;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;

/**
 * Removes anything secret from text or data before it is written: JWTs,
 * bearer values, the query string of addresses, and the values of keys that
 * name a secret. Extra literal values (the personas' passwords and one-time
 * code secrets) are replaced wherever they appear.
 */
export function redact(value, literals = []) {
  const lits = literals.filter((l) => typeof l === 'string' && l.length >= 6);
  const text = (s) => {
    let out = String(s).replace(JWT, '[jwt]').replace(BEARER, 'Bearer [redacted]').replace(/(https?:\/\/[^\s?#"']+)\?[^\s#"']*/g, '$1?[query]');
    for (const l of lits) out = out.split(l).join('[redacted]');
    return out;
  };
  const walk = (v, key) => {
    if (v === null || v === undefined) return v;
    if (key && SECRET_KEYS.test(key) && (typeof v === 'string' || typeof v === 'number')) return '[redacted]';
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return walk(value);
}

/** Reads the runner's settings from arguments and the environment. No address is assumed. */
export function readConfig(argv = [], env = {}) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new ConfigError(`unexpected argument ${a}`);
    const [k, inline] = a.slice(2).split('=', 2);
    if (['help', 'list', 'dry-run', 'browser'].includes(k)) { args[k] = true; continue; }
    const v = inline ?? argv[++i];
    if (v === undefined) throw new ConfigError(`--${k} needs a value`);
    args[k] = v;
  }
  const pick = (k, e) => args[k] ?? env[e];
  const cfg = {
    help: !!args.help, list: !!args.list, dryRun: !!args['dry-run'],
    api: pick('api', 'THYRON_REHEARSAL_API_URL'),
    signIn: pick('sign-in', 'THYRON_REHEARSAL_SIGN_IN') ?? 'keycloak',
    idUrl: pick('id', 'THYRON_REHEARSAL_ID_URL'),
    customerIssuer: pick('customer-issuer', 'THYRON_REHEARSAL_CUSTOMER_ISSUER'),
    staffIssuer: pick('staff-issuer', 'THYRON_REHEARSAL_STAFF_ISSUER'),
    clientUrl: pick('client-url', 'THYRON_REHEARSAL_CLIENT_URL'),
    adminUrl: pick('admin-url', 'THYRON_REHEARSAL_ADMIN_URL'),
    customerClientId: pick('customer-client-id', 'THYRON_REHEARSAL_CUSTOMER_CLIENT_ID') ?? 'thyron-client-portal',
    staffClientId: pick('staff-client-id', 'THYRON_REHEARSAL_STAFF_CLIENT_ID') ?? 'thyron-global-admin',
    credentials: pick('credentials', 'THYRON_REHEARSAL_CREDENTIALS'),
    out: pick('out', 'THYRON_REHEARSAL_OUT'),
    only: (pick('only', 'THYRON_REHEARSAL_ONLY') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    timeoutMs: Number(pick('timeout-ms', 'THYRON_REHEARSAL_TIMEOUT_MS') ?? 30000),
    chromium: pick('chromium', 'THYRON_REHEARSAL_CHROMIUM'),
    unconfiguredContract: pick('unconfigured-contract', 'THYRON_REHEARSAL_UNCONFIGURED_CONTRACT'),
  };
  if (cfg.help || cfg.list) return cfg;
  if (!['keycloak', 'dev-idp'].includes(cfg.signIn)) throw new ConfigError('--sign-in must be keycloak or dev-idp');
  if (!cfg.api) throw new ConfigError('--api (the core API address, without /api/v1) is required');
  const url = (name, v) => {
    let u;
    try { u = new URL(v); } catch { throw new ConfigError(`${name} is not an address`); }
    const loop = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(loop && u.protocol === 'http:')) throw new ConfigError(`${name} must use https (http only on this machine)`);
    return v.replace(/\/$/, '');
  };
  cfg.api = url('--api', cfg.api);
  if (cfg.signIn === 'keycloak') {
    if (!cfg.idUrl && !(cfg.customerIssuer && cfg.staffIssuer)) throw new ConfigError('--id (the Keycloak address) is required for keycloak sign-in');
    cfg.customerIssuer = url('--customer-issuer', cfg.customerIssuer ?? `${cfg.idUrl.replace(/\/$/, '')}/realms/thyron`);
    cfg.staffIssuer = url('--staff-issuer', cfg.staffIssuer ?? `${cfg.idUrl.replace(/\/$/, '')}/realms/thyron-staff`);
    if (!cfg.clientUrl || !cfg.adminUrl) throw new ConfigError('--client-url and --admin-url (the applications whose sign-in redirects the runner uses) are required');
    cfg.clientUrl = url('--client-url', cfg.clientUrl);
    cfg.adminUrl = url('--admin-url', cfg.adminUrl);
    if (!cfg.credentials) throw new ConfigError('--credentials (the file tests/rehearsal/personas.py wrote) is required');
  } else {
    if (!cfg.customerIssuer || !cfg.staffIssuer) throw new ConfigError('dev-idp sign-in needs --customer-issuer and --staff-issuer');
    for (const [n, v] of [['--customer-issuer', cfg.customerIssuer], ['--staff-issuer', cfg.staffIssuer], ['--api', cfg.api]]) {
      if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(v)) throw new ConfigError(`dev-idp sign-in is for this machine only: ${n} must be a loopback address`);
    }
    cfg.clientUrl = cfg.clientUrl ?? 'http://127.0.0.1:4173';
    cfg.adminUrl = cfg.adminUrl ?? cfg.clientUrl;
  }
  if (!Number.isInteger(cfg.timeoutMs) || cfg.timeoutMs < 1000) throw new ConfigError('--timeout-ms must be at least 1000');
  return cfg;
}

/** Results of one run, item by item. */
export class Recorder {
  constructor(meta = {}) {
    this.meta = meta;
    this.results = [];
  }
  record(item, outcome, reason, evidence = {}) {
    if (!OUTCOMES.includes(outcome)) throw new Error(`unknown outcome ${outcome}`);
    if (outcome !== 'pass' && !(typeof reason === 'string' && reason.trim())) throw new Error(`${item.id}: a ${outcome} needs its reason`);
    const r = { id: item.id, area: item.area, title: item.title, outcome, reason: reason ?? '', evidence, at: new Date().toISOString() };
    this.results.push(r);
    return r;
  }
  counts() {
    const c = { pass: 0, fail: 0, skip: 0, total: this.results.length };
    for (const r of this.results) c[r.outcome] += 1;
    return c;
  }
  /** The document written to the .json file, with every secret removed. */
  toJSON(literals = []) {
    return redact({ format: 'thyron.rehearsal-results/1', ...this.meta, counts: this.counts(), results: this.results }, literals);
  }
}

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/** The Markdown report (docs/pilot/rehearsal-results/<date>.md). */
export function renderMarkdown(doc) {
  const c = doc.counts;
  const lines = [
    `# Rehearsal results ${doc.date} (${doc.run_tag})`,
    '',
    `Country XT (Rehearsal Republic) on ${cell(doc.target?.api ?? '')}; sign-in ${cell(doc.target?.sign_in ?? '')}.`,
    `Checklist: [docs/pilot/rehearsal-country.md](../rehearsal-country.md). Runner: \`tests/rehearsal/run.mjs\` at ${cell(doc.commit ?? 'unknown commit')}.`,
    '',
    `**${c.pass} passed, ${c.fail} failed, ${c.skip} skipped** of ${c.total} automated items (manual items are not in this file).`,
    '',
    '| ID | Area | Item | Outcome | Reason or evidence |',
    '|---|---|---|---|---|',
  ];
  for (const r of doc.results) {
    const ev = Object.entries(r.evidence ?? {}).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('; ');
    lines.push(`| ${cell(r.id)} | ${cell(r.area)} | ${cell(r.title)} | ${r.outcome === 'pass' ? 'pass' : `**${r.outcome}**`} | ${cell([r.reason, ev].filter(Boolean).join(' — '))} |`);
  }
  lines.push('', 'No password, token or one-time code is in this file. Records this run created carry its tag in their names.', '');
  return lines.join('\n');
}

/** Item ids are AREA-NN; the checklist and the runner use the same ones. */
export const ITEM_ID = /^[A-Z]{2,4}-\d{2}$/;

/** Selects the items to run: all, or those named by --only (ids or area prefixes such as SIG). */
export function selectItems(items, only = []) {
  if (only.length === 0) return items;
  const unknown = only.filter((o) => !items.some((i) => i.id === o || i.id.startsWith(`${o}-`)));
  if (unknown.length) throw new ConfigError(`--only names unknown items: ${unknown.join(', ')}`);
  return items.filter((i) => only.some((o) => i.id === o || i.id.startsWith(`${o}-`)));
}

/** A problem answer of the API: its code, or the HTTP status. */
export function problemCode(status, body) {
  if (body && typeof body === 'object' && typeof body.code === 'string') return body.code;
  return `http.${status}`;
}
