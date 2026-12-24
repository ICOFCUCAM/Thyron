#!/usr/bin/env node
// Synthetic journeys (M22, specification 20 NFR-AV-05 and specification 23):
// sign-in, dashboard, alert, incident, case, publish approval and website,
// against a configured target with a dedicated synthetic account. Every
// journey only reads: it opens a screen and waits until it has loaded its
// data; it never creates, approves or publishes anything. One JSON line per
// journey, then a summary line. Exit status 0 when every journey passed, 1
// when one failed, 2 when the run is misconfigured.
//
//   THYRON_SYNTHETIC_APP_URL=https://app.staging.example THYRON_SYNTHETIC_SIGN_IN=oidc node tests/e2e/synthetic/journeys.mjs
//
// Configuration (besides dashboard-check.mjs's THYRON_SYNTHETIC_* settings):
//   THYRON_SYNTHETIC_SIGN_IN           dev-idp (local stacks only) or oidc (any OpenID Connect provider with a
//                                      username and password form, and a one-time code when it asks for one)
//   THYRON_SYNTHETIC_USERNAME, THYRON_SYNTHETIC_PASSWORD, THYRON_SYNTHETIC_TOTP_SECRET (base32)
//                                      oidc: the dedicated synthetic account. Secrets of the environment that runs the
//                                      journeys (CI secrets): never committed, never printed.
//   THYRON_SYNTHETIC_OIDC_USERNAME_SELECTOR, _PASSWORD_SELECTOR, _SUBMIT_SELECTOR, _OTP_SELECTOR
//                                      the provider's form fields, when its own differ from the common ones
//   THYRON_SYNTHETIC_JOURNEYS          the journeys to run, comma-separated (default: all seven)
//   THYRON_SYNTHETIC_WEBSITE_URL       the website journey's public address (without it, the website journey is skipped)
//   THYRON_SYNTHETIC_PATHS             JSON {"alert": "/intelligence/alerts", ...} to move a journey's screen
//   THYRON_SYNTHETIC_ENVIRONMENT       development | staging | production, for the recorded run
//   THYRON_RELIABILITY_DATABASE_URL    when set, each result is recorded (operations.record_reliability_run, through
//                                      infra/tools/reliability_record.py): the worker turns them into
//                                      thyron_synthetic_journey_* (THY-MON-66, the synthetic-journeys SLO)
// Never prints a token, a cookie, a password or the query string of any address.
import { createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { ConfigError, readConfig, SIGN_IN } from './dashboard-check.mjs';

export const JOURNEYS = ['sign_in', 'dashboard', 'alert', 'incident', 'case', 'publish_approval', 'website'];
/** The client portal's screen of each journey; each is a list (read only). */
export const DEFAULT_PATHS = { dashboard: '/', alert: '/intelligence/alerts', incident: '/incidents', case: '/intelligence/cases', publish_approval: '/approvals' };
const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../..');

/** RFC 6238 time-based one-time code (SHA-1, 6 digits, 30 s): the synthetic account's second factor. */
export function totp(base32, now = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of base32.replace(/[\s=-]/g, '').toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new ConfigError('THYRON_SYNTHETIC_TOTP_SECRET is not base32');
    bits += v.toString(2).padStart(5, '0');
  }
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30000)));
  const h = createHmac('sha1', key).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1000000)).padStart(6, '0');
}

/** A generic OpenID Connect sign-in: the provider's username and password form, and a one-time code if it asks. */
SIGN_IN.oidc = async function oidc(page, cfg, mark) {
  const env = cfg.env;
  const field = (name, d) => env[`THYRON_SYNTHETIC_OIDC_${name}_SELECTOR`] ?? d;
  await page.locator('[data-synthetic="sign-in"]').or(page.getByRole('button', { name: /sign in/i })).first().click({ timeout: cfg.timeoutMs });
  await page.waitForURL((u) => u.origin !== cfg.appOrigin, { timeout: cfg.timeoutMs });
  mark('sign_in_page');
  await page.locator(field('USERNAME', 'input[name="username"], input[type="email"], input[autocomplete="username"]')).first().fill(env.THYRON_SYNTHETIC_USERNAME, { timeout: cfg.timeoutMs });
  const password = page.locator(field('PASSWORD', 'input[type="password"]')).first();
  if (!(await password.isVisible().catch(() => false))) await page.locator(field('SUBMIT', 'button[type="submit"], input[type="submit"]')).first().click();
  await password.fill(env.THYRON_SYNTHETIC_PASSWORD, { timeout: cfg.timeoutMs });
  await page.locator(field('SUBMIT', 'button[type="submit"], input[type="submit"]')).first().click();
  const otp = page.locator(field('OTP', 'input[autocomplete="one-time-code"], input[name="otp"], input[name="totp"], input[name="code"]')).first();
  const back = page.waitForURL((u) => u.origin === cfg.appOrigin && u.pathname !== '/auth/callback', { timeout: cfg.timeoutMs }).then(() => 'back');
  const asked = otp.waitFor({ state: 'visible', timeout: cfg.timeoutMs }).then(() => 'otp');
  if ((await Promise.race([back, asked]).catch(() => 'back')) === 'otp') {
    if (!env.THYRON_SYNTHETIC_TOTP_SECRET) throw new Error('the identity provider asks for a one-time code: set THYRON_SYNTHETIC_TOTP_SECRET');
    await otp.fill(totp(env.THYRON_SYNTHETIC_TOTP_SECRET));
    await page.locator(field('SUBMIT', 'button[type="submit"], input[type="submit"]')).first().click();
    await page.waitForURL((u) => u.origin === cfg.appOrigin && u.pathname !== '/auth/callback', { timeout: cfg.timeoutMs });
  }
};

export function readJourneyConfig(env = process.env) {
  const cfg = { ...readConfig(env), env };
  if (cfg.signIn === 'oidc' && (!env.THYRON_SYNTHETIC_USERNAME || !env.THYRON_SYNTHETIC_PASSWORD)) {
    throw new ConfigError('oidc sign-in needs THYRON_SYNTHETIC_USERNAME and THYRON_SYNTHETIC_PASSWORD (the synthetic account, from secrets)');
  }
  const names = (env.THYRON_SYNTHETIC_JOURNEYS ?? JOURNEYS.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = names.filter((n) => !JOURNEYS.includes(n));
  if (unknown.length) throw new ConfigError(`unknown journeys: ${unknown.join(', ')}`);
  let paths = { ...DEFAULT_PATHS };
  if (env.THYRON_SYNTHETIC_PATHS) {
    let extra;
    try { extra = JSON.parse(env.THYRON_SYNTHETIC_PATHS); } catch { throw new ConfigError('THYRON_SYNTHETIC_PATHS is not JSON'); }
    for (const [k, v] of Object.entries(extra)) {
      if (!Object.hasOwn(DEFAULT_PATHS, k) || typeof v !== 'string' || !v.startsWith('/')) throw new ConfigError(`THYRON_SYNTHETIC_PATHS: ${k} must be a path`);
    }
    paths = { ...paths, ...extra };
  }
  let website = null;
  if (env.THYRON_SYNTHETIC_WEBSITE_URL) {
    try { website = new URL(env.THYRON_SYNTHETIC_WEBSITE_URL); } catch { throw new ConfigError('THYRON_SYNTHETIC_WEBSITE_URL is not a URL'); }
    if (website.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(website.hostname)) throw new ConfigError('THYRON_SYNTHETIC_WEBSITE_URL must use https');
  }
  const environment = env.THYRON_SYNTHETIC_ENVIRONMENT ?? 'staging';
  if (!['development', 'staging', 'production'].includes(environment)) throw new ConfigError('THYRON_SYNTHETIC_ENVIRONMENT must be development, staging or production');
  return { ...cfg, journeys: names, paths, website: website?.toString() ?? null, environment };
}

const clean = (e) => String(e instanceof Error ? e.message : e).split('\n')[0].replace(/\?[^\s"']*/g, '?…').slice(0, 300);

/** A screen has loaded when its heading is shown, nothing is busy and no error is announced. */
async function screenReady(page, cfg) {
  await page.locator('main h1, h1').first().waitFor({ state: 'visible', timeout: cfg.timeoutMs });
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), undefined, { timeout: cfg.timeoutMs });
  const alert = page.locator('[role="alert"]:not(:empty)');
  if (await alert.count()) throw new Error(`the screen shows an error: ${(await alert.first().innerText()).slice(0, 120)}`);
}

/** Runs the journeys in one browser session. Never throws: each result says what failed. */
export async function runJourneys(cfg) {
  const results = [];
  const browser = await chromium.launch({ headless: true, ...(cfg.executablePath ? { executablePath: cfg.executablePath } : {}) });
  const context = await browser.newContext({ ...(cfg.locale ? { locale: cfg.locale } : {}), ...(cfg.timezoneId ? { timezoneId: cfg.timezoneId } : {}) });
  const page = await context.newPage();
  const run = async (journey, fn) => {
    const started = Date.now();
    const timings = {};
    const t0 = performance.now();
    const mark = (n) => { timings[n] = Math.round(performance.now() - t0); };
    const r = { journey, ok: false, started_at: new Date(started).toISOString() };
    try {
      await fn(mark);
      r.ok = true;
    } catch (e) { r.error = clean(e); }
    r.total_ms = Math.round(performance.now() - t0);
    r.finished_at = new Date().toISOString();
    if (Object.keys(timings).length) r.timings_ms = timings;
    results.push(r);
    return r.ok;
  };
  let signedIn = false;
  try {
    signedIn = await run('sign_in', async (mark) => {
      const res = await page.goto(cfg.appUrl, { waitUntil: 'load', timeout: cfg.timeoutMs });
      if (!res || !res.ok()) throw new Error(`the application answered ${res ? res.status() : 'nothing'}`);
      mark('app_shell');
      await SIGN_IN[cfg.signIn](page, cfg, mark);
      mark('signed_in');
    });
    for (const journey of cfg.journeys.filter((j) => j !== 'sign_in' && j !== 'website')) {
      if (!signedIn) { results.push({ journey, ok: false, skipped: true, error: 'sign-in failed' }); continue; }
      await run(journey, async (mark) => {
        await page.goto(new URL(cfg.paths[journey], cfg.appOrigin).toString(), { waitUntil: 'load', timeout: cfg.timeoutMs });
        if (journey === 'dashboard') await page.locator(cfg.readySelector).first().waitFor({ state: 'attached', timeout: cfg.timeoutMs });
        else await screenReady(page, cfg);
        mark('ready');
      });
    }
    if (cfg.journeys.includes('website')) {
      if (!cfg.website) results.push({ journey: 'website', ok: true, skipped: true, error: 'THYRON_SYNTHETIC_WEBSITE_URL is not set' });
      else {
        await run('website', async (mark) => {
          const p = await context.newPage();
          const res = await p.goto(cfg.website, { waitUntil: 'load', timeout: cfg.timeoutMs });
          if (!res || !res.ok()) throw new Error(`the website answered ${res ? res.status() : 'nothing'}`);
          await p.locator('main, [role="main"], h1').first().waitFor({ state: 'attached', timeout: cfg.timeoutMs });
          mark('ready');
          await p.close();
        });
      }
    }
  } finally {
    await context.close();
    await browser.close();
  }
  for (const r of results) if (!r.skipped && r.ok && r.total_ms > cfg.budgetMs) { r.ok = false; r.error = `took ${r.total_ms} ms (budget ${cfg.budgetMs} ms)`; }
  return results;
}

/** Records the results where the environment names a database; otherwise nothing. */
export function recordResults(results, cfg, env = process.env, spawn = spawnSync) {
  if (!env.THYRON_RELIABILITY_DATABASE_URL) return 0;
  let recorded = 0;
  for (const r of results) {
    if (r.skipped && r.ok) continue;
    const started = Date.parse(r.started_at ?? new Date().toISOString()) / 1000;
    const finished = Date.parse(r.finished_at ?? r.started_at ?? new Date().toISOString()) / 1000;
    const args = [join(REPO, 'infra/tools/reliability_record.py'), 'synthetic', r.journey, cfg.environment, r.skipped ? 'aborted' : r.ok ? 'passed' : 'failed',
      String(started), String(finished), '--measure', `duration_ms=${r.total_ms ?? 0}`, '--source', 'synthetic-journeys'];
    if (r.error) args.push('--detail', r.error);
    if (env.THYRON_RELEASE) args.push('--release', env.THYRON_RELEASE);
    if (env.THYRON_DEPLOYMENT_CODE) args.push('--deployment', env.THYRON_DEPLOYMENT_CODE);
    const p = spawn('python3', ['-I', ...args], { env, encoding: 'utf8' });
    if (p.status === 0) recorded++;
    else process.stderr.write(`could not record ${r.journey}: ${(p.stderr ?? '').split('\n')[0]}\n`);
  }
  return recorded;
}

async function main() {
  let cfg;
  try { cfg = readJourneyConfig(); } catch (e) {
    process.stdout.write(`${JSON.stringify({ journeys: 'synthetic', ok: false, error: e.message })}\n`);
    process.exit(e instanceof ConfigError ? 2 : 1);
  }
  const results = await runJourneys(cfg);
  for (const r of results) process.stdout.write(`${JSON.stringify(r)}\n`);
  const recorded = recordResults(results, cfg);
  const failed = results.filter((r) => !r.ok).map((r) => r.journey);
  process.stdout.write(`${JSON.stringify({ journeys: 'synthetic', app: cfg.appOrigin, ok: failed.length === 0, failed, recorded })}\n`);
  process.exit(failed.length ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
