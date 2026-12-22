import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expectAccessible } from '../../support/a11y';
import { signInAs } from '../../support/auth';
import { expect, test } from '../../support/fixtures';

// These specs need the client portal: THYRON_E2E_APP_DIR=apps/client-portal/dist.
test.skip(!/client-portal/.test(process.env.THYRON_E2E_APP_DIR ?? ''), 'runs against apps/client-portal (THYRON_E2E_APP_DIR)');

/**
 * The client portal's main path, through the real stack (core-api, its
 * publishing worker, the development sign-in provider, a fake vault and
 * platform): an editor writes a draft and asks for review, a different
 * person approves that exact version, a publishing operator publishes it to
 * the fixture account, and the job, its receipt and analytics are visible.
 *
 * A Ghanaian English browser in Accra: nothing in the app assumes a country.
 */
const GHANA = { locale: 'en-GH', timezoneId: 'Africa/Accra' } as const;

async function as(browser: Browser, appUrl: string, sub: string, startPath: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(GHANA);
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await signInAs(page, appUrl, sub, { startPath });
  return { context, page };
}

test.describe.configure({ mode: 'serial' });

test('draft, review by another person, publish through the fake connector, then job and analytics', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const title = `Water supply notice ${Date.now()}`;

  // 1. The editor (content_creator) creates a draft and asks for review.
  const editor = await as(browser, stack.appUrl, 'idp|author', '/content/new');
  const p1 = editor.page;
  await expect(p1.getByRole('heading', { level: 1, name: 'New draft' })).toBeVisible();
  await p1.locator('#cp-new-type').selectOption('public_announcement');
  await p1.locator('#cp-new-title').fill(title);
  await p1.locator('#cp-new-body').fill('Water will be off on Tuesday from 08:00 to 12:00 in the central district.\nTankers will be at the market.');
  await p1.getByRole('button', { name: 'Save draft' }).click();
  await p1.waitForURL(/\/content\/[0-9a-f-]{36}$/);
  const contentPath = new URL(p1.url()).pathname;
  await expect(p1.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(p1.getByRole('heading', { level: 1, name: title })).toBeFocused();
  await p1.getByRole('tab', { name: 'Review' }).click();
  await p1.getByLabel('Note for the reviewer').fill('Please check the times.');
  await p1.getByRole('button', { name: 'Submit for review' }).click();
  await expect(p1.getByRole('status').getByText('Review requested.')).toBeVisible();
  // The editor cannot decide on their own work: the decision form is not offered.
  await expect(p1.getByRole('button', { name: 'Record decision' })).toHaveCount(0);
  await expectAccessible(p1);
  await editor.context.close();

  // 2. A different person (editorial_manager) approves the exact version.
  const reviewer = await as(browser, stack.appUrl, 'idp|reviewer', `${contentPath}?tab=review`);
  const p2 = reviewer.page;
  await expect(p2.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(p2.getByText(/Your decision applies to version 1 only/)).toBeVisible();
  await p2.getByRole('radio', { name: 'Ask for changes' }).check();
  await p2.getByRole('button', { name: 'Record decision' }).click();
  // A decision other than approval needs a reason.
  await expect(p2.getByText(/Give a reason of at least/).first()).toBeVisible();
  await p2.getByRole('radio', { name: 'Approve' }).check();
  await p2.getByRole('button', { name: 'Record decision' }).click();
  await expect(p2.getByRole('status').getByText('Version approved.')).toBeVisible();
  await expectAccessible(p2);

  // 3. The publishing operator publishes the approved version to the fixture account.
  const publisher = await as(browser, stack.appUrl, 'idp|publisher', `${contentPath}?tab=publishing`);
  const p3 = publisher.page;
  await expect(p3.getByRole('heading', { name: 'Publish' })).toBeVisible();
  await p3.getByRole('checkbox', { name: /Ministry of Information/ }).check();
  await p3.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(p3.getByRole('status').getByText('1 publication queued.')).toBeVisible();

  // 4. The job: the worker publishes it through the fake connector; the receipt links to the post.
  await p3.getByRole('link', { name: 'Publishing', exact: true }).click();
  await expect(p3.getByRole('heading', { level: 1, name: 'Publishing' })).toBeVisible();
  // The only publication in this database (a job names its account and time; the item is one click away).
  const job = p3.locator('.cp-job').filter({ hasText: 'Ministry of Information' }).first();
  await expect(job).toBeVisible();
  await expect.poll(async () => {
    await p3.getByRole('button', { name: 'Refresh' }).click();
    return job.getByText('Completed').count();
  }, { timeout: 30_000, intervals: [1000] }).toBeGreaterThan(0);
  await job.locator('summary').click();
  await expect(job.getByRole('link', { name: 'View the post' })).toHaveAttribute('href', /^https:\/\/social\.example\/p\/post-/);
  await expect(job.getByRole('table', { name: 'Attempts' })).toBeVisible();
  await expectAccessible(p3);
  await publisher.context.close();

  // 5. Analytics (the reviewer is an editorial manager): the publication is counted.
  await p2.getByRole('link', { name: 'Analytics Studio' }).click();
  await expect(p2.getByRole('heading', { level: 1, name: 'Analytics Studio' })).toBeVisible();
  await expect(p2.getByRole('heading', { level: 1, name: 'Analytics Studio' })).toBeFocused();
  const publications = p2.locator('.cp-metric').filter({ hasText: 'Publications' }).first();
  await expect(publications.locator('dd')).not.toHaveText('');
  await expect(publications.locator('dd')).not.toHaveText('0');
  const perItem = p2.getByRole('table', { name: 'By content item' });
  await expect(perItem.getByRole('row').filter({ has: p2.getByRole('link', { name: title }) }).getByRole('cell').first()).toHaveText('1');
  await expectAccessible(p2);
  await reviewer.context.close();
});
