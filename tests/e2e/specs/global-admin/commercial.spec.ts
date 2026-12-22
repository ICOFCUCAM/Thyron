import { test, expect } from '../../support/fixtures';
import { CONTEXT, GHANA_TENANT, problemsOf, runsHere, staffPage, TESTLAND_LICENCE } from './helpers';

test.skip(!runsHere, 'staff console suite: run with playwright.global-admin.config.ts');
test.use(CONTEXT);

test('a commercial administrator records a contract and sees the country\'s currency', async ({ browser, stack }) => {
  const page = await staffPage(browser, stack.appUrl, 'staff|commercial', { startPath: `/tenants/${GHANA_TENANT}` });
  await expect(page.getByRole('heading', { level: 1, name: 'Ghana Example Ministry' })).toBeVisible();
  await page.getByRole('button', { name: 'Record a contract' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel(/Currency/)).toHaveCount(0);
  await dialog.getByLabel(/^Reference/).fill(`GH-MSA-${Date.now()}`);
  await dialog.getByLabel(/^Contract type/).selectOption('master_services');
  await dialog.getByLabel(/^Approval authority/).selectOption('commercial_and_legal');
  await dialog.getByRole('button', { name: 'Record contract' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: /recorded in GHS/ })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Contracts' }).locator('[data-contract-currency="GHS"]')).toHaveCount(1);
  expect(problemsOf(page)).toEqual([]);
  await page.context().close();
});

test('a deployment registration outside the country\'s AI regions is refused with commercial.residency_violation', async ({ browser, stack }) => {
  const page = await staffPage(browser, stack.appUrl, 'staff|commercial', { startPath: '/registrations' });
  await expect(page.getByRole('heading', { level: 1, name: 'Deployment registrations' })).toBeVisible();
  await page.getByRole('button', { name: 'Register a deployment' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Licence/).selectOption(TESTLAND_LICENCE);
  await dialog.getByLabel(/^Deployment model/).selectOption('vendor_operated');
  await dialog.getByLabel(/^Technical mode/).selectOption('shared_cloud');
  for (const l of ['Data storage locations', 'Processing locations', 'Backup locations', 'Access locations']) await dialog.getByLabel(new RegExp(`^${l}`)).fill('test-region');
  await dialog.getByLabel(/^AI processing locations/).fill('elsewhere-1');
  await dialog.getByLabel(/^THYRON access/).selectOption('just_in_time');
  await dialog.getByRole('button', { name: 'Register deployment' }).click();
  await expect(dialog.getByText('commercial.residency_violation')).toBeVisible();
  await expect(dialog.getByText(/Reference:/)).toBeVisible();
  expect(problemsOf(page)).toEqual([]);
  await page.context().close();
});
