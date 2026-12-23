import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expectAccessible } from '../../support/a11y';
import { signInAs } from '../../support/auth';
import { expect, test } from '../../support/fixtures';

// These specs need the client portal: THYRON_E2E_APP_DIR=apps/client-portal/dist.
test.skip(!/client-portal/.test(process.env.THYRON_E2E_APP_DIR ?? ''), 'runs against apps/client-portal (THYRON_E2E_APP_DIR)');

/**
 * Milestone M18 F, through the real stack: the intelligence workspace's
 * main flows (specification 19) and the invitation flow. Every person is a
 * fixture of database/tests/fixtures/seed.sql or fixtures/e2e-extra.sql,
 * in tenant A's Intelligence workspace. No locale or zone is assumed: the
 * browser is set to one here, and the app follows the session.
 */
const BROWSER = { locale: 'en', timezoneId: 'Africa/Dakar' } as const;
const INVITATION = 'e2e-invitee-test-token-not-a-secret-0000000';

async function as(browser: Browser, appUrl: string, sub: string, member = true): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(BROWSER);
  const page = await context.newPage();
  await signInAs(page, appUrl, sub);
  // The session is loaded (or refused) before the test moves in the app.
  if (member) await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
  return { context, page };
}

/** In-app navigation (a reload would sign in again: tokens live in memory only). */
async function go(page: Page, path: string) {
  await page.evaluate((p) => { history.pushState(null, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path);
}

test.describe.configure({ mode: 'serial' });

test('a legal authorisation is recorded by one officer and verified by another', async ({ browser, stack }) => {
  test.setTimeout(90_000);
  const reference = `AUTH-E2E-${Date.now()}`;
  const one = await as(browser, stack.appUrl, 'idp|officer1');
  await go(one.page, '/intelligence/authorisations');
  const p = one.page;
  await expect(p.getByRole('heading', { level: 1, name: 'Legal authorisations' })).toBeVisible();
  await p.getByRole('button', { name: 'Record authorisation' }).click();
  await p.locator('#cp-la-ref').fill(reference);
  await p.locator('#cp-la-basis').fill('Statute 12, section 4');
  await p.locator('#cp-la-authority').fill('High Court');
  await p.locator('#cp-la-purpose').fill('Phishing sites impersonating the ministry');
  await p.getByRole('checkbox', { name: 'Digital threat detection' }).check();
  await p.locator('#cp-la-scope').fill('Look-alike domains of the ministry');
  await p.locator('#cp-la-from').fill('2026-01-01');
  await p.locator('#cp-la-until').fill('2030-12-31');
  await p.locator('#cp-la-doc').fill('records://court/e2e');
  await p.locator('form[aria-labelledby="cp-la-new"]').getByRole('button', { name: 'Record authorisation' }).click();
  await expect(p.getByText('Authorisation recorded; it awaits verification.')).toBeVisible();
  await p.getByRole('button', { name: reference }).click();
  await expect(p.getByText('You recorded this authorisation: another officer must verify it.')).toBeVisible();
  await expectAccessible(p);
  await one.context.close();

  const two = await as(browser, stack.appUrl, 'idp|officer2');
  await go(two.page, '/intelligence/authorisations');
  await two.page.getByRole('button', { name: reference }).click();
  await two.page.locator('#cp-auth-note').fill('Checked against the signed order');
  await two.page.getByRole('button', { name: 'Verify and activate' }).click();
  await expect(two.page.getByText('Authorisation verified and active.')).toBeVisible();
  await expect(two.page.getByRole('row', { name: new RegExp(reference) }).getByText('Active')).toBeVisible();
  await two.context.close();
});

test('an analyst drafts and activates a detection rule, adds an indicator and exports STIX', async ({ browser, stack }) => {
  test.setTimeout(90_000);
  const code = `E${String(Date.now() % 100).padStart(2, '0')}`;
  const { context, page } = await as(browser, stack.appUrl, 'idp|analyst');
  await go(page, '/intelligence/threats');
  await expect(page.getByRole('heading', { level: 1, name: 'Threat board' })).toBeVisible();
  await page.getByRole('button', { name: 'Draft rule' }).click();
  await page.locator('#cp-rule-code').fill(`TDE-${code.slice(1)}`);
  await page.locator('#cp-rule-name').fill('Poisoned water narrative');
  await page.locator('#cp-rule-type').selectOption('disinformation_narrative');
  await page.locator('#cp-rule-keywords').fill('poisoned water');
  await page.locator('form[aria-labelledby="cp-rule-new"]').getByRole('button', { name: 'Draft rule' }).click();
  await expect(page.getByText('Rule drafted; activate it to apply it.')).toBeVisible();
  await page.getByRole('row', { name: new RegExp(`TDE-${code.slice(1)}`) }).getByRole('button', { name: 'Activate' }).click();
  await expect(page.getByText(`Rule TDE-${code.slice(1)} active.`)).toBeVisible();

  const domain = `ministry-refund-${Date.now()}.example`;
  await page.getByRole('button', { name: 'Add indicator' }).click();
  await page.locator('#cp-ind-type').selectOption('phishing_domain');
  await page.locator('#cp-ind-value').fill(domain);
  await page.locator('#cp-ind-conf').fill('85');
  await page.locator('form[aria-labelledby="cp-ind-new"]').getByRole('button', { name: 'Add indicator' }).click();
  await expect(page.getByText('Indicator added.')).toBeVisible();
  await expect(page.getByRole('link', { name: domain })).toBeVisible();

  await page.getByRole('radio', { name: /TLP:AMBER/ }).check();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download bundle' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/tlp-amber\.stix\.json$/);
  const bundle = JSON.parse(await (await import('node:fs/promises')).readFile((await file.path())!, 'utf8')) as { type: string; objects: { type: string; pattern?: string }[] };
  expect(bundle.type).toBe('bundle');
  expect(bundle.objects.some((o) => o.type === 'indicator' && o.pattern === `[domain-name:value = '${domain}']`)).toBe(true);
  await page.waitForLoadState('networkidle');
  await expectAccessible(page);
  await context.close();
});

test('the intelligence screens are accessible to the roles that work in them, and the auditor reads only', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const screens: [sub: string, path: string, heading: string][] = [
    ['idp|analyst', '/intelligence', 'Intelligence workspace'],
    ['idp|analyst', '/intelligence/alerts', 'Alerts'],
    ['idp|analyst', '/intelligence/observations', 'Observations'],
    ['idp|analyst', '/intelligence/sources', 'Sources'],
    ['idp|investigator', '/intelligence/tasks', 'Collection tasks'],
    ['idp|investigator', '/intelligence/cases', 'Cases'],
    ['idp|auditor', '/intelligence/oversight', 'Oversight'],
  ];
  const sessions = new Map<string, { context: BrowserContext; page: Page }>();
  for (const [sub, path, heading] of screens) {
    if (!sessions.has(sub)) sessions.set(sub, await as(browser, stack.appUrl, sub));
    const { page } = sessions.get(sub)!;
    await go(page, path);
    await expect(page.getByRole('heading', { level: 1, name: heading }), path).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expectAccessible(page);
    if (sub === 'idp|auditor') await expect(page.getByRole('main').getByRole('button')).toHaveCount(0);
  }
  for (const s of sessions.values()) await s.context.close();
});

test('an investigator opens a case; a custodian registers evidence and verifies its chain of custody', async ({ browser, stack }) => {
  test.setTimeout(90_000);
  const number = `C-E2E-${Date.now()}`;
  const inv = await as(browser, stack.appUrl, 'idp|investigator');
  await go(inv.page, '/intelligence/cases');
  await inv.page.getByRole('button', { name: 'Open case' }).click();
  await inv.page.locator('#cp-case-number').fill(number);
  await inv.page.locator('#cp-case-title').fill('Look-alike ministry domains');
  await inv.page.locator('#cp-case-type').selectOption('threat_assessment');
  await inv.page.locator('form[aria-labelledby="cp-case-new"]').getByRole('button', { name: 'Open case' }).click();
  await expect(inv.page.getByRole('heading', { level: 1, name: new RegExp(number) })).toBeVisible();
  const caseUrl = new URL(inv.page.url()).pathname;
  await inv.page.getByRole('tab', { name: 'Access' }).click();
  await inv.page.locator('#cp-gr-user').fill('11111111-0000-0000-0000-000000000004');
  await inv.page.locator('#cp-gr-level').selectOption('contribute');
  await inv.page.locator('#cp-gr-reason').fill('Handles the evidence of this case');
  await inv.page.getByRole('button', { name: 'Grant', exact: true }).click();
  await expect(inv.page.getByText('Access granted.')).toBeVisible();
  await inv.context.close();

  const cus = await as(browser, stack.appUrl, 'idp|custodian');
  await go(cus.page, caseUrl);
  await cus.page.getByRole('tab', { name: 'Evidence' }).click();
  await cus.page.locator('#cp-ev-file').setInputFiles({ name: 'capture.txt', mimeType: 'text/plain', buffer: Buffer.from(`capture ${number}`) });
  await cus.page.locator('#cp-ev-number').fill('EV-1');
  await cus.page.locator('#cp-ev-desc').fill('Capture of the look-alike site');
  await cus.page.locator('#cp-ev-method').fill('Forensic capture of a public page');
  await cus.page.locator('#cp-ev-at').fill('2026-12-01T10:00');
  await cus.page.getByRole('button', { name: 'Upload and register' }).click();
  await expect(cus.page.getByText('Evidence registered; its custody chain has begun.')).toBeVisible();
  await cus.page.getByRole('button', { name: 'EV-1' }).click();
  await cus.page.getByRole('button', { name: 'Verify chain and stored object' }).click();
  await expect(cus.page.getByText(/^Intact: /)).toBeVisible();
  await expectAccessible(cus.page);
  await cus.context.close();
});

test('an invited person signs in, joins with the invitation code and reaches the dashboard', async ({ browser, stack }) => {
  const { context, page } = await as(browser, stack.appUrl, 'idp|invitee', false);
  await expect(page.getByRole('heading', { level: 1, name: 'You are not a member of an organisation yet' })).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel(/^Invitation code/).fill(INVITATION);
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  await context.close();
});
