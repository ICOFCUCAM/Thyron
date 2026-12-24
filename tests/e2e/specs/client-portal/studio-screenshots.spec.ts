import type { Browser, BrowserContext, Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { expectAccessible } from '../../support/a11y';
import { signInAs } from '../../support/auth';
import { expect, test } from '../../support/fixtures';

/**
 * M21 workstream C review screenshots (docs/audit/2026-12-24/m21/c-*.png),
 * taken only when THYRON_E2E_SCREENSHOTS names the folder, against the real
 * stack with the client portal (THYRON_E2E_APP_DIR=apps/client-portal/dist).
 *
 * Real through the API: the co-editor with two editors (presence), the
 * saved version and the side-by-side comparison, previews, the style check,
 * the media upload and its processing, templates, and pending approvals.
 * The social inbox and the campaign report need platform data the local
 * stack has no source for (mentions, analytics): those two screens are fed
 * by page.route with fixture answers, and are marked so here.
 */
const OUT = process.env.THYRON_E2E_SCREENSHOTS;
test.skip(!OUT || !/client-portal/.test(process.env.THYRON_E2E_APP_DIR ?? ''), 'set THYRON_E2E_SCREENSHOTS and THYRON_E2E_APP_DIR=apps/client-portal/dist');
test.describe.configure({ mode: 'serial' });

const DESKTOP = { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, locale: 'en-GH', timezoneId: 'Africa/Accra' } as const;
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'en-GH', timezoneId: 'Africa/Accra' } as const;

async function as(browser: Browser, appUrl: string, sub: string, startPath: string, options: object = DESKTOP): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await signInAs(page, appUrl, sub, { startPath });
  return { context, page };
}
async function shot(page: Page, name: string) {
  await page.evaluate(() => window.scrollTo(0, 0)); // full-page captures start at the top (the shell's bars are sticky)
  await page.screenshot({ path: join(OUT!, name), fullPage: true });
}

/** A small valid PNG (a gradient), made at test time. */
function png(width: number, height: number): Buffer {
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const o = y * (width * 3 + 1) + 1 + x * 3; raw[o] = 20 + (x * 200) / width; raw[o + 1] = 90 + (y * 120) / height; raw[o + 2] = 160;
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

let contentPath = '';

test('co-editor, comparison, previews and quality', async ({ browser, stack }) => {
  test.setTimeout(180_000);
  mkdirSync(OUT!, { recursive: true });
  const title = `Water supply notice ${Date.now()}`;
  const a = await as(browser, stack.appUrl, 'idp|author', '/content/new');
  const p = a.page;
  await p.locator('#cp-new-type').selectOption('public_announcement');
  await p.locator('#cp-new-title').fill(title);
  await p.locator('#cp-new-body').fill('Water will be off on Tuesday from 08:00 to 12:00 in the central district.\n\nTankers will be at the market.');
  await p.getByRole('button', { name: 'Save draft' }).click();
  await p.waitForURL(/\/content\/[0-9a-f-]{36}$/);
  contentPath = new URL(p.url()).pathname;

  await p.getByRole('button', { name: 'Edit together' }).click();
  const toolbar = p.getByRole('toolbar', { name: 'Formatting' });
  await expect(toolbar).toBeVisible();
  // A heading first, then formatting on the first paragraph.
  await p.getByRole('textbox', { name: /^Block 1:/ }).click();
  await toolbar.getByRole('button', { name: 'Heading' }).click();
  const heading = p.getByRole('textbox', { name: /^Block 2: Heading 2/ });
  await heading.fill('Planned maintenance');
  await p.getByRole('button', { name: /^Move Block 2: Heading 2 up/ }).click();
  const first = p.getByRole('textbox', { name: /^Block 2: Paragraph/ });
  await first.click();
  await first.press('Home');
  for (let i = 0; i < 'Water will be off on Tuesday'.length; i++) await first.press('Shift+ArrowRight');
  await toolbar.getByRole('button', { name: 'Bold' }).click();
  await first.press('End');
  await toolbar.getByRole('button', { name: 'Footnote' }).click();
  await p.getByRole('textbox', { name: /^Block 4: Footnote/ }).fill('Notice of the water utility, 1 December.');
  await toolbar.getByRole('button', { name: 'List' }).click();
  await p.getByRole('textbox', { name: /^Block 5: Bulleted list item/ }).fill('Fill containers on Monday evening');

  // A second editor joins: each sees the other.
  const b = await as(browser, stack.appUrl, 'idp|reviewer', `${contentPath}?tab=text`);
  await b.page.getByRole('button', { name: 'Edit together' }).click();
  await b.page.getByRole('textbox', { name: /^Block 3:/ }).click();
  await expect(p.getByText(/Also editing: Reviewer A/)).toBeVisible({ timeout: 30_000 });
  await expect(b.page.getByRole('textbox', { name: /^Block 1: Heading 2/ })).toHaveValue('Planned maintenance', { timeout: 15_000 });
  // A comment anchored to selected text.
  await first.click();
  await first.press('End');
  for (let i = 0; i < 'central district.'.length; i++) await first.press('Shift+ArrowLeft');
  await p.locator('#cp-comment-body').fill('Name the streets, please.');
  await p.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(p.getByText('Name the streets, please.').first()).toBeVisible();
  await p.waitForTimeout(2500);
  await expectAccessible(p);
  await shot(p, 'c-editor.png');
  // The editorial manager writes the workspace's style guide (the check applies it).
  await b.page.getByRole('tab', { name: 'Quality' }).click();
  await b.page.getByRole('button', { name: 'Write the style guide' }).click();
  await b.page.getByLabel(/^Name/).fill('House style');
  await b.page.getByLabel('Longest sentence (words)').fill('20');
  await b.page.getByLabel('Terms to avoid').fill('!central district => city centre\nutilise => use');
  await b.page.getByRole('button', { name: 'Save a new revision' }).click();
  await expect(b.page.getByText('House style, revision 1')).toBeVisible();
  await b.context.close();

  // The comment is resolved, then the draft is saved as version 2.
  await p.getByRole('button', { name: 'Resolve' }).click();
  await p.getByRole('button', { name: 'Save as new version' }).click();
  await expect(p.getByText('Version saved.').or(p.getByText(/saved/i)).first()).toBeVisible();
  await p.goto(new URL(`${contentPath}?tab=versions`, stack.appUrl).toString());
  await expect(p.getByRole('table', { name: 'Compare versions' })).toBeVisible();
  await shot(p, 'c-compare.png');

  await p.getByRole('tab', { name: 'Appearance' }).click();
  await expect(p.getByRole('heading', { name: 'Previews on connected accounts' })).toBeVisible();
  await p.waitForLoadState('networkidle');
  await shot(p, 'c-previews-phone.png');
  await p.getByRole('radio', { name: 'Desktop' }).check();
  await shot(p, 'c-previews-desktop.png');

  await p.getByRole('tab', { name: 'Quality' }).click();
  await p.getByRole('button', { name: 'Check now' }).click();
  await expect(p.getByText(/errors, .* warnings/)).toBeVisible();
  await expectAccessible(p);
  await shot(p, 'c-quality.png');
  await a.context.close();
});

test('the editor in Arabic (right to left)', async ({ browser, stack }) => {
  // An Arabic browser: the portal follows it (Arabic is a beta language pack).
  const ar = await as(browser, stack.appUrl, 'idp|author', `${contentPath}?tab=text`, { ...DESKTOP, locale: 'ar' });
  const page = ar.page;
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.getByRole('button', { name: 'التحرير المشترك' }).click();
  await expect(page.getByRole('toolbar', { name: 'التنسيق' })).toBeVisible();
  await page.waitForTimeout(1500);
  await shot(page, 'c-editor-ar.png');
  await ar.context.close();
});

test('media library: upload with rights and alternative text, processed into renditions', async ({ browser, stack }) => {
  test.setTimeout(90_000);
  const { context, page } = await as(browser, stack.appUrl, 'idp|author', '/media');
  await expect(page.getByRole('heading', { level: 1, name: 'Media library' })).toBeVisible();
  await page.getByLabel('File').setInputFiles({ name: 'reservoir.png', mimeType: 'image/png', buffer: png(320, 200) });
  await page.getByLabel(/^Title/).fill('Reservoir at dawn');
  await page.getByLabel(/^Alternative text/).fill('The city reservoir at dawn, water level high');
  await page.getByLabel(/^Rights holder/).fill('Ministry of Water');
  await page.getByLabel(/^Licence/).fill('Own work');
  await page.getByLabel(/^Tags/).fill('water, infrastructure');
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(page.getByText('Uploaded: processing has started.')).toBeVisible();
  // Processing happens in the studio worker; refresh until the file is ready (or the tools are absent).
  for (let i = 0; i < 20; i++) {
    await page.getByRole('button', { name: 'Refresh' }).click();
    if (await page.getByRole('table').getByText('Ready').count()) break;
    await page.waitForTimeout(1000);
  }
  await expectAccessible(page);
  await shot(page, 'c-media.png');
  await context.close();
});

test('templates and crisis kit; approvals on a phone', async ({ browser, stack }) => {
  test.setTimeout(90_000);
  const a = await as(browser, stack.appUrl, 'idp|author', '/templates');
  const p = a.page;
  await expect(p.getByRole('heading', { level: 1, name: 'Templates and crisis kit' })).toBeVisible();
  await p.getByLabel(/^Name/).fill('Water outage: first statement');
  await p.getByLabel(/^Scenario/).last().fill('unplanned water outage');
  await p.getByLabel(/^Text/).fill('We are aware of the interruption to the water supply in parts of the city.\n\nTeams are working to restore it. We will give an update within two hours.');
  await p.getByRole('button', { name: 'Save for approval' }).click();
  await expect(p.getByRole('heading', { level: 2, name: 'Water outage: first statement' })).toBeVisible();
  await p.waitForTimeout(1000); // the toast's entrance animation (axe reads its colours mid-fade)
  await expectAccessible(p);
  await shot(p, 'c-templates.png');

  // The author asks for review of the co-edited item; the reviewer sees it on a phone.
  await p.goto(new URL(`${contentPath}?tab=review`, stack.appUrl).toString());
  await p.getByLabel('Note for the reviewer').fill('Version 2, edited together.');
  await p.getByRole('button', { name: 'Submit for review' }).click();
  await expect(p.getByRole('status').getByText('Review requested.')).toBeVisible();
  await a.context.close();

  const r = await as(browser, stack.appUrl, 'idp|reviewer', '/approvals', PHONE);
  await expect(r.page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible();
  await expect(r.page.getByRole('heading', { level: 2, name: /Water supply notice/ })).toBeVisible();
  await expectAccessible(r.page);
  await shot(r.page, 'c-approvals-phone.png');
  await r.context.close();
});

test('social inbox and campaign report (fixture answers: no platform data locally)', async ({ browser, stack }) => {
  const { context, page } = await as(browser, stack.appUrl, 'idp|reviewer', '/');
  const meta = { request_id: 'fixture' };
  const json = (data: unknown, more: object = {}) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ data, meta: { ...meta, ...more } }) });
  await page.route(/\/api\/v1\/inbox\/summary$/, (r) => r.fulfill(json({ by_status: { new: 2, assigned: 1 }, assigned_to_me: 1 })));
  await page.route(/\/api\/v1\/inbox(\?.*)?$/, (r) => r.fulfill(json([
    { id: '00000000-0000-4000-8000-000000000101', account_id: 'a', platform_code: 'facebook', account_name: 'Ministry of Water', kind: 'mention', text: 'When will the water be back in Kanda?', author_handle: '@resident_k', received_at: '2026-12-24T08:12:00Z', status: 'new', assigned_to: null },
    { id: '00000000-0000-4000-8000-000000000102', account_id: 'a', platform_code: 'facebook', account_name: 'Ministry of Water', kind: 'reply', text: 'Thank you for the tanker at the market.', author_handle: '@trader_a', received_at: '2026-12-24T09:40:00Z', status: 'assigned', assigned_to: null, assignee_name: 'Reviewer A' },
  ], { next_cursor: null, has_more: false })));
  await page.goto(new URL('/inbox', stack.appUrl).toString());
  await expect(page.getByText('When will the water be back in Kanda?')).toBeVisible();
  await shot(page, 'c-inbox.png');

  const campaign = '00000000-0000-4000-8000-00000000ca01';
  await page.route(new RegExp(`/api/v1/publishing/campaigns/${campaign}$`), (r) => r.fulfill(json({ id: campaign, workspace_id: 'w', name: 'Water week', objective: 'Tell residents about the maintenance and the tankers',
    plan: { objectives: [{ text: 'Reach residents of the central district', metric: 'reach', target: 20000 }, { text: 'Answers and shares', metric: 'engagements', target: 1500 }], audiences: [{ name: 'Residents of the central district' }, { name: 'Market traders' }], starts_on: '2026-12-18', ends_on: '2026-12-24', status: 'active' }, content: [] })));
  const days = ['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'];
  await page.route(new RegExp(`/api/v1/publishing/campaigns/${campaign}/report`), (r) => r.fulfill(json({ campaign_id: campaign, time_zone: 'Africa/Accra',
    totals: { reach: 14200, engagements: 980, impressions: 31000, followers: null },
    series: [{ metric: 'reach', points: days.map((day, i) => ({ day, value: 1200 + i * 310 })) }, { metric: 'engagements', points: days.map((day, i) => ({ day, value: 90 + i * 25 })) }, { metric: 'impressions', points: days.map((day, i) => ({ day, value: 3000 + i * 600 })) }, { metric: 'followers', points: [] }],
    posts_by_platform: [{ platform_code: 'facebook', posts: 6 }, { platform_code: 'x', posts: 9 }],
    objectives: [{ text: 'Reach residents of the central district', metric: 'reach', target: 20000, measured: 14200, progress: 0.71 }, { text: 'Answers and shares', metric: 'engagements', target: 1500, measured: 980, progress: 0.653 }] })));
  await page.route(/\/api\/v1\/analytics\/best-times/, (r) => r.fulfill(json({ account_id: 'a', time_zone: 'Africa/Accra', days: 180, posts: 42, measured_posts: 40, overall_median_engagements: 55, enough_data: true, min_posts_per_slot: 3,
    best: [{ weekday: 2, hour: 9, posts: 5, median_engagements: 96, relative_to_overall: 1.75 }],
    slots: [{ weekday: 2, hour: 9, posts: 5, median_engagements: 96 }, { weekday: 4, hour: 18, posts: 4, median_engagements: 80 }, { weekday: 1, hour: 12, posts: 6, median_engagements: 52 }, { weekday: 6, hour: 10, posts: 3, median_engagements: 40 }] })));
  await page.goto(new URL(`/publishing/campaigns/${campaign}`, stack.appUrl).toString());
  await expect(page.getByRole('heading', { level: 1, name: 'Water week' })).toBeVisible();
  const account = page.getByLabel('Account');
  const first = await account.locator('option').nth(1).getAttribute('value');
  if (first) await account.selectOption(first);
  await expect(page.getByText(/around/)).toBeVisible();
  await shot(page, 'c-campaign.png');
  await context.close();
});
