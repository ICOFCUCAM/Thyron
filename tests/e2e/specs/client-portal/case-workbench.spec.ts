import type { Browser, BrowserContext, Page } from '@playwright/test';
import { join } from 'node:path';
import { expectAccessible } from '../../support/a11y';
import { signInAs } from '../../support/auth';
import { expect, test } from '../../support/fixtures';

// These specs need the client portal: THYRON_E2E_APP_DIR=apps/client-portal/dist.
test.skip(!/client-portal/.test(process.env.THYRON_E2E_APP_DIR ?? ''), 'runs against apps/client-portal (THYRON_E2E_APP_DIR)');

/**
 * Milestone M21 B, through the real stack: the case workbench (notes, tasks,
 * analyses), the evidence viewer and the authorisation expiry calendar
 * (specification 19 §6.3). With THYRON_E2E_M21_SCREENSHOTS set to a folder,
 * the review screenshots (b-*.png) are written there as well.
 */
const OUT = process.env.THYRON_E2E_M21_SCREENSHOTS;
const BROWSER = { locale: 'en', timezoneId: 'Africa/Dakar', viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 } as const;
const CUSTODIAN = '11111111-0000-0000-0000-000000000004';
/** Evidence numbers are unique in a tenant: one of its own for each run. */
const EV = `EV-M21-${Date.now()}`;

async function as(browser: Browser, appUrl: string, sub: string, options: Record<string, unknown> = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ ...BROWSER, ...options });
  const page = await context.newPage();
  await signInAs(page, appUrl, sub);
  await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
  return { context, page };
}

/** In-app navigation (a reload would sign in again: tokens live in memory only). */
async function go(page: Page, path: string) {
  await page.evaluate((p) => { history.pushState(null, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path);
}

/** A screenshot of the viewport with `at` scrolled to the top (the shell's header and navigation stay fixed). */
async function shot(page: Page, name: string, at?: string) {
  if (!OUT) return;
  await page.waitForLoadState('networkidle');
  if (at) await page.locator(at).first().evaluate((e) => e.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(OUT, name) });
}

test.describe.configure({ mode: 'serial' });

let caseUrl = '';

test('an investigator writes notes, tasks and an analysis of competing hypotheses in a case', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const number = `C-M21-${Date.now()}`;
  const { context, page } = await as(browser, stack.appUrl, 'idp|investigator');
  await go(page, '/intelligence/cases');
  await page.getByRole('button', { name: 'Open case' }).click();
  await page.locator('#cp-case-number').fill(number);
  await page.locator('#cp-case-title').fill('Look-alike ministry domains');
  await page.locator('#cp-case-type').selectOption('threat_assessment');
  await page.locator('form[aria-labelledby="cp-case-new"]').getByRole('button', { name: 'Open case' }).click();
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(number) })).toBeVisible();
  caseUrl = new URL(page.url()).pathname;

  await page.getByRole('tab', { name: 'Access', exact: true }).click();
  await page.locator('#cp-gr-user').fill(CUSTODIAN);
  await page.locator('#cp-gr-level').selectOption('contribute');
  await page.locator('#cp-gr-reason').fill('Handles the evidence of this case');
  await page.getByRole('button', { name: 'Grant', exact: true }).click();
  await expect(page.getByText('Access granted.')).toBeVisible();

  await page.getByRole('tab', { name: 'Notes', exact: true }).click();
  await page.locator('#cp-nt-body').fill('The registrar confirms the three domains were registered on the same day by one reseller.');
  await page.locator('#cp-nt-mentions').fill(CUSTODIAN);
  await page.getByRole('button', { name: 'Post note' }).click();
  await expect(page.getByText('Note posted.')).toBeVisible();
  await expectAccessible(page);
  await shot(page, 'b-case-notes.png', '[role=tablist]');

  await page.getByRole('tab', { name: 'Tasks', exact: true }).click();
  await page.locator('#cp-tk-title').fill('Request the reseller records');
  await page.locator('#cp-tk-assignee').fill(CUSTODIAN);
  await page.locator('#cp-tk-due').fill('2030-01-15');
  await page.getByRole('button', { name: 'Add task' }).click();
  await expect(page.getByText('Task added.')).toBeVisible();
  await expectAccessible(page);
  await shot(page, 'b-case-tasks.png', '[role=tablist]');

  await page.getByRole('tab', { name: 'Analyses', exact: true }).click();
  await page.locator('#cp-an-title').fill('Who registered the domains?');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByText('Analysis started.')).toBeVisible();
  await expectAccessible(page);
  await shot(page, 'b-case-analysis.png', '#cp-an-detail');
  await context.close();
});

test('a custodian views registered evidence: text inline, with its custody recorded', async ({ browser, stack }) => {
  test.setTimeout(90_000);
  expect(caseUrl).not.toBe('');
  const { context, page } = await as(browser, stack.appUrl, 'idp|custodian');
  await go(page, caseUrl);
  await page.getByRole('tab', { name: 'Evidence', exact: true }).click();
  await page.locator('#cp-ev-file').setInputFiles({ name: 'whois.txt', mimeType: 'text/plain',
    buffer: Buffer.from('Domain: ministry-refund.example\nRegistrar: Example Registrar\nCreated: 2026-11-30\nReseller: Example Reseller\n') });
  await page.locator('#cp-ev-number').fill(EV);
  await page.locator('#cp-ev-desc').fill('Registration record of the look-alike domain');
  await page.locator('#cp-ev-method').fill('Registry lookup, exported as text');
  await page.locator('#cp-ev-at').fill('2026-12-01T10:00');
  await page.getByRole('button', { name: 'Upload and register' }).click();
  await expect(page.getByText('Evidence registered; its custody chain has begun.')).toBeVisible();
  await page.getByRole('button', { name: EV }).click();
  await page.getByRole('button', { name: 'Show here' }).click();
  await expect(page.getByLabel(`Text of evidence ${EV}`)).toContainText('Reseller: Example Reseller');
  await expect(page.locator('iframe, object, embed')).toHaveCount(0);
  await expectAccessible(page);
  await shot(page, 'b-evidence-viewer.png', '#cp-viewer');

  if (OUT) {
    const phone = await as(browser, stack.appUrl, 'idp|custodian', { viewport: { width: 390, height: 844 } });
    await go(phone.page, caseUrl);
    await phone.page.getByRole('tab', { name: 'Evidence', exact: true }).click();
    await phone.page.getByRole('button', { name: EV }).click();
    await phone.page.getByRole('button', { name: 'Show here' }).click();
    await expect(phone.page.getByLabel(`Text of evidence ${EV}`)).toBeVisible();
    await shot(phone.page, 'b-evidence-viewer-phone.png', '#cp-viewer');
    await phone.context.close();
  }
  await context.close();
});

test('the authorisation calendar shows each authorisation on the day it ends', async ({ browser, stack }) => {
  test.setTimeout(90_000);
  // One officer records an authorisation ending later this month; another verifies it.
  const reference = `AUTH-M21-${Date.now()}`;
  const now = new Date();
  const until = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  const one = await as(browser, stack.appUrl, 'idp|officer1');
  await go(one.page, '/intelligence/authorisations');
  const p = one.page;
  await p.getByRole('button', { name: 'Record authorisation' }).click();
  await p.locator('#cp-la-ref').fill(reference);
  await p.locator('#cp-la-basis').fill('Statute 12, section 4');
  await p.locator('#cp-la-authority').fill('High Court');
  await p.locator('#cp-la-purpose').fill('Phishing sites impersonating the ministry');
  await p.getByRole('checkbox', { name: 'Digital threat detection' }).check();
  await p.locator('#cp-la-scope').fill('Look-alike domains of the ministry');
  await p.locator('#cp-la-from').fill(`${until.slice(0, 4)}-01-01`);
  await p.locator('#cp-la-until').fill(until);
  await p.locator('#cp-la-doc').fill('records://court/e2e-m21');
  await p.locator('form[aria-labelledby="cp-la-new"]').getByRole('button', { name: 'Record authorisation' }).click();
  await expect(p.getByText('Authorisation recorded; it awaits verification.')).toBeVisible();
  await one.context.close();
  const two = await as(browser, stack.appUrl, 'idp|officer2');
  await go(two.page, '/intelligence/authorisations');
  await two.page.getByRole('button', { name: reference, exact: true }).click();
  await two.page.locator('#cp-auth-note').fill('Checked against the signed order');
  await two.page.getByRole('button', { name: 'Verify and activate' }).click();
  await expect(two.page.getByText('Authorisation verified and active.')).toBeVisible();
  await two.context.close();

  const { context, page } = await as(browser, stack.appUrl, 'idp|officer1');
  await go(page, '/intelligence/authorisations');
  await expect(page.getByRole('heading', { name: 'Authorisations ending' })).toBeVisible();
  await expect(page.getByText(reference).first()).toBeVisible();
  await expectAccessible(page);
  await shot(page, 'b-authorisation-calendar.png');
  await context.close();
});

test('the case workbench in Arabic, right to left', async ({ browser, stack }) => {
  test.setTimeout(90_000);
  expect(caseUrl).not.toBe('');
  const { context, page } = await as(browser, stack.appUrl, 'idp|investigator', { locale: 'ar' });
  await go(page, caseUrl);
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.getByRole('tab', { name: 'الملاحظات', exact: true }).click();
  await expect(page.getByText(/three domains/)).toBeVisible();
  await expectAccessible(page);
  await shot(page, 'b-case-notes-ar.png', '[role=tablist]');
  await context.close();
});
