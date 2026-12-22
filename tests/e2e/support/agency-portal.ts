import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { expectAccessible } from './a11y';
import { REPO } from './stack';

/**
 * Support for the agency portal's specs (specs/agency-portal). They run only
 * when the app under test is the agency portal:
 *   THYRON_E2E_APP_DIR=apps/agency-portal/dist THYRON_E2E_DB=thyron_e2e_agency npx playwright test specs/agency-portal --trace off
 */
export const IS_AGENCY_PORTAL = /agency-portal/.test(process.env.THYRON_E2E_APP_DIR ?? '');
export const OWNER = 'idp|agency-owner';

/** The scheduled job of tests/e2e/fixtures/agency-portal/seed.sql: two days ahead at 10:00 UTC. */
export const SCHEDULED_JOB_ID = 'a0000000-0000-0000-0000-0000000013a3';

/**
 * Applies the agency portal fixtures (a tenant owner and a scheduled
 * publication) to the stack's database, as the PostgreSQL superuser the
 * stack itself uses. Idempotent.
 */
export function applyAgencyFixtures() {
  const database = process.env.THYRON_E2E_DB ?? 'thyron_e2e';
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', database, '-f', join(REPO, 'tests/e2e/fixtures/agency-portal/seed.sql')],
    { stdio: ['ignore', 'ignore', 'pipe'] });
}

/** Waits for the dashboard to have loaded everything it shows (the synthetic check's selector). */
export async function dashboardReady(page: Page) {
  await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible({ timeout: 20_000 });
}

/** Follows a link in the portal's main navigation and waits for the page heading. */
export async function openSection(page: Page, link: string | RegExp, heading: string | RegExp = link) {
  await page.getByRole('navigation').getByRole('link', { name: link }).click();
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
}

/**
 * expectAccessible once CSS transitions have finished: axe measures colour
 * contrast mid-transition otherwise (a button that has just become pressed).
 */
export async function accessible(page: Page) {
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));
  await expectAccessible(page);
}
