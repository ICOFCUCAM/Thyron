import { test, expect } from '../../support/fixtures';
import { staffToken } from '../../support/staff-token';
import { CONTEXT, GHANA_ENV, problemsOf, runsHere, screenshotPath, staffPage } from './helpers';

test.skip(!runsHere, 'staff console suite: run with playwright.global-admin.config.ts');
test.describe.configure({ mode: 'serial' });
test.use(CONTEXT);

const ENV_PATH = `/environments/${GHANA_ENV}`;

test('a super administrator drafts a data-protection profile; only a second one can approve it; then Ghana can be activated', async ({ browser, stack }) => {
  // 1. The first super administrator drafts and submits.
  const author = await staffPage(browser, stack.appUrl, 'staff|super-a', { startPath: ENV_PATH, deviceScaleFactor: 2 });
  await expect(author.getByRole('heading', { level: 1, name: 'Ghana national' })).toBeVisible();
  const blocked = author.getByRole('note', { name: 'Activation is blocked' });
  await expect(blocked).toContainText('national.no_approved_profile');
  await expect(author.getByRole('button', { name: 'Activate environment' })).toBeDisabled();
  await author.screenshot({ path: screenshotPath('national-environment.png'), fullPage: true });

  await author.getByRole('tab', { name: 'Jurisdiction profiles' }).click();
  await author.getByRole('button', { name: 'Draft a profile' }).click();
  const draft = author.getByRole('dialog');
  await draft.getByLabel(/^Jurisdiction/).selectOption({ label: 'Ghana (national) (GH)' });
  await draft.getByLabel(/^Profile type/).selectOption('data_protection');
  // In force from today (Accra is UTC all year).
  const [year, month, day] = new Date().toISOString().slice(0, 10).split('-');
  await draft.locator('#ga-rp-from-day').fill(day!);
  await draft.locator('#ga-rp-from-month').fill(month!);
  await draft.locator('#ga-rp-from-year').fill(year!);
  await draft.getByLabel(/^Reason/).fill('Data Protection Act configuration reviewed with counsel');
  await draft.getByRole('button', { name: 'Save draft' }).click();
  await expect(draft).toBeHidden();

  const card = author.getByRole('article', { name: /Data protection · Ghana \(national\) \(GH\)/ });
  await expect(card).toHaveAttribute('data-profile-status', 'draft');
  await card.getByRole('button', { name: 'Submit for review' }).click();
  const submit = author.getByRole('alertdialog');
  await submit.getByLabel(/^Reason/).fill('Ready for second-person review');
  await submit.getByRole('button', { name: 'Submit for review' }).click();
  await expect(card).toHaveAttribute('data-profile-status', 'under_review');

  // The author sees it pending and is never offered the approval.
  await expect(card.getByText('Pending second-person approval')).toBeVisible();
  await expect(card.getByText(/you cannot approve it/)).toBeVisible();
  await expect(card.getByRole('button', { name: 'Review' })).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();
  await author.screenshot({ path: screenshotPath('pending-approval.png'), fullPage: true });

  // 2. The API itself refuses the author's approval.
  const profiles = await fetch(`${stack.apiUrl}/api/v1/national/environments/${GHANA_ENV}/rules?review_status=under_review`,
    { headers: { authorization: `Bearer ${await staffToken(stack.issuer, stack.appUrl, 'staff|super-a')}` } });
  expect(profiles.status).toBe(200);
  const profile = ((await profiles.json()) as { data: { id: string; profile_type: string }[] }).data.find((p) => p.profile_type === 'data_protection')!;
  const selfApproval = await fetch(`${stack.apiUrl}/api/v1/national/environments/${GHANA_ENV}/rules/${profile.id}/review`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await staffToken(stack.issuer, stack.appUrl, 'staff|super-a')}`, 'content-type': 'application/json', 'idempotency-key': `e2e-${Date.now()}` },
    body: JSON.stringify({ decision: 'approve', reviewed_by: 'Counsel A. Owusu', reason: 'Trying to approve my own draft' }),
  });
  expect(selfApproval.status).toBe(409);
  expect(((await selfApproval.json()) as { code: string }).code).toBe('national.second_person_required');

  // 3. A second super administrator approves it.
  const reviewer = await staffPage(browser, stack.appUrl, 'staff|super-b', { startPath: ENV_PATH });
  await reviewer.getByRole('tab', { name: 'Jurisdiction profiles' }).click();
  const theirCard = reviewer.getByRole('article', { name: /Data protection · Ghana \(national\) \(GH\)/ });
  await expect(theirCard.getByText('Pending second-person approval')).toBeVisible();
  await theirCard.getByRole('button', { name: 'Review' }).click();
  const review = reviewer.getByRole('dialog');
  await review.getByLabel('Approve').check();
  await review.getByLabel(/^Approving counsel/).fill('Counsel A. Owusu');
  await review.getByLabel(/^Reason/).fill('Checked against the Data Protection Act');
  await review.getByRole('button', { name: 'Record decision' }).click();
  await expect(theirCard).toHaveAttribute('data-profile-status', 'approved');

  // 4. Activation is no longer blocked.
  await reviewer.getByRole('tab', { name: 'Configuration' }).click();
  await expect(reviewer.getByRole('note', { name: 'Activation is blocked' })).toHaveCount(0);
  await reviewer.getByRole('button', { name: 'Activate environment' }).click();
  const activate = reviewer.getByRole('alertdialog');
  await activate.getByLabel(/^Reason/).fill('Data-protection profile approved by counsel');
  await activate.getByRole('button', { name: 'Activate environment' }).click();
  await expect(reviewer.locator('.ga-page-header')).toContainText('Active');

  expect([...problemsOf(author), ...problemsOf(reviewer)]).toEqual([]);
  await author.context().close();
  await reviewer.context().close();
});

test('a staff account without a second factor is stopped with auth.mfa_required', async ({ browser, stack }) => {
  const context = await browser.newContext(CONTEXT);
  const page = await context.newPage();
  const { signInAs } = await import('../../support/auth');
  await signInAs(page, stack.appUrl, 'staff|super-no-mfa');
  await expect(page.getByRole('heading', { level: 1, name: /second factor is required/ })).toBeVisible();
  await expect(page.getByText('auth.mfa_required')).toBeVisible();
  await context.close();
});
