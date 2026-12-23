import { test, expect } from '../../support/fixtures';
import { CONTEXT, GHANA_ENV, GHANA_TENANT, problemsOf, runsHere, staffPage } from './helpers';

// Milestone M15: the certified-partner programme (fixtures/staff/staff.sql: Accra Integration Ltd, synthetic).
test.skip(!runsHere, 'staff console suite: run with playwright.global-admin.config.ts');
test.use(CONTEXT);

const PARTNER = 'f5000000-0000-4000-8000-000000000001';

test('a super administrator proposes a certification and cannot issue it alone (two-person rule)', async ({ browser, stack }) => {
  const page = await staffPage(browser, stack.appUrl, 'staff|super-a', { startPath: '/partners' });
  await expect(page.getByRole('heading', { level: 1, name: 'Certified partners' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Certifications expiring soon' }).locator('[data-live-arrangements]')).toHaveCount(1);
  await page.getByRole('link', { name: 'Accra Integration Ltd' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Accra Integration Ltd' })).toBeVisible();
  await page.getByRole('button', { name: 'Propose a certification' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Scope/).selectOption('support');
  await dialog.getByLabel(/^Level/).selectOption('professional');
  await dialog.getByLabel('Standard').check();
  const today = new Date();
  const fill = async (group: RegExp, d: Date) => {
    const g = dialog.getByRole('group', { name: group });
    await g.getByRole('textbox', { name: 'Day' }).fill(String(d.getUTCDate()));
    await g.getByRole('textbox', { name: 'Month' }).fill(String(d.getUTCMonth() + 1));
    await g.getByRole('textbox', { name: 'Year' }).fill(String(d.getUTCFullYear()));
  };
  await fill(/^Valid from/, today);
  await fill(/^Expires on/, new Date(today.getTime() + 300 * 86400000));
  await dialog.getByLabel(/^Evidence reference/).fill(`cert://e2e/accra-integration/support/${Date.now()}`);
  await dialog.getByLabel(/^Issuer/).fill('THYRON Partner Assurance');
  await dialog.getByRole('button', { name: 'Propose' }).click();
  await expect(dialog).toBeHidden();
  const certs = page.getByRole('table', { name: /Certification records/ });
  await expect(certs.locator('[data-certification-status="pending"]')).toHaveCount(1);
  await certs.getByRole('button', { name: 'Issue' }).click();
  const issue = page.getByRole('dialog');
  await issue.getByLabel(/^Reason/).fill('Assessment reviewed');
  await issue.getByRole('button', { name: 'Issue' }).click();
  await expect(issue.getByText('partner.second_person_required')).toBeVisible();
  expect(problemsOf(page)).toEqual([]);
  await page.context().close();
});

test('a commercial administrator assigns a certified partner, and is refused one not certified for the scope', async ({ browser, stack }) => {
  const page = await staffPage(browser, stack.appUrl, 'staff|commercial', { startPath: `/support-arrangements?partner=${PARTNER}` });
  await expect(page.getByRole('heading', { level: 1, name: 'Support arrangements' })).toBeVisible();
  const assign = async (scope: string) => {
    await page.getByRole('button', { name: 'Assign a partner' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(/^Partner/).selectOption(PARTNER);
    await dialog.getByLabel(/^National environment/).selectOption(GHANA_ENV);
    await dialog.getByLabel(/^Customer/).selectOption(GHANA_TENANT);
    await dialog.getByLabel(scope).check();
    const today = new Date();
    const g = dialog.getByRole('group', { name: /^Starts on/ });
    await g.getByRole('textbox', { name: 'Day' }).fill(String(today.getUTCDate()));
    await g.getByRole('textbox', { name: 'Month' }).fill(String(today.getUTCMonth() + 1));
    await g.getByRole('textbox', { name: 'Year' }).fill(String(today.getUTCFullYear()));
    await dialog.getByRole('button', { name: 'Assign' }).click();
    return dialog;
  };
  const refused = await assign('Sovereign operation');
  await expect(refused.getByText('partner.not_certified')).toBeVisible();
  await refused.getByRole('button', { name: 'Cancel' }).click();
  const ok = await assign('Installation');
  await expect(ok).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: 'Support by Accra Integration Ltd' })).toBeVisible();
  await expect(page.locator('[data-cover="covered"]')).toBeVisible();
  expect(problemsOf(page)).toEqual([]);
  await page.context().close();
});
