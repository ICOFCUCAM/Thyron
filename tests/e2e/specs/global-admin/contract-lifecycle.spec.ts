import { expectAccessible } from '../../support/a11y';
import { test, expect } from '../../support/fixtures';
import { CONTEXT, GHANA_TENANT, problemsOf, runsHere, staffPage } from './helpers';

// Milestone M18: the contract lifecycle (migration 0035, spec 11 §4, §9, §10.3, §16, §17).
test.skip(!runsHere, 'staff console suite: run with playwright.global-admin.config.ts');
test.use(CONTEXT);

const SHA = 'ab'.repeat(32);

test('a contract shows what it still needs before signature, and a person who is not a named approver cannot approve it', async ({ browser, stack }) => {
  const page = await staffPage(browser, stack.appUrl, 'staff|commercial', { startPath: `/tenants/${GHANA_TENANT}` });
  const reference = `GH-LC-${Date.now()}`;
  await page.getByRole('button', { name: 'Record a contract' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Reference/).fill(reference);
  await dialog.getByLabel(/^Contract type/).selectOption('master_services');
  await dialog.getByRole('button', { name: 'Record contract' }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole('table', { name: 'Contracts' }).getByRole('link', { name: reference }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Contract ${reference}` })).toBeVisible();
  await expect(page.locator('[data-signable="no"]')).toBeVisible();
  await expectAccessible(page);

  await page.getByRole('button', { name: 'Record a document' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Document/).selectOption('master_services_agreement');
  await dialog.getByLabel(/^Where it is kept/).fill(`records/${reference}/msa.pdf`);
  await dialog.getByLabel(/^SHA-256/).fill(SHA);
  await dialog.getByLabel(/^Reason/).fill('Signed copy received');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('table', { name: 'Contract documents' }).getByText('Master Services Agreement')).toBeVisible();

  await page.getByRole('button', { name: 'Record my decision' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Capacity/).selectOption('commercial');
  await dialog.getByRole('button', { name: 'Record decision' }).click();
  await expect(dialog.getByText(/commercial\.(capacity_required|approver_invalid|self_approval)/)).toBeVisible();
  expect(problemsOf(page)).toEqual([]);
  await page.context().close();
});

test('commercial administrators see renewal alerts and the approval matrix', async ({ browser, stack }) => {
  const page = await staffPage(browser, stack.appUrl, 'staff|commercial', { startPath: '/renewals' });
  await expect(page.getByRole('heading', { level: 1, name: 'Renewal alerts' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('navigation', { name: 'Staff console' }).getByRole('link', { name: 'Approvers' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Approval authority' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Authorities' }).getByText('Board or delegate', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Name an approver' })).toHaveCount(0);
  expect(problemsOf(page)).toEqual([]);
  await page.context().close();
});
