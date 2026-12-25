import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

/**
 * THYRON end-to-end suite. Chromium: the browser Playwright installs, or a
 * pre-installed one named by THYRON_E2E_CHROMIUM (default /opt/pw-browsers/chromium
 * when present). Run with `npx playwright test --trace off` (see README.md).
 */
const preinstalled = process.env.THYRON_E2E_CHROMIUM ?? '/opt/pw-browsers/chromium';

export default defineConfig({
  testDir: './specs',
  globalSetup: './global-setup.ts',
  fullyParallel: false,
  workers: 2,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 30_000,
  // A dashboard after sign-in loads many things at once; on a loaded CI runner it has taken over 10 s
  // (the agency helper already waits 20 s). A failing expectation still fails, only later.
  expect: { timeout: 20_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]] : 'list',
  outputDir: 'test-results/artifacts',
  use: {
    trace: 'off',
    screenshot: 'only-on-failure',
    // No locale or time zone is assumed: tests set one when they need it.
    launchOptions: existsSync(preinstalled) ? { executablePath: preinstalled } : {},
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], locale: undefined, timezoneId: undefined } }],
});
