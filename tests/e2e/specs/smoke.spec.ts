import { expectAccessible } from '../support/a11y';
import { signInAs } from '../support/auth';
import { expect, test } from '../support/fixtures';

/**
 * The chain a web application depends on: a static app on its own origin,
 * sign-in through the identity provider (authorisation code, PKCE S256), and
 * a cross-origin API call with a bearer token that the API allows by origin.
 */
test('signs in through the dev sign-in provider and calls the API across origins', async ({ page, stack }) => {
  const apiResponses: { status: number; allowOrigin: string | undefined }[] = [];
  page.on('response', (r) => {
    if (r.url().startsWith(`${stack.apiUrl}/api/v1/identity/me`)) apiResponses.push({ status: r.status(), allowOrigin: r.headers()['access-control-allow-origin'] });
  });

  await page.goto(stack.appUrl);
  await expect(page.getByRole('heading', { name: 'Sign in to THYRON' })).toBeVisible();
  await expectAccessible(page);

  await signInAs(page, stack.appUrl, 'idp|author');
  await expect(page).toHaveURL(`${stack.appUrl}/dashboard`);
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.locator('#me-name')).toHaveText('Author A');
  await expect(page.locator('#me-roles')).toHaveText('content_creator');
  await expect(page.locator('#me-workspace')).toHaveText('a0000000-0000-0000-0000-00000000a001');
  // The API exposes X-Request-Id to this origin, and echoes the client's id.
  await expect(page.locator('#me-request-id')).toHaveText(/^e2e-[A-Za-z0-9_-]{16}$/);
  await expectAccessible(page);

  expect(apiResponses).toEqual([{ status: 200, allowOrigin: stack.appUrl }]);
  // The code and state never stay in the address bar or in storage.
  expect(new URL(page.url()).search).toBe('');
  expect(await page.evaluate(() => sessionStorage.length + localStorage.length)).toBe(0);
});

test('the API refuses a sign-in without a second factor (step-up)', async ({ page, stack }) => {
  await signInAs(page, stack.appUrl, 'idp|author-no-mfa');
  await expect(page.getByRole('alert')).toHaveText('the API answered 401');
});

test('the app is served with the deployment headers and runtime configuration', async ({ request, stack }) => {
  const r = await request.get(`${stack.appUrl}/dashboard`);
  expect(r.status()).toBe(200);
  const h = r.headers();
  expect(h['content-security-policy']).toContain(`connect-src 'self' ${stack.apiUrl} ${stack.issuer};`);
  expect(h['content-security-policy']).toContain("script-src 'self';");
  expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(h['content-security-policy']).not.toContain('unsafe-inline');
  expect(h['cache-control']).toBe('no-cache');
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['referrer-policy']).toBe('no-referrer');
  const asset = await request.get(`${stack.appUrl}/assets/placeholder-1.js`);
  expect(asset.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
  const cfg = await request.get(`${stack.appUrl}/config.json`);
  expect(cfg.headers()['cache-control']).toBe('no-store');
  expect(await cfg.json()).toEqual({ apiBaseUrl: `${stack.apiUrl}/api/v1`, issuer: stack.issuer, clientId: 'thyron-e2e', audience: 'thyron-api' });
});

test('a page on another origin cannot read the API', async ({ page, stack }) => {
  // The sign-in provider's origin is not in WEB_ALLOWED_ORIGINS.
  await page.goto(`${stack.issuer}/.well-known/openid-configuration`);
  const outcome = await page.evaluate(async (api) => {
    try { await fetch(`${api}/health/live`); return 'read'; } catch { return 'blocked'; }
  }, stack.apiUrl);
  expect(outcome).toBe('blocked');
});
