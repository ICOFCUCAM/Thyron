import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { expectAccessible } from '../../support/a11y';

/** The public website (apps/web). Runs only with playwright.web.config.ts. */
const runsHere = process.env.THYRON_E2E_WEB_SITE === '1';
test.skip(!runsHere, 'public website suite: run with playwright.web.config.ts');

const LOCALES = [{ code: 'en', dir: 'ltr' }, { code: 'fr', dir: 'ltr' }, { code: 'ar', dir: 'rtl' }] as const;
const PAGES = ['', 'platform/', 'capabilities/', 'editions/', 'deployment/', 'trust/', 'responsible-use/', 'governance/', 'partners/',
  'procurement/', 'about/', 'contact/', 'legal/privacy/', 'legal/terms/', 'legal/accessibility/', 'legal/cookies/'];
const SHOTS = process.env.THYRON_E2E_WEB_SHOTS;

/** Collects console errors and failed or refused requests while a page loads. */
function watch(page: Page) {
  const problems: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`console ${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`); });
  return problems;
}

for (const locale of LOCALES) {
  for (const path of PAGES) {
    const url = `/${locale.code}/${path}`;
    test(`${url} renders, is accessible and loads nothing it should not`, async ({ page, context }) => {
      const problems = watch(page);
      const external: string[] = [];
      page.on('request', (r) => { if (!r.url().startsWith('http://127.0.0.1:')) external.push(r.url()); });
      const res = await page.goto(url);
      expect(res?.status()).toBe(200);
      await expect(page.locator('html')).toHaveAttribute('lang', locale.code);
      await expect(page.locator('html')).toHaveAttribute('dir', locale.dir);
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page.locator('main#main')).toBeVisible();
      await expect(page.locator('header.site-header')).toBeVisible();
      await expect(page.locator('footer.site-footer')).toBeVisible();
      await expect(page.locator(`nav.languages a[aria-current="true"][lang="${locale.code}"]`)).toHaveCount(1);
      await page.evaluate(() => document.fonts.ready);
      await expectAccessible(page);
      expect(problems).toEqual([]);
      expect(external).toEqual([]);
      expect(await context.cookies()).toEqual([]);
      expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
      if (SHOTS && ['', 'capabilities/', 'deployment/', 'procurement/'].includes(path)) {
        mkdirSync(SHOTS, { recursive: true });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.screenshot({ path: join(SHOTS, `${locale.code}-${path.replace(/\//g, '') || 'home'}-1440.png`), fullPage: true });
      }
    });
  }
}

test('the root lets the visitor choose a language, with no default', async ({ page }) => {
  const problems = watch(page);
  expect((await page.goto('/'))?.status()).toBe(200);
  for (const l of LOCALES) await expect(page.locator(`a[href="/${l.code}/"][hreflang="${l.code}"]`)).toHaveCount(1);
  await expectAccessible(page);
  expect(problems).toEqual([]);
});

test('unknown addresses answer 404 with the multilingual not-found page, never the home page', async ({ page }) => {
  for (const url of ['/nope', '/en/nope/', '/privacy', '/terms', '/.git/config', '/assets/nothing.css', '/.well-known/security.txt']) {
    const res = await page.goto(url);
    expect(res?.status(), url).toBe(404);
  }
  await page.goto('/en/no-such-page/');
  await expect(page.locator('h1')).toHaveText('THYRON');
  await expectAccessible(page);
});

test('a page without its trailing slash is redirected to it', async ({ request }) => {
  const res = await request.get('/fr/platform', { maxRedirects: 0 });
  expect(res.status()).toBe(301);
  expect(res.headers()['location']).toBe('/fr/platform/');
});

test('robots.txt and sitemap.xml are served as themselves', async ({ request, baseURL }) => {
  const robots = await request.get('/robots.txt');
  expect(robots.status()).toBe(200);
  expect(robots.headers()['content-type']).toMatch(/^text\/plain/);
  expect(await robots.text()).toContain(`Sitemap: ${baseURL}/sitemap.xml`);
  const sitemap = await request.get('/sitemap.xml');
  expect(sitemap.status()).toBe(200);
  expect(sitemap.headers()['content-type']).toMatch(/^application\/xml/);
  const xml = await sitemap.text();
  expect(xml).toContain('<urlset');
  expect(xml.match(/<loc>/g)?.length).toBe(1 + LOCALES.length * PAGES.length);
});

test('Arabic is laid out right to left', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/ar/');
  const wordmark = await page.locator('.wordmark').boundingBox();
  const nav = await page.locator('nav.nav-wide').boundingBox();
  expect(wordmark && nav).toBeTruthy();
  // The wordmark starts the line: at the right in RTL, so it sits right of the main navigation.
  expect(wordmark!.x).toBeGreaterThan(nav!.x);
  const align = await page.locator('main h1').evaluate((el) => getComputedStyle(el).direction);
  expect(align).toBe('rtl');
  await page.goto('/en/');
  const w2 = await page.locator('.wordmark').boundingBox();
  const n2 = await page.locator('nav.nav-wide').boundingBox();
  expect(w2!.x).toBeLessThan(n2!.x);
});

test('the keyboard reaches the skip link first and it moves focus to the content', async ({ page }) => {
  await page.goto('/en/platform/');
  await page.keyboard.press('Tab');
  const skip = page.locator('a.skip-link');
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#main$/);
});

test('on a narrow screen the menu opens from the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/fr/');
  await expect(page.locator('nav.nav-wide')).toBeHidden();
  const summary = page.locator('details.nav-narrow summary');
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('details.nav-narrow nav a[href="/fr/procurement/"]')).toBeVisible();
  await expectAccessible(page);
});

test('the contact page shows no address when none is configured', async ({ page }) => {
  await page.goto('/en/contact/');
  await expect(page.locator('#enquiries')).toContainText('Enquiries are handled by the THYRON team');
  await expect(page.locator('a[href^="mailto:"]')).toHaveCount(0);
});
