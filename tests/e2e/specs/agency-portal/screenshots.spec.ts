import { join } from 'node:path';
import { signInAs } from '../../support/auth';
import { applyAgencyFixtures, dashboardReady, IS_AGENCY_PORTAL, openSection, OWNER, SCHEDULED_JOB_ID } from '../../support/agency-portal';
import { REPO } from '../../support/stack';
import { expect, test } from '../../support/fixtures';

/**
 * Re-takes the agency portal's review screenshots (apps/agency-portal/docs/screenshots):
 *   THYRON_E2E_SCREENSHOTS=1 THYRON_E2E_APP_DIR=apps/agency-portal/dist THYRON_E2E_DB=thyron_e2e_agency \
 *     npx playwright test specs/agency-portal/screenshots.spec.ts --trace off
 */
const OUT = join(REPO, 'apps/agency-portal/docs/screenshots');
test.skip(!IS_AGENCY_PORTAL || process.env.THYRON_E2E_SCREENSHOTS !== '1', 'set THYRON_E2E_SCREENSHOTS=1 to re-take the screenshots');
test.beforeAll(() => applyAgencyFixtures());
test.use({ locale: 'en-GH', timezoneId: 'Africa/Accra', viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });

test('dashboard, Account Manager and Campaign Calendar', async ({ page, stack }) => {
  test.setTimeout(60_000);
  await signInAs(page, stack.appUrl, OWNER);
  await dashboardReady(page);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(OUT, 'dashboard.png'), fullPage: true });
  await openSection(page, 'Account Manager');
  await expect(page.getByRole('table', { name: /accounts?$/ })).toBeVisible();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(OUT, 'account-manager.png'), fullPage: true });
  await openSection(page, 'Campaign Calendar');
  const item = page.locator(`a[href$="/${SCHEDULED_JOB_ID}"]`);
  await expect(page.getByText(/in this period/)).toBeVisible();
  if (!(await item.isVisible())) await page.getByRole('button', { name: 'Next month' }).click();
  await expect(item).toBeVisible();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(OUT, 'campaign-calendar.png'), fullPage: true });
});
