import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/**
 * The public website suite (apps/web): the built static site served by its own
 * nginx configuration (apps/web/nginx, through apps/web/scripts/serve-local.mjs),
 * no API, database or sign-in provider. Every page in every language: renders,
 * no console errors or failed requests, axe WCAG 2.2 AA, right to left for
 * Arabic, keyboard use, real 404s and no cookies.
 *
 *   THYRON_WEB_SITE_URL=http://127.0.0.1:18080 THYRON_WEB_INDEXING=allow npm run build -w @thyron/web
 *   cd tests/e2e && npx playwright test -c playwright.web.config.ts --trace off
 *
 * THYRON_E2E_WEB_PORT changes the port (build with the matching site URL).
 * THYRON_E2E_WEB_SHOTS=<directory> also saves full-page screenshots there.
 */
process.env.THYRON_E2E_WEB_SITE = '1';
const port = Number(process.env.THYRON_E2E_WEB_PORT ?? 18080);

export default defineConfig({
  ...base,
  globalSetup: undefined,
  testDir: './specs/web',
  workers: 2,
  outputDir: 'test-results/web',
  use: { ...base.use, baseURL: `http://127.0.0.1:${port}` },
  webServer: {
    command: `node ${resolve(__dirname, '../../apps/web/scripts/serve-local.mjs')} ${port}`,
    url: `http://127.0.0.1:${port}/healthz`,
    reuseExistingServer: false,
    timeout: 20_000,
  },
});
