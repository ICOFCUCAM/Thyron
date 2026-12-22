import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from '../support/fixtures';

/** The NFR-AV-05 synthetic check, run as it will run against staging: a separate process, one JSON line out. */
const SCRIPT = join(__dirname, '../synthetic/dashboard-check.mjs');

function run(env: Record<string, string>) {
  const r = spawnSync(process.execPath, [SCRIPT], { env: { PATH: process.env.PATH ?? '', ...(process.env.THYRON_E2E_CHROMIUM ? { THYRON_E2E_CHROMIUM: process.env.THYRON_E2E_CHROMIUM } : {}), ...env }, encoding: 'utf8', timeout: 60_000 });
  return { status: r.status, result: JSON.parse(r.stdout.trim().split('\n').pop() ?? '{}') };
}

test('the synthetic check signs in, loads the dashboard and reports timings', async ({ stack }) => {
  test.setTimeout(60_000);
  const { status, result } = run({ THYRON_SYNTHETIC_APP_URL: stack.appUrl, THYRON_SYNTHETIC_TIMEZONE: 'Africa/Douala', THYRON_SYNTHETIC_LOCALE: 'fr-CM' });
  expect(result).toMatchObject({ ok: true, app: stack.appUrl });
  expect(status).toBe(0);
  for (const k of ['app_shell', 'sign_in_page', 'signed_in', 'dashboard_ready']) expect(result.timings_ms[k]).toBeGreaterThanOrEqual(0);
  expect(result.total_ms).toBe(result.timings_ms.dashboard_ready);
});

test('the synthetic check fails when the dashboard does not load, and on bad configuration', async ({ stack }) => {
  test.setTimeout(60_000);
  const late = run({ THYRON_SYNTHETIC_APP_URL: stack.appUrl, THYRON_SYNTHETIC_READY_SELECTOR: '#never-there', THYRON_SYNTHETIC_TIMEOUT_MS: '1500' });
  expect(late.status).toBe(1);
  expect(late.result.ok).toBe(false);
  expect(late.result.error).toBeTruthy();
  const bad = run({ THYRON_SYNTHETIC_APP_URL: 'http://app.example' });
  expect(bad.status).toBe(2);
  const devIdpRemote = run({ THYRON_SYNTHETIC_APP_URL: 'https://app.staging.example' });
  expect(devIdpRemote.status).toBe(2);
  expect(devIdpRemote.result.error).toMatch(/only for local stacks/);
});
