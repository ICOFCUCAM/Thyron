import { expectAccessible } from '../../support/a11y';
import { signInAs } from '../../support/auth';
import { expect, test } from '../../support/fixtures';

// These specs need the client portal: THYRON_E2E_APP_DIR=apps/client-portal/dist.
test.skip(!/client-portal/.test(process.env.THYRON_E2E_APP_DIR ?? ''), 'runs against apps/client-portal (THYRON_E2E_APP_DIR)');

/**
 * M18 (specification 08, session restore): reloading the page keeps the
 * person signed in without any token at rest. The app re-authenticates at the
 * provider with prompt=none (the provider's own session cookie), comes back
 * to the same page, and never loops; after signing out a reload shows the
 * sign-in button. The notification centre is in the shell.
 */
test.use({ locale: 'en-GH', timezoneId: 'Africa/Accra' });

test('a reload keeps the session; no token is stored; signing out ends it', async ({ page, stack }) => {
  test.setTimeout(60_000);
  await signInAs(page, stack.appUrl, 'idp|reviewer', { startPath: '/compliance' });
  await expect(page.getByRole('heading', { level: 1, name: 'Compliance' })).toBeVisible();

  // Only the non-secret restore marker is kept by the app in web storage.
  const stored = await page.evaluate(() => [...Object.keys(sessionStorage), ...Object.keys(localStorage)]);
  expect(stored.filter((k) => k.startsWith('thyron.'))).toEqual(['thyron.session.active']);
  const values = await page.evaluate(() => [...Object.values(sessionStorage), ...Object.values(localStorage)].join(' '));
  expect(values).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\./); // no JWT

  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Compliance' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/compliance');
  await expect(page.locator('[data-synthetic="sign-in"]')).toHaveCount(0);

  // The notification centre opens from the shell.
  await page.getByRole('button', { name: /^Notifications, / }).click();
  await expect(page.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expectAccessible(page);

  await page.getByRole('button', { name: 'Sign out' }).first().click();
  await page.waitForURL((u) => u.origin === new URL(stack.appUrl).origin);
  await page.goto(new URL('/compliance', stack.appUrl).toString());
  await expect(page.locator('[data-synthetic="sign-in"]').or(page.getByRole('button', { name: /sign in/i })).first()).toBeVisible();
});
