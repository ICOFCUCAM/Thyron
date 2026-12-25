import type { Page } from '@playwright/test';
import { expectAccessible } from '../../support/a11y';
import { signInAs } from '../../support/auth';
import { expect, test } from '../../support/fixtures';

// These specs need the client portal: THYRON_E2E_APP_DIR=apps/client-portal/dist.
test.skip(!/client-portal/.test(process.env.THYRON_E2E_APP_DIR ?? ''), 'runs against apps/client-portal (THYRON_E2E_APP_DIR)');

/**
 * Every screen of the client portal, signed in as an editorial manager of
 * tenant A, with axe-core (WCAG 2.2 AA; serious and critical fail), then an
 * Arabic (right-to-left, beta) pass. The browser is in Accra; the app takes
 * its zone and languages from the session, never from a compiled default.
 */
const SEEDED_ITEM = '/content/a0000000-0000-0000-0000-00000000c001';
const SCREENS: [path: string, heading: RegExp | string][] = [
  ['/', 'Dashboard'],
  ['/content', 'Editorial Studio'],
  ['/content/new', 'New draft'],
  ['/publishing', 'Publishing'],
  ['/accounts', 'Accounts'],
  ['/analytics', 'Analytics Studio'],
  ['/incidents', 'Incidents'],
  ['/compliance', 'Compliance'],
  ['/settings', 'Settings'],
  // M21 workstream C.
  ['/approvals', 'Approvals'],
  ['/templates', 'Templates and crisis kit'],
  ['/media', 'Media library'],
  ['/inbox', 'Social inbox'],
  ['/publishing/campaigns', 'Campaigns'],
  ['/no/such/page', 'Page not found'],
];

/** In-app navigation (faster than a reload, which restores the session through the provider: tokens live in memory only). */
async function go(page: Page, path: string) {
  await page.evaluate((p) => { history.pushState(null, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path);
}

test.use({ locale: 'en-GH', timezoneId: 'Africa/Accra' });

test('every screen has a heading, a page title and no serious accessibility violation', async ({ page, stack }) => {
  test.setTimeout(90_000);
  await signInAs(page, stack.appUrl, 'idp|reviewer');
  await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
  for (const [path, heading] of SCREENS) {
    await go(page, path);
    const h1 = page.getByRole('heading', { level: 1, name: heading });
    await expect(h1, path).toBeVisible();
    await expect(page).toHaveTitle(new RegExp(`${typeof heading === 'string' ? heading : heading.source} · THYRON`));
    await page.waitForLoadState('networkidle');
    await expectAccessible(page);
  }
  // The seeded item, each of its sections.
  await go(page, SEEDED_ITEM);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  for (const tab of ['Text', 'Versions', 'Review', 'Quality', 'Appearance', 'Languages', 'AI assistance', 'Publishing', 'Corrections', 'Sources', 'History']) {
    await page.getByRole('tab', { name: tab, exact: true }).click();
    await expect(page.getByRole('tab', { name: tab, exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.waitForLoadState('networkidle');
    await expectAccessible(page);
  }
});

test('keyboard: skip link, navigation and focus on the new screen’s heading', async ({ page, stack }) => {
  await signInAs(page, stack.appUrl, 'idp|reviewer');
  await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.getByRole('link', { name: 'Publishing' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Publishing' })).toBeFocused();
  await expect(page).toHaveURL(/\/publishing$/);
});

test.describe('Arabic, right to left (beta)', () => {
  test.use({ locale: 'ar', timezoneId: 'Africa/Accra' });

  test('the shell and screens follow the language pack’s direction, with no serious violation', async ({ page, stack }) => {
    test.setTimeout(60_000);
    await signInAs(page, stack.appUrl, 'idp|reviewer');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(page.getByRole('heading', { level: 1, name: 'لوحة المعلومات' })).toBeVisible();
    await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
    await expectAccessible(page);
    const nav = page.getByRole('navigation', { name: 'الرئيسية' });
    await nav.getByRole('link', { name: 'استوديو التحرير' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'استوديو التحرير' })).toBeFocused();
    await page.waitForLoadState('networkidle');
    await expectAccessible(page);
    await go(page, SEEDED_ITEM);
    await page.getByRole('tab', { name: 'النسخ' }).click();
    await expectAccessible(page);
    // Switching language changes direction at once and is kept for this user (the switch is in the account menu, M22).
    await page.getByRole('button', { name: /قائمة الحساب/ }).click();
    await page.getByRole('combobox', { name: 'اللغة' }).selectOption('en');
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await expect(page.getByRole('tab', { name: 'Versions' })).toBeVisible();
  });
});
