import { test, expect } from '../../support/fixtures';
import { expectAccessible } from '../../support/a11y';
import { CONTEXT, GHANA_TENANT, go, problemsOf, runsHere, staffPage } from './helpers';

// M18 (E2): the price catalogue, the finance dashboard and a customer's money
// and capacity, against the real API and database (migration 0036).
test.skip(!runsHere, 'staff console suite: run with playwright.global-admin.config.ts');
test.use(CONTEXT);

test('a commercial administrator reads the price catalogue in force, with its bands', async ({ browser, stack }) => {
  const page = await staffPage(browser, stack.appUrl, 'staff|commercial');
  await go(page, 'Price catalogue');
  await expect(page.getByRole('heading', { level: 1, name: 'Price catalogue' })).toBeVisible();
  const versions = page.getByRole('table', { name: 'Price catalogue versions' });
  await expect(versions.getByRole('cell', { name: 'In force', exact: true })).toBeVisible();
  await expectAccessible(page);
  await versions.getByRole('link', { name: 'Version 1' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Version 1' })).toBeVisible();
  for (const section of [/Editions and licence categories/, /Modules/, /Implementation services/, /Managed services/]) {
    await expect(page.getByRole('table', { name: section })).toBeVisible();
  }
  await expect(page.locator('[data-band]').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Publish' })).toHaveCount(0);
  await expectAccessible(page);
  expect(problemsOf(page)).toEqual([]);
  await page.context().close();
});

test('the finance dashboard reports without a reporting currency until one is chosen, and labels the scenarios illustrative', async ({ browser, stack }) => {
  const page = await staffPage(browser, stack.appUrl, 'staff|commercial');
  await go(page, 'Finance');
  await expect(page.getByRole('heading', { level: 1, name: 'Finance' })).toBeVisible();
  await expect(page.getByText(/Illustrative planning assumptions, not forecasts/)).toBeVisible();
  await expect(page.getByRole('table', { name: /^Base:/ })).toBeVisible();
  await expect(page.getByText(/Needs accountant review/).first()).toBeVisible();
  await expectAccessible(page);
  expect(problemsOf(page)).toEqual([]);
  await page.context().close();
});

test('a customer page shows contract money, licence limits with use, and pilots', async ({ browser, stack }) => {
  const page = await staffPage(browser, stack.appUrl, 'staff|commercial', { startPath: `/tenants/${GHANA_TENANT}` });
  await expect(page.getByRole('heading', { level: 1, name: 'Ghana Example Ministry' })).toBeVisible();
  for (const name of ['Contract money', 'Licence limits and use', 'Pilots']) await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
  await expectAccessible(page);
  expect(problemsOf(page)).toEqual([]);
  await page.context().close();
});
