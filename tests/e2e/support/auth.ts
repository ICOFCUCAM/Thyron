import { expect, type Page } from '@playwright/test';

/**
 * Signs in as a fixture user through the real flow: the app's sign-in
 * button, the development sign-in provider's page (authorisation code with
 * PKCE S256), and the redirect back to the app. `sub` is a subject from
 * tools/dev-idp/users.json. Resolves when the browser is back on the app's origin.
 */
export async function signInAs(page: Page, appUrl: string, sub: string, opts: { startPath?: string; signInName?: RegExp } = {}) {
  await page.goto(new URL(opts.startPath ?? '/', appUrl).toString());
  // Applications mark their sign-in button with data-synthetic="sign-in" (its name is in the user's language).
  const button = opts.signInName ? page.getByRole('button', { name: opts.signInName })
    : page.locator('[data-synthetic="sign-in"]').or(page.getByRole('button', { name: /sign in/i }));
  await button.first().click();
  await page.waitForURL((u) => u.pathname === '/authorize');
  await expect(page.getByRole('heading', { name: 'Choose a test user' })).toBeVisible();
  await page.locator(`button[data-sub="${sub.replace(/["\\]/g, '\\$&')}"]`).click();
  await page.waitForURL((u) => u.origin === new URL(appUrl).origin && u.pathname !== '/auth/callback');
}
