import { signInAs } from '../../support/auth';
import { accessible as expectAccessible, applyAgencyFixtures, dashboardReady, IS_AGENCY_PORTAL, openSection, OWNER, SCHEDULED_JOB_ID } from '../../support/agency-portal';
import { expect, test } from '../../support/fixtures';

/**
 * The agency portal against the real API, database and development sign-in
 * provider: a tenant owner invites a member, registers an account and finds
 * the scheduled publication in the Campaign Calendar. Accessibility (WCAG 2.2
 * AA, no serious or critical violation) is checked on every screen.
 */
test.skip(!IS_AGENCY_PORTAL, 'runs against apps/agency-portal (THYRON_E2E_APP_DIR)');
test.beforeAll(() => applyAgencyFixtures());
// A Ghanaian administrator: the session's time zone and region, not the server's.
test.use({ locale: 'en-GH', timezoneId: 'Africa/Accra' });

test('a tenant owner invites a member, registers an account and sees the scheduled job in the calendar', async ({ page, stack }) => {
  test.setTimeout(90_000);
  await signInAs(page, stack.appUrl, OWNER);
  await dashboardReady(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Upcoming scheduled publications' })).toBeVisible();
  const upcoming = page.getByRole('link', { name: /Ministry of Information/ }).first();
  await expect(upcoming).toBeVisible();
  await expectAccessible(page);

  // People: invite a content creator to the Communications workspace.
  await openSection(page, 'People');
  await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeFocused();
  await expectAccessible(page);
  await page.getByLabel('Show people for').selectOption({ label: 'Communications' });
  await page.getByRole('button', { name: 'Invite someone' }).click();
  const invite = page.getByRole('dialog');
  await expect(invite).toBeVisible();
  await invite.getByLabel('E-mail address').fill('new.member@a.test');
  await invite.getByLabel('Role').selectOption({ label: 'Content creator' });
  await expectAccessible(page);
  await invite.getByRole('button', { name: 'Create invitation' }).click();
  const token = page.getByTestId('invitation-token');
  await expect(token).toBeVisible();
  expect((await token.textContent())?.length ?? 0).toBeGreaterThan(20);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('table', { name: /invitations/i }).getByText('new.member@a.test')).toBeVisible();

  // Account Manager: register an account (all checks are the API's).
  await openSection(page, 'Account Manager');
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Register account', exact: true }).click();
  const reg = page.getByRole('dialog');
  await reg.locator('#acc-ws').selectOption({ label: 'Communications' });
  await reg.locator('#acc-pf').selectOption({ index: 1 });
  await reg.locator('#acc-name').fill('Regional Office News');
  await reg.locator('#acc-type').selectOption({ label: 'Official page' });
  await reg.locator('#acc-identity').fill('@regional-office-news');
  await reg.getByRole('button', { name: 'Register', exact: true }).click();
  await expect(reg).toBeHidden();
  const row = page.getByRole('link', { name: 'Regional Office News' });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Regional Office News' })).toBeVisible();
  await expectAccessible(page);

  // Campaign Calendar: the scheduled job, in the month and week views, opens its publishing detail.
  await openSection(page, 'Campaign Calendar');
  await expect(page.getByText(/publications? in this period/)).toBeVisible();
  await expectAccessible(page);
  const item = page.locator(`a[href$="/jobs/a0000000-0000-0000-0000-00000000a001/${SCHEDULED_JOB_ID}"]`);
  // Two days ahead may be next month: move forward until it shows, by keyboard.
  if (!(await item.isVisible())) {
    await page.getByRole('button', { name: 'Next month' }).focus();
    await page.keyboard.press('Enter');
  }
  await expect(item).toBeVisible();
  await expect(item).toContainText('10:00');
  await page.getByRole('button', { name: 'Week', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Week', exact: true })).toHaveAttribute('aria-pressed', 'true');
  if (!(await item.isVisible())) await page.getByRole('button', { name: 'Next week' }).click();
  await expect(item).toBeVisible();
  await expectAccessible(page);
  await item.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Publishing detail' })).toBeVisible();
  await expect(page.getByText('Queued').first()).toBeVisible();
  await expectAccessible(page);

  // Organisation structure (tenant owner).
  await openSection(page, 'Organisation');
  await expectAccessible(page);
});

test('the dashboard is ready for a content creator who holds only workspace roles (the synthetic user)', async ({ page, stack }) => {
  await signInAs(page, stack.appUrl, 'idp|author');
  await dashboardReady(page);
  await expect(page.getByRole('navigation').getByRole('link', { name: 'People' })).toHaveCount(0);
  await expectAccessible(page);
});

test('every screen works right to left in Arabic', async ({ page, stack }) => {
  test.setTimeout(90_000);
  await signInAs(page, stack.appUrl, OWNER);
  await dashboardReady(page);
  // The language switch is in the account menu (M22 shell).
  await page.getByRole('button', { name: /Account menu/ }).click();
  await page.getByRole('combobox', { name: 'Language' }).selectOption('ar');
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.getByRole('heading', { level: 1, name: 'لوحة المعلومات' })).toBeVisible();
  await dashboardReady(page);
  await expectAccessible(page);
  for (const [link, heading] of [['المؤسسة', 'المؤسسة'], ['الأشخاص', 'الأشخاص'], ['إدارة الحسابات', 'إدارة الحسابات'], ['تقويم الحملات', 'تقويم الحملات']] as const) {
    await openSection(page, link, heading);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expectAccessible(page);
  }
  // The calendar grid starts on the inline start (the right) in RTL.
  const headers = page.locator('table.app-cal thead th');
  const first = await headers.first().boundingBox();
  const last = await headers.last().boundingBox();
  expect(first && last && first.x > last.x).toBe(true);
});

test('signing out returns to the sign-in page', async ({ page, stack }) => {
  await signInAs(page, stack.appUrl, OWNER);
  await dashboardReady(page);
  await page.getByRole('button', { name: /Account menu/ }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible({ timeout: 15_000 });
  await expectAccessible(page);
});

test('the owner reads the licence and usage against the real API, with no price (M18)', async ({ page, stack }) => {
  await signInAs(page, stack.appUrl, OWNER);
  await dashboardReady(page);
  await openSection(page, 'Licence and usage');
  await expect(page.getByRole('heading', { level: 1, name: 'Licence and usage' })).toBeFocused();
  await expect(page.getByText(/API requests allowed per minute/)).toBeVisible();
  await expect(page.locator('main')).not.toContainText(/_minor|price_/);
  await expectAccessible(page);
});
