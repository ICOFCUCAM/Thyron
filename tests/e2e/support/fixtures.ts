import { test as base, expect } from '@playwright/test';

export interface StackUrls {
  /** Origin of the app under test. */
  appUrl: string;
  /** Origin of core-api. */
  apiUrl: string;
  /** Issuer of the development sign-in provider. */
  issuer: string;
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set: run the suite through playwright.config.ts (global setup starts the stack)`);
  return v;
}

/** Fails the test on any Content-Security-Policy violation or uncaught page error. */
export const test = base.extend<{ stack: StackUrls; pageProblems: string[] }>({
  stack: async ({}, use) => {
    await use({ appUrl: required('THYRON_E2E_APP_URL'), apiUrl: required('THYRON_E2E_API_URL'), issuer: required('THYRON_E2E_ISSUER') });
  },
  pageProblems: [async ({ page }, use) => {
    const problems: string[] = [];
    page.on('console', (m) => { if (/Content Security Policy|Refused to/.test(m.text())) problems.push(`console: ${m.text()}`); });
    page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    await use(problems);
    expect(problems, 'the page reported CSP violations or errors').toEqual([]);
  }, { auto: true }],
});

export { expect };
