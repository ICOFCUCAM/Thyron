#!/usr/bin/env node
// Page-load timing budgets of the built web applications (M22 workstream C; specification 20 §15.1).
//
//   node tools/perf/page-timing.mjs [--json] [--runs N] [--dist DIR] app [app ...]
//
// Serves apps/<app>/dist with the real web server (infra/web: start.sh and
// nginx, so the same caching and compression as production), opens it in
// Chromium with the network and CPU throttling of tools/perf/budgets.json,
// and measures a first visit (empty cache) and a repeat visit: first
// contentful paint, largest contentful paint, and "ready", the time until
// the sign-in page's button can be used (the first page every visitor sees).
// The median of N runs (default 3) is compared with the budget; exits 1 when
// over. Needs nginx and envsubst, and Playwright: from tests/e2e (npm ci
// there) or PLAYWRIGHT_MODULE. Pages behind sign-in are measured in
// production by the page-speed beacon (RUM), not here.
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');

function playwright() {
  const req = createRequire(join(ROOT, 'tests', 'e2e', 'package.json'));
  return req(process.env.PLAYWRIGHT_MODULE ?? '@playwright/test');
}

const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

async function serve(dist) {
  const dir = mkdtempSync(join(tmpdir(), 'thyron-perf-'));
  const port = await freePort();
  const run = join(dir, 'run');
  // nginx's workers run as another user: they must be able to read the runtime directory.
  chmodSync(dir, 0o755);
  mkdirSync(run);
  chmodSync(run, 0o777);
  // A loopback API and identity provider that nobody answers: the first page needs neither.
  const env = { PATH: process.env.PATH, THYRON_RUNTIME_DIR: run, THYRON_WEB_ROOT: dist, THYRON_WEB_TEMPLATES: join(ROOT, 'infra', 'web'), THYRON_WEB_PORT: String(port),
    THYRON_API_BASE_URL: 'http://127.0.0.1:9/api/v1', THYRON_OIDC_ISSUER: 'http://127.0.0.1:9/issuer', THYRON_OIDC_CLIENT_ID: 'thyron-perf' };
  const proc = spawn('sh', [join(ROOT, 'infra', 'web', 'start.sh')], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  proc.stderr.on('data', (d) => { err += d; });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${url}/healthz`)).ok) return { url, close: () => { proc.kill(); rmSync(dir, { recursive: true, force: true }); } }; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill();
  throw new Error(`the web server did not start: ${err}`);
}

/** The visible, enabled sign-in button: the moment the first page can be used. */
const READY = 'button[data-synthetic="sign-in"], .thy-signin button, main button';

async function measure(browser, url, throttling) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: throttling.latencyMs,
    downloadThroughput: (throttling.downloadKbps * 1000) / 8, uploadThroughput: (throttling.uploadKbps * 1000) / 8 });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttling.cpuSlowdown });
  await page.addInitScript(() => {
    window.__lcp = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
  });
  const visit = async () => {
    const t0 = Date.now();
    await page.goto(url, { waitUntil: 'commit' });
    await page.locator(READY).first().waitFor({ state: 'visible', timeout: 30000 });
    const ready = Date.now() - t0;
    await page.waitForLoadState('load');
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null;
      const nav = performance.getEntriesByType('navigation')[0];
      const bytes = performance.getEntriesByType('resource').reduce((a, r) => a + (r.transferSize || 0), nav?.transferSize ?? 0);
      return { fcp, lcp: window.__lcp || null, load: nav?.loadEventEnd ?? null, ttfb: nav?.responseStart ?? null, transferredKb: bytes / 1000 };
    });
    return { ready, ...Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v === null ? null : Math.round(v)])) };
  };
  const cold = await visit();
  const warm = await visit();
  await context.close();
  return { cold, warm };
}

const median = (xs) => { const s = xs.filter((x) => x !== null).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

export async function timeApp(app, { runs = 3, dist = join(ROOT, 'apps', app, 'dist'), throttling }) {
  const { chromium } = playwright();
  const server = await serve(resolve(dist));
  const browser = await chromium.launch(process.env.THYRON_E2E_CHROMIUM ? { executablePath: process.env.THYRON_E2E_CHROMIUM } : {});
  try {
    const samples = [];
    for (let i = 0; i < runs; i++) samples.push(await measure(browser, `${server.url}/`, throttling));
    const pick = (visit) => Object.fromEntries(['ready', 'fcp', 'lcp', 'load', 'ttfb', 'transferredKb'].map((k) => [k, median(samples.map((s) => s[visit][k]))]));
    return { cold: pick('cold'), warm: pick('warm'), runs };
  } finally {
    await browser.close();
    server.close();
  }
}

async function main(argv) {
  const budgets = JSON.parse(readFileSync(join(HERE, 'budgets.json'), 'utf8'));
  const json = argv.includes('--json');
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const runs = Number(opt('--runs') ?? 3);
  const dist = opt('--dist');
  const apps = argv.filter((a, i) => !a.startsWith('--') && !['--runs', '--dist'].includes(argv[i - 1]));
  if (!apps.length) { console.error('name the applications to time'); return 2; }
  const results = {};
  const failures = [];
  for (const app of apps) {
    const r = await timeApp(app, { runs, dist: dist ? join(dist, app) : undefined, throttling: budgets.throttling });
    results[app] = r;
    for (const visit of ['cold', 'warm']) {
      for (const [k, limit] of Object.entries(budgets.apps[app]?.timing?.[visit] ?? {})) {
        if (r[visit][k] !== null && r[visit][k] > limit) failures.push(`${app} ${visit} ${k} ${r[visit][k]} ms is over the budget of ${limit} ms`);
      }
    }
    if (!json) console.log(`${app}: cold ${JSON.stringify(r.cold)}; warm ${JSON.stringify(r.warm)} (median of ${runs})`);
  }
  if (json) console.log(JSON.stringify({ throttling: budgets.throttling, results, failures }, null, 2));
  failures.forEach((f) => console.error(`over budget: ${f}`));
  return failures.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e); process.exit(2); });
