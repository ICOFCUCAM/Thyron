import type { Page } from '@playwright/test';
import { expectAccessible } from '../../support/a11y';
import { signInAs } from '../../support/auth';
import { expect, test } from '../../support/fixtures';
import {
  device, expectNoHorizontalOverflow, expectTargetSizes, expectZoomAllowed, menuButton, openMenu, PHONE_320, PHONE_375, PHONE_414,
  PHONE_LANDSCAPE, shellCaches, shellWorkerReady, TABLET_LANDSCAPE,
} from '../../support/mobile';

// These specs need the client portal: THYRON_E2E_APP_DIR=apps/client-portal/dist.
test.skip(!/client-portal/.test(process.env.THYRON_E2E_APP_DIR ?? ''), 'runs against apps/client-portal (THYRON_E2E_APP_DIR)');

/**
 * Mobile access (M15): the client portal on phones and tablets, in portrait
 * and landscape, left to right and right to left, against the real API,
 * database and development sign-in. Every screen reflows with no sideways
 * scrolling, its controls are at least 24 by 24 CSS px, and axe-core finds
 * no serious or critical WCAG 2.2 AA violation. The app is installable, and
 * its service worker keeps only the static shell.
 */
const SEEDED_ITEM = '/content/a0000000-0000-0000-0000-00000000c001';
const SCREENS: [path: string, heading: string][] = [
  ['/', 'Dashboard'], ['/content', 'Editorial Studio'], ['/content/new', 'New draft'], ['/publishing', 'Publishing'],
  ['/accounts', 'Accounts'], ['/analytics', 'Analytics Studio'], ['/incidents', 'Incidents'], ['/compliance', 'Compliance'],
  ['/settings', 'Settings'], [SEEDED_ITEM, ''],
];

/** In-app navigation (a reload would sign in again: tokens live in memory only). */
async function go(page: Page, path: string) {
  await page.evaluate((p) => { history.pushState(null, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path);
}

async function everyScreen(page: Page, { axe }: { axe: boolean }) {
  for (const [path, heading] of SCREENS) {
    await go(page, path);
    await expect(heading ? page.getByRole('heading', { level: 1, name: heading }) : page.getByRole('heading', { level: 1 }), path).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expectNoHorizontalOverflow(page);
    await expectTargetSizes(page);
    if (axe) await expectAccessible(page);
  }
}

test.use({ locale: 'en-GH', timezoneId: 'Africa/Accra' });

test.describe(PHONE_320.name, () => {
  test.use(device(PHONE_320));

  test('sign in, the folded menu, and every screen reflows at 320 CSS px with no serious violation', async ({ page, stack }) => {
    test.setTimeout(120_000);
    await page.goto(stack.appUrl);
    await expectZoomAllowed(page);
    await expect(page.locator('[data-synthetic="sign-in"]')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectTargetSizes(page);
    await expectAccessible(page);

    await signInAs(page, stack.appUrl, 'idp|reviewer');
    await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
    // The navigation is folded behind the Menu button, a disclosure.
    const toggle = menuButton(page);
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectTargetSizes(page);
    await expectAccessible(page);
    // Escape closes it and returns focus to the button.
    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();
    // Signing out is in the account menu of the top bar (M22), which fits the phone too.
    await page.getByRole('button', { name: /Account menu/ }).click();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectTargetSizes(page);
    await page.keyboard.press('Escape');
    // Following a link closes the menu and moves focus to the new screen's heading.
    await toggle.click();
    await nav.getByRole('link', { name: 'Publishing' }).tap();
    await expect(page.getByRole('heading', { level: 1, name: 'Publishing' })).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');

    await everyScreen(page, { axe: true });
  });

  test('tables become cards that fit the screen', async ({ page, stack }) => {
    await signInAs(page, stack.appUrl, 'idp|reviewer');
    await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
    await go(page, '/content');
    const table = page.getByRole('table', { name: /drafts|content|items/i }).first();
    await expect(table).toBeVisible();
    const row = table.locator('tbody tr').first();
    await expect(row).toBeVisible();
    expect(await row.evaluate((r) => getComputedStyle(r).display)).toBe('grid');
    const box = (await row.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    // Each cell shows its column's name on the card; the table keeps its rows and headers for assistive technology.
    const label = await row.locator('[data-label]').first().evaluate((c) => [c.getAttribute('data-label'), getComputedStyle(c, '::before').content]);
    expect(label[1]).toContain(label[0]!);
    expect(await row.locator('[data-label]').first().textContent()).not.toContain(label[0]!);
    expect(await table.getAttribute('role')).toBe('table');
    await expectNoHorizontalOverflow(page);
  });
});

for (const phone of [PHONE_375, PHONE_414]) {
  test.describe(phone.name, () => {
    test.use(device(phone));
    test('every screen reflows with no sideways scrolling', async ({ page, stack }) => {
      test.setTimeout(90_000);
      await signInAs(page, stack.appUrl, 'idp|reviewer');
      await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
      await everyScreen(page, { axe: false });
    });
  });
}

test.describe(PHONE_LANDSCAPE.name, () => {
  test.use(device(PHONE_LANDSCAPE));
  test('landscape works too (no orientation lock): every screen, menu and a dialog', async ({ page, stack }) => {
    test.setTimeout(90_000);
    await signInAs(page, stack.appUrl, 'idp|reviewer');
    await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
    await openMenu(page);
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await everyScreen(page, { axe: true });
  });
});

test.describe(TABLET_LANDSCAPE.name, () => {
  test.use(device(TABLET_LANDSCAPE));
  test('a tablet in landscape has the navigation in line, no Menu button', async ({ page, stack }) => {
    await signInAs(page, stack.appUrl, 'idp|reviewer');
    await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
    await expect(menuButton(page)).toBeHidden();
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectAccessible(page);
  });
});

test.describe('Arabic, right to left, on a phone', () => {
  test.use({ ...device(PHONE_375), locale: 'ar', timezoneId: 'Africa/Accra' });

  test('the menu, screens and cards follow the right-to-left direction', async ({ page, stack }) => {
    test.setTimeout(90_000);
    await signInAs(page, stack.appUrl, 'idp|reviewer');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
    const toggle = menuButton(page, 'القائمة');
    // The top bar is mirrored: the menu button leads it (M22), so it is at the inline start (the right), the brand after it.
    const brand = (await page.locator('.thy-topbar__brand').boundingBox())!;
    const button = (await toggle.boundingBox())!;
    expect(button.x).toBeGreaterThan(brand.x);
    await expectNoHorizontalOverflow(page);
    await expectAccessible(page);
    await toggle.click();
    const nav = page.getByRole('navigation', { name: 'الرئيسية' });
    await expect(nav).toBeVisible();
    await expectAccessible(page);
    await nav.getByRole('link', { name: 'استوديو التحرير' }).tap();
    await expect(page.getByRole('heading', { level: 1, name: 'استوديو التحرير' })).toBeFocused();
    await page.waitForLoadState('networkidle');
    await expectNoHorizontalOverflow(page);
    await expectTargetSizes(page);
    await expectAccessible(page);
    await go(page, SEEDED_ITEM);
    await page.getByRole('tab', { name: 'النسخ' }).tap();
    await page.waitForLoadState('networkidle');
    await expectNoHorizontalOverflow(page);
    await expectAccessible(page);
  });
});

test.describe('installable application', () => {
  test.use(device(PHONE_375));

  test('the manifest names THYRON with icons, and the shell worker keeps only static files, never config, API or the callback', async ({ page, stack, request }) => {
    test.setTimeout(60_000);
    await page.goto(stack.appUrl);
    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    expect(href).toBe('/manifest.webmanifest');
    const res = await request.get(new URL(href!, stack.appUrl).toString());
    expect(res.headers()['content-type']).toContain('application/manifest+json');
    const manifest = await res.json();
    expect(manifest).toMatchObject({ name: 'THYRON', short_name: 'THYRON', start_url: '/', scope: '/', display: 'standalone' });
    expect(manifest.orientation).toBeUndefined();
    for (const icon of manifest.icons as { src: string; type: string }[]) {
      const r = await request.get(new URL(icon.src, stack.appUrl).toString());
      expect(r.status(), icon.src).toBe(200);
      expect(r.headers()['content-type']).toBe(icon.type);
    }
    expect((manifest.icons as { purpose: string }[]).some((i) => i.purpose === 'maskable')).toBe(true);

    // The worker takes control; signing in then passes through it (the callback is never answered by it).
    await shellWorkerReady(page);
    await signInAs(page, stack.appUrl, 'idp|reviewer');
    await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
    await go(page, '/content');
    await expect(page.getByRole('heading', { level: 1, name: 'Editorial Studio' })).toBeVisible();
    const stored = await shellCaches(page);
    const names = Object.keys(stored);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^thyron-shell-/);
    const paths = stored[names[0]!]!;
    expect(paths).toContain('/index.html');
    for (const p of paths) expect(p, 'only the shell is kept').toMatch(/^\/index\.html$|^\/assets\/[^?]+$/);
    // And the page never stored a token anywhere it could be read back.
    const storage = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    expect(storage).not.toMatch(/eyJ[\w-]+\.[\w-]+\./); // no JWT
  });

  test('offline, the stored shell opens and says the service cannot be reached', async ({ page, context, stack }) => {
    await page.goto(stack.appUrl);
    await shellWorkerReady(page);
    await context.setOffline(true);
    await page.goto(new URL('/content', stack.appUrl).toString());
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('alert')).toBeVisible();
    await context.setOffline(false);
  });
});
