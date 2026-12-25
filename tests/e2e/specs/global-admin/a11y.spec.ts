import { expectAccessible } from '../../support/a11y';
import { test, expect } from '../../support/fixtures';
import { CONTEXT, GHANA_ENV, GHANA_TENANT, go, problemsOf, runsHere, screenshotPath, staffPage } from './helpers';

test.skip(!runsHere, 'staff console suite: run with playwright.global-admin.config.ts');
test.use(CONTEXT);

test('every super administrator screen is accessible, in English and in Arabic (right to left)', async ({ browser, stack }) => {
  const page = await staffPage(browser, stack.appUrl, 'staff|super-b', { deviceScaleFactor: 2 });
  await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
  await page.screenshot({ path: screenshotPath('overview.png'), fullPage: true });
  await expectAccessible(page);

  const screens: [string | RegExp, string][] = [['Countries', 'Countries and national environments'], ['Registries', 'Registries'], ['Customers', 'Customers'], ['Approvers', 'Approval authority']];
  for (const [link, title] of screens) {
    await go(page, link);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeFocused();
    await expectAccessible(page);
  }
  for (const tab of ['Connectors', 'Product versions', 'Platform deployments']) {
    await go(page, 'Registries');
    await page.getByRole('tab', { name: tab }).click();
    await expect(page.getByRole('tabpanel')).toBeVisible();
    await expectAccessible(page);
  }
  await go(page, 'Countries');
  await page.getByRole('link', { name: 'Ghana national' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Ghana national' })).toBeVisible();
  for (const tab of ['Configuration', 'Jurisdictions', 'Jurisdiction profiles', 'Availability', 'History']) {
    await page.getByRole('tab', { name: tab }).click();
    await expect(page.getByRole('tabpanel')).toBeVisible();
    await expectAccessible(page);
  }
  await go(page, 'Customers');
  await page.getByRole('link', { name: 'Ghana Example Ministry' }).click();
  await expect(page).toHaveURL(new RegExp(`/tenants/${GHANA_TENANT}$`));
  await expectAccessible(page);

  // Arabic: right to left, still accessible, still keyboard-reachable. The switch is in the account menu (M22 shell).
  await page.getByRole('button', { name: /Account menu/ }).click();
  await page.getByLabel('Language').selectOption('ar');
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await go(page, 'نظرة عامة');
  await expect(page.getByRole('heading', { level: 1, name: 'نظرة عامة' })).toBeVisible();
  await expectAccessible(page);
  await go(page, 'البلدان');
  await page.getByRole('link', { name: 'Ghana national' }).click();
  await expect(page).toHaveURL(new RegExp(`/environments/${GHANA_ENV}$`));
  await expectAccessible(page);
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toBeVisible();
  expect(problemsOf(page)).toEqual([]);
  await page.context().close();
});

test('commercial and national administrator screens are accessible', async ({ browser, stack }) => {
  const commercial = await staffPage(browser, stack.appUrl, 'staff|commercial');
  await expect(commercial.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
  await expectAccessible(commercial);
  for (const link of ['Customers', 'Deployment registrations']) {
    await go(commercial, link);
    await expect(commercial.locator('h1')).toBeFocused();
    await expectAccessible(commercial);
  }
  await go(commercial, 'Customers');
  await commercial.getByRole('link', { name: 'Ghana Example Ministry' }).click();
  await expect(commercial.getByRole('heading', { level: 2, name: 'Contracts' })).toBeVisible();
  await expectAccessible(commercial);
  await commercial.context().close();

  const national = await staffPage(browser, stack.appUrl, 'staff|national-gh');
  await expect(national.getByText('National administrator').first()).toBeVisible();
  await expect(national.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
  await expectAccessible(national);
  await national.context().close();
});
