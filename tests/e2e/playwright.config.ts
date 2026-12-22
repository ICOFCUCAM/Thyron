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
  expect: { timeout: 10_000 },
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
