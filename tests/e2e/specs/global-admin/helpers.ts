import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Browser, type Page } from '@playwright/test';
import { signInAs } from '../../support/auth';
import { staffEnabled } from '../../support/staff';

export const GHANA_ENV = 'e0000000-0000-4000-8000-0000000000a1';
export const GHANA_TENANT = 'a1000000-0000-4000-8000-000000000000';
export const TESTLAND_LICENCE = 'a0000000-0000-0000-0000-0000000e0001';
export const SCREENSHOTS = resolve(__dirname, '../../../../apps/global-admin/docs/screenshots');

/** The staff specs need the staff side of the stack (playwright.global-admin.config.ts). */
export const runsHere = staffEnabled();

/** Every staff page: explicit language and time zone, nothing assumed. */
export const CONTEXT = { locale: 'en', timezoneId: 'Africa/Accra' } as const;

export async function signInStaff(page: Page, appUrl: string, sub: string, startPath = '/') {
  await signInAs(page, appUrl, sub, { startPath });
  await expect(page.getByRole('note', { name: 'Staff console notice' })).toBeVisible();
}

export async function staffPage(browser: Browser, appUrl: string, sub: string, opts: { startPath?: string; deviceScaleFactor?: number } = {}) {
  const context = await browser.newContext({ ...CONTEXT, deviceScaleFactor: opts.deviceScaleFactor ?? 1 });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('console', (m) => { if (/Content Security Policy|Refused to/.test(m.text())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  (page as Page & { problems?: string[] }).problems = problems;
  await signInStaff(page, appUrl, sub, opts.startPath);
  return page;
}

/** In-app navigation keeps the in-memory sign-in (a reload would end it). */
export async function go(page: Page, linkName: string | RegExp) {
  await page.getByRole('link', { name: linkName }).first().click();
}

export function screenshotPath(name: string) {
  mkdirSync(SCREENSHOTS, { recursive: true });
  return resolve(SCREENSHOTS, name);
}

/** CSP violations and page errors seen by a page made with staffPage. */
export function problemsOf(page: Page): string[] {
  return (page as Page & { problems?: string[] }).problems ?? [];
}
