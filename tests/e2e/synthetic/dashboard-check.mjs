#!/usr/bin/env node
// Synthetic browser check for NFR-AV-05 (specification 20): "successful page
// loads of the authenticated dashboard", measured every 5 minutes. Signs in,
// loads the dashboard, and prints one JSON line with the outcome and timings.
// Exit status 0 when the dashboard loaded within budget, 1 when it did not,
// 2 when the check is misconfigured.
//
//   THYRON_SYNTHETIC_APP_URL=https://app.staging.example node tests/e2e/synthetic/dashboard-check.mjs
//
// Environment:
//   THYRON_SYNTHETIC_APP_URL          the web application (required)
//   THYRON_SYNTHETIC_SIGN_IN          how to sign in: dev-idp (the development sign-in provider; default).
//                                     A staging or production identity provider needs its own step in
//                                     SIGN_IN below (a dedicated synthetic account and its second factor,
//                                     secrets from the environment's secret store), written once the
//                                     deployment's identity provider is chosen.
//   THYRON_SYNTHETIC_USER             dev-idp: the test user's subject (default idp|author)
//   THYRON_SYNTHETIC_DASHBOARD_PATH   where the dashboard is (default: where sign-in lands)
//   THYRON_SYNTHETIC_READY_SELECTOR   element present once the dashboard has loaded its data
//                                     (default [data-synthetic="dashboard-ready"])
//   THYRON_SYNTHETIC_BUDGET_MS        fail when the whole check takes longer (default 15000)
//   THYRON_SYNTHETIC_TIMEOUT_MS       per-step timeout (default 20000)
//   THYRON_SYNTHETIC_LOCALE, THYRON_SYNTHETIC_TIMEZONE  browser locale and time zone (default: the browser's)
//   THYRON_E2E_CHROMIUM               a pre-installed Chromium (default /opt/pw-browsers/chromium when present)
// Never prints tokens, cookies or the query string of any address.
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

export class ConfigError extends Error {}

/** Sign-in steps by identity provider. Each resolves once the browser is back on the app. */
export const SIGN_IN = {
  async 'dev-idp'(page, cfg, mark) {
    // An app marks its sign-in button [data-synthetic="sign-in"], whatever the page's language; otherwise its English name.
    await page.locator('[data-synthetic="sign-in"]').or(page.getByRole('button', { name: /sign in/i })).first().click({ timeout: cfg.timeoutMs });
    await page.waitForURL((u) => u.pathname === '/authorize', { timeout: cfg.timeoutMs });
    await page.getByRole('heading', { name: 'Choose a test user' }).waitFor({ timeout: cfg.timeoutMs });
    mark('sign_in_page');
    await page.locator(`button[data-sub="${cfg.user.replace(/["\\]/g, '\\$&')}"]`).click({ timeout: cfg.timeoutMs });
    await page.waitForURL((u) => u.origin === cfg.appOrigin && u.pathname !== '/auth/callback', { timeout: cfg.timeoutMs });
  },
};

export function readConfig(env = process.env) {
  const appUrl = env.THYRON_SYNTHETIC_APP_URL;
  if (!appUrl) throw new ConfigError('THYRON_SYNTHETIC_APP_URL is required');
  let u;
  try { u = new URL(appUrl); } catch { throw new ConfigError('THYRON_SYNTHETIC_APP_URL is not a URL'); }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) throw new ConfigError('THYRON_SYNTHETIC_APP_URL must use https (http only on a loopback host)');
  const signIn = env.THYRON_SYNTHETIC_SIGN_IN ?? 'dev-idp';
  if (!Object.hasOwn(SIGN_IN, signIn)) throw new ConfigError(`THYRON_SYNTHETIC_SIGN_IN must be one of ${Object.keys(SIGN_IN).join(', ')}`);
  if (signIn === 'dev-idp' && !loopback) throw new ConfigError('the development sign-in provider is only for local stacks; add a sign-in step for this environment');
  const int = (name, d) => {
    const n = Number(env[name] ?? d);
    if (!Number.isInteger(n) || n < 1) throw new ConfigError(`${name} must be a positive integer`);
    return n;
  };
  return {
    appUrl: u.toString(), appOrigin: u.origin, signIn, user: env.THYRON_SYNTHETIC_USER ?? 'idp|author',
    dashboardPath: env.THYRON_SYNTHETIC_DASHBOARD_PATH ?? null,
    readySelector: env.THYRON_SYNTHETIC_READY_SELECTOR ?? '[data-synthetic="dashboard-ready"]',
    budgetMs: int('THYRON_SYNTHETIC_BUDGET_MS', 15000), timeoutMs: int('THYRON_SYNTHETIC_TIMEOUT_MS', 20000),
    locale: env.THYRON_SYNTHETIC_LOCALE, timezoneId: env.THYRON_SYNTHETIC_TIMEZONE,
    executablePath: env.THYRON_E2E_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined),
  };
}

/** Runs one check. Never throws for a failed check: the result says what failed. */
export async function runDashboardCheck(cfg) {
  const started = performance.now();
  const timings = {};
  const mark = (name) => { timings[name] = Math.round(performance.now() - started); };
  const result = { check: 'NFR-AV-05 authenticated dashboard', app: cfg.appOrigin, started_at: new Date().toISOString(), ok: false, timings_ms: timings };
  const browser = await chromium.launch({ headless: true, ...(cfg.executablePath ? { executablePath: cfg.executablePath } : {}) });
  try {
    const context = await browser.newContext({ ...(cfg.locale ? { locale: cfg.locale } : {}), ...(cfg.timezoneId ? { timezoneId: cfg.timezoneId } : {}) });
    const page = await context.newPage();
    const response = await page.goto(cfg.appUrl, { waitUntil: 'load', timeout: cfg.timeoutMs });
    if (!response || !response.ok()) throw new Error(`the application answered ${response ? response.status() : 'nothing'}`);
    mark('app_shell');
    await SIGN_IN[cfg.signIn](page, cfg, mark);
    mark('signed_in');
    if (cfg.dashboardPath) await page.goto(new URL(cfg.dashboardPath, cfg.appOrigin).toString(), { timeout: cfg.timeoutMs });
    await page.locator(cfg.readySelector).first().waitFor({ state: 'attached', timeout: cfg.timeoutMs });
    mark('dashboard_ready');
    result.total_ms = timings.dashboard_ready;
    result.ok = result.total_ms <= cfg.budgetMs;
    if (!result.ok) result.error = `the dashboard took ${result.total_ms} ms (budget ${cfg.budgetMs} ms)`;
    await context.close();
  } catch (e) {
    result.total_ms = Math.round(performance.now() - started);
    // Playwright messages can quote addresses; keep the first line, without query strings.
    result.error = String(e instanceof Error ? e.message : e).split('\n')[0].replace(/\?[^\s"']*/g, '?…');
  } finally {
    await browser.close();
  }
  return result;
}

async function main() {
  let cfg;
  try { cfg = readConfig(); } catch (e) {
    process.stdout.write(`${JSON.stringify({ check: 'NFR-AV-05 authenticated dashboard', ok: false, error: e.message })}\n`);
    process.exit(e instanceof ConfigError ? 2 : 1);
  }
  const result = await runDashboardCheck(cfg);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exit(result.ok ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
