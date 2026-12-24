import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { expectAccessible } from '../../support/a11y';

/** The public website (apps/web). Runs only with playwright.web.config.ts. */
const runsHere = process.env.THYRON_E2E_WEB_SITE === '1';
test.skip(!runsHere, 'public website suite: run with playwright.web.config.ts');

const LOCALES = [{ code: 'en', dir: 'ltr' }, { code: 'fr', dir: 'ltr' }, { code: 'ar', dir: 'rtl' }] as const;
const PAGES = ['', 'platform/', 'capabilities/', 'editions/', 'deployment/', 'trust/', 'responsible-use/', 'governance/', 'partners/',
  'procurement/', 'about/', 'contact/', 'legal/privacy/', 'legal/terms/', 'legal/accessibility/', 'legal/cookies/',
  'trust-centre/', 'sectors/', 'sectors/government/', 'sectors/regulators/', 'sectors/enterprise/', 'sectors/agencies/',
  'use-cases/', 'use-cases/disinformation-response/', 'use-cases/crisis-communications/', 'use-cases/threats-to-staff/',
  'use-cases/public-safety-information/', 'use-cases/evidence-for-proceedings/', 'glossary/', 'trust-centre/vulnerability-disclosure/'];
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

test('the root opens the home page in the browser\'s preferred language, with no splash page', async ({ browser, request }) => {
  // A real browser, set to a language (it sends Accept-Language itself).
  for (const [locale, expected] of [['fr-CA', 'fr'], ['ar', 'ar'], ['ar-EG', 'ar'], ['de-DE', 'en'], ['en-001', 'en']] as const) {
    const context = await browser.newContext({ locale });
    const page = await context.newPage();
    const problems = watch(page);
    const res = await page.goto('/');
    expect(res?.status(), locale).toBe(200);
    expect(new URL(page.url()).pathname, locale).toBe(`/${expected}/`);
    expect(res?.request().redirectedFrom()?.url(), locale).toMatch(/\/$/);
    await expect(page.locator('html')).toHaveAttribute('lang', expected);
    await expect(page.locator(`nav.languages a[aria-current="true"][lang="${expected}"]`)).toHaveCount(1);
    expect(problems).toEqual([]);
    await context.close();
  }
  // Longer preference lists: the first site language listed wins.
  for (const [header, expected] of [['de-DE,de;q=0.9,ar;q=0.4', 'ar'], ['es,fr;q=0,en;q=0.5', 'en'], ['sw,lg;q=0.8', 'en']] as const) {
    const res = await request.get('/', { headers: { 'Accept-Language': header }, maxRedirects: 0 });
    expect(res.status(), header).toBe(302);
    expect(res.headers()['location'], header).toBe(`/${expected}/`);
    expect(res.headers()['vary'], header).toContain('Accept-Language');
  }
});

test('the home page shows the development status in the hero and in the footer', async ({ page }) => {
  for (const l of LOCALES) {
    await page.goto(`/${l.code}/`);
    await expect(page.locator('.hero .status-line')).toBeVisible();
    await expect(page.locator('footer .status-line')).toBeVisible();
    await expect(page.locator('.hv-caption')).toBeVisible();
  }
});

test('the platform diagram opens and closes from the keyboard', async ({ page }) => {
  await page.goto('/en/platform/');
  const node = page.locator('details.arch-national');
  await expect(node).not.toHaveAttribute('open', '');
  await node.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(node).toHaveAttribute('open', '');
  await expect(node.locator('.arch-body')).toBeVisible();
  await page.keyboard.press('Space');
  await expect(node).not.toHaveAttribute('open', '');
  await expectAccessible(page);
});

test('with reduced motion nothing on the home page is hidden or animated', async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto('/en/');
  const animated = await page.evaluate(() => document.getAnimations().length);
  expect(animated).toBe(0);
  await expect(page.locator('.flow-step').first()).toBeVisible();
  await context.close();
});

test('the home page has no layout shift while it loads', async ({ page }) => {
  await page.goto('/en/');
  await page.evaluate(() => document.fonts.ready);
  const cls = await page.evaluate(() => new Promise<number>((resolve) => {
    let total = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!e.hadRecentInput) total += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
    setTimeout(() => resolve(total), 500);
  }));
  expect(cls).toBeLessThan(0.1);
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
  // Every page in every language; the root redirects and is not listed.
  expect(xml.match(/<loc>/g)?.length).toBe(LOCALES.length * PAGES.length);
});

test('Arabic is laid out right to left', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/ar/');
  const wordmark = await page.locator('.site-header .wordmark').boundingBox();
  const nav = await page.locator('nav.nav-wide').boundingBox();
  expect(wordmark && nav).toBeTruthy();
  // The wordmark starts the line: at the right in RTL, so it sits right of the main navigation.
  expect(wordmark!.x).toBeGreaterThan(nav!.x);
  const align = await page.locator('main h1').evaluate((el) => getComputedStyle(el).direction);
  expect(align).toBe('rtl');
  await page.goto('/en/');
  const w2 = await page.locator('.site-header .wordmark').boundingBox();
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
  await expect(page.locator('details.nav-narrow nav a[href="/fr/contact/#demonstration"]')).toBeVisible();
  await expectAccessible(page);
});

test('Arabic pages keep their layout right to left on a phone, with no horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ['', 'platform/', 'editions/', 'glossary/']) {
    await page.goto(`/ar/${path}`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
});

test('demonstration and pilot requests lead to their sections of the contact page', async ({ page }) => {
  await page.goto('/en/');
  await page.locator('.hero a', { hasText: 'Request a demonstration' }).click();
  await expect(page).toHaveURL(/\/en\/contact\/#demonstration$/);
  await expect(page.locator('#demonstration h2')).toBeInViewport();
  await page.goto('/en/');
  await page.locator('#engage a', { hasText: 'Request a pilot' }).click();
  await expect(page).toHaveURL(/\/en\/contact\/#pilot$/);
  await expect(page.locator('form')).toHaveCount(0);
});

test('the contact page shows no address when none is configured', async ({ page }) => {
  await page.goto('/en/contact/');
  await expect(page.locator('#enquiries')).toContainText('Enquiries are handled by the THYRON team');
  await expect(page.locator('a[href^="mailto:"]')).toHaveCount(0);
});
