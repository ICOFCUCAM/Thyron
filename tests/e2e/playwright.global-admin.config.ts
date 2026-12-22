import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/**
 * The staff console suite (apps/global-admin): the same stack with the global
 * control plane switched on (THYRON_E2E_STAFF=1, support/staff.ts), the built
 * console as the app under test, and only specs/global-admin.
 *
 *   npm run build -w @thyron/global-admin
 *   cd tests/e2e && npx playwright test -c playwright.global-admin.config.ts --trace off
 */
process.env.THYRON_E2E_STAFF = '1';
process.env.THYRON_E2E_DB ??= 'thyron_e2e_admin';
process.env.THYRON_E2E_APP_DIR ??= resolve(__dirname, '../../apps/global-admin/dist');

export default defineConfig({
  ...base,
  testDir: './specs/global-admin',
  // The specs change shared state in order (a draft, then its approval): one worker.
  workers: 1,
  timeout: 60_000,
  outputDir: 'test-results/global-admin',
});
