import type { FullConfig } from '@playwright/test';
import { startStack } from './support/stack';

/** Starts the stack once for the run; the returned function stops it (Playwright calls it as the teardown). */
export default async function globalSetup(_config: FullConfig) {
  const stack = await startStack();
  // Workers read these (support/fixtures.ts); the synthetic check reads THYRON_SYNTHETIC_*.
  process.env.THYRON_E2E_APP_URL = stack.appUrl;
  process.env.THYRON_E2E_API_URL = stack.apiUrl;
  process.env.THYRON_E2E_ISSUER = stack.issuer;
  process.env.THYRON_E2E_WEB_SERVER_USED = stack.webServer;
  process.stdout.write(`e2e stack: app ${stack.appUrl} (${stack.webServer}), API ${stack.apiUrl}, sign-in ${stack.issuer}, database ${stack.database}\n`);
  return async () => { await stack.close(); };
}
