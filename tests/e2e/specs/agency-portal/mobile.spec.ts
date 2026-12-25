import type { Page } from '@playwright/test';
import { signInAs } from '../../support/auth';
import { accessible as expectAccessible, applyAgencyFixtures, dashboardReady, IS_AGENCY_PORTAL, OWNER } from '../../support/agency-portal';
import { expect, test } from '../../support/fixtures';
import {
  device, expectNoHorizontalOverflow, expectTargetSizes, expectZoomAllowed, menuButton, openMenu, PHONE_320, PHONE_414, PHONE_LANDSCAPE,
  shellCaches, shellWorkerReady,
} from '../../support/mobile';

/**
 * Mobile access (M15): the agency portal on phones, in portrait and
 * landscape, left to right and right to left, against the real API, database
 * and development sign-in. Each screen reflows with no sideways scrolling
 * (the calendar's month and week grids scroll inside their own region, as
 * WCAG 1.4.10 allows for two-dimensional data; the day view is a list),
 * controls are at least 24 by 24 CSS px, dialogs fit the screen, and
 * axe-core finds no serious or critical WCAG 2.2 AA violation.
 */
test.skip(!IS_AGENCY_PORTAL, 'runs against apps/agency-portal (THYRON_E2E_APP_DIR)');
test.beforeAll(() => applyAgencyFixtures());
test.use({ locale: 'en-GH', timezoneId: 'Africa/Accra' });

const SECTIONS: [link: string, heading: string][] = [
  ['Organisation', 'Organisation'], ['People', 'People'], ['Account Manager', 'Account Manager'], ['Campaign Calendar', 'Campaign Calendar'],
];

/** Through the folded menu: opens it, follows the link, and checks it closed again. */
async function openSection(page: Page, link: string, heading = link, menu = 'Menu') {
  await openMenu(page, menu);
  await page.getByRole('navigation').getByRole('link', { name: link, exact: true }).tap();
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  await expect(menuButton(page, menu)).toHaveAttribute('aria-expanded', 'false');
}

async function checkScreen(page: Page, axe = true) {
  await page.waitForLoadState('networkidle');
  await expectNoHorizontalOverflow(page);
  await expectTargetSizes(page);
  if (axe) await expectAccessible(page);
}

test.describe(PHONE_320.name, () => {
  test.use(device(PHONE_320));

  test('sign in, the folded menu and every screen at 320 CSS px; a dialog fits the screen', async ({ page, stack }) => {
    test.setTimeout(120_000);
    await page.goto(stack.appUrl);
    await expectZoomAllowed(page);
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await checkScreen(page);
    await signInAs(page, stack.appUrl, OWNER);
    await dashboardReady(page);
    await expect(page.getByRole('navigation')).toBeHidden();
    await checkScreen(page);
    await openMenu(page);
    await expect(page.locator('#app-workspace')).toBeVisible();
    await checkScreen(page);
    for (const [link, heading] of SECTIONS) {
      await openSection(page, link, heading);
      await checkScreen(page);
    }
    // The calendar's day view is a list; the month grid scrolls in its own region.
    await openSection(page, 'Campaign Calendar');
    await expect(page.getByRole('region', { name: /\d/ }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Day', exact: true }).tap();
    await checkScreen(page);
    // A dialog on a phone: inside the screen, its buttons full-width targets.
    await openSection(page, 'People');
    await page.getByRole('button', { name: 'Invite someone' }).tap();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(box.y + box.height).toBeLessThanOrEqual(568);
    await checkScreen(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
});

test.describe(PHONE_414.name, () => {
  test.use(device(PHONE_414));
  test('every screen reflows', async ({ page, stack }) => {
    test.setTimeout(90_000);
    await signInAs(page, stack.appUrl, OWNER);
    await dashboardReady(page);
    await checkScreen(page, false);
    for (const [link, heading] of SECTIONS) {
      await openSection(page, link, heading);
      await checkScreen(page, false);
    }
  });
});

test.describe(PHONE_LANDSCAPE.name, () => {
  test.use(device(PHONE_LANDSCAPE));
  test('landscape works too (no orientation lock)', async ({ page, stack }) => {
    test.setTimeout(90_000);
    await signInAs(page, stack.appUrl, OWNER);
    await dashboardReady(page);
    await checkScreen(page);
    for (const [link, heading] of SECTIONS) {
      await openSection(page, link, heading);
      await checkScreen(page);
    }
  });
});

test.describe('Arabic, right to left, on a phone', () => {
  test.use(device(PHONE_414));
  test('the menu and screens follow the right-to-left direction', async ({ page, stack }) => {
    test.setTimeout(90_000);
    await signInAs(page, stack.appUrl, OWNER);
    await dashboardReady(page);
    // The language switch is in the account menu of the top bar (M22 shell).
    await page.getByRole('button', { name: /Account menu/ }).click();
    await page.getByRole('combobox', { name: 'Language' }).selectOption('ar');
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const toggle = menuButton(page, 'القائمة');
    await expect(toggle).toBeVisible();
    // The top bar is mirrored: the menu button leads it (M22), so it is at the inline start (the right), the brand after it.
    expect((await toggle.boundingBox())!.x).toBeGreaterThan((await page.locator('.thy-topbar__brand').boundingBox())!.x);
    await checkScreen(page);
    for (const [link, heading] of [['المؤسسة', 'المؤسسة'], ['الأشخاص', 'الأشخاص'], ['إدارة الحسابات', 'إدارة الحسابات'], ['تقويم الحملات', 'تقويم الحملات']] as const) {
      await openSection(page, link, heading, 'القائمة');
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      await checkScreen(page);
    }
  });
});

test.describe('installable application', () => {
  test.use(device(PHONE_414));
  test('the manifest is linked and the shell worker keeps only static files', async ({ page, stack, request }) => {
    await page.goto(stack.appUrl);
    const manifest = await (await request.get(new URL('/manifest.webmanifest', stack.appUrl).toString())).json();
    expect(manifest).toMatchObject({ name: 'THYRON', display: 'standalone', start_url: '/' });
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
    await shellWorkerReady(page);
    await signInAs(page, stack.appUrl, OWNER);
    await dashboardReady(page);
    const stored = Object.values(await shellCaches(page)).flat();
    expect(stored).toContain('/index.html');
    for (const p of stored) expect(p).toMatch(/^\/index\.html$|^\/assets\/[^?]+$/);
  });
});
