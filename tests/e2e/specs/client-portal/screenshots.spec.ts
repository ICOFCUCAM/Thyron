import { join } from 'node:path';
import { signInAs } from '../../support/auth';
import { expect, test } from '../../support/fixtures';

/**
 * Review screenshots of the client portal (apps/client-portal/docs/screenshots),
 * taken only when THYRON_E2E_SCREENSHOTS names the folder. Run after
 * editorial-flow.spec.ts in the same run (--workers 1) so that the
 * publishing view has a job.
 */
const OUT = process.env.THYRON_E2E_SCREENSHOTS;

test.skip(!OUT, 'set THYRON_E2E_SCREENSHOTS to the output folder');
test.use({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, locale: 'en-GH', timezoneId: 'Africa/Accra' });

test('screenshots: dashboard, editorial studio, publishing, Arabic', async ({ browser, page, stack }) => {
  test.setTimeout(60_000);
  const shot = (name: string) => page.screenshot({ path: join(OUT!, name), fullPage: true });
  await signInAs(page, stack.appUrl, 'idp|reviewer');
  await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
  await shot('dashboard.png');

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Editorial Studio' }).click();
  await expect(page.getByRole('table')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await shot('editorial-studio.png');

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Publishing' }).click();
  const job = page.locator('.cp-job').first();
  await job.locator('summary').click();
  await expect(job.getByRole('table')).toBeVisible();
  await shot('publishing.png');

  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, locale: 'ar', timezoneId: 'Africa/Accra' });
  const ar = await context.newPage();
  await signInAs(ar, stack.appUrl, 'idp|reviewer');
  await expect(ar.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
  await ar.getByRole('navigation', { name: 'الرئيسية' }).getByRole('link', { name: 'استوديو التحرير' }).click();
  await expect(ar.getByRole('table')).toBeVisible();
  await ar.waitForLoadState('networkidle');
  await ar.screenshot({ path: join(OUT!, 'editorial-studio-ar.png'), fullPage: true });
  await context.close();
});
