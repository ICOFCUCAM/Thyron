import type { Browser, BrowserContext, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { applyAgencyFixtures } from '../../support/agency-portal';
import { expectAccessible } from '../../support/a11y';
import { signInAs } from '../../support/auth';
import { expect, test } from '../../support/fixtures';

// These specs need the client portal: THYRON_E2E_APP_DIR=apps/client-portal/dist.
test.skip(!/client-portal/.test(process.env.THYRON_E2E_APP_DIR ?? ''), 'runs against apps/client-portal (THYRON_E2E_APP_DIR)');

/**
 * Milestone M22 A, through the real stack: the customer trust centre. With
 * THYRON_E2E_M22_SCREENSHOTS set to a folder, the review screenshots (a-*.png)
 * are written there as well. Test data only (Testland, tenant A).
 */
const OUT = process.env.THYRON_E2E_M22_SCREENSHOTS;
const BROWSER = { locale: 'en', timezoneId: 'Africa/Dakar', viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 } as const;
const T_A = 'a0000000-0000-0000-0000-000000000000';
const W_A2 = 'a0000000-0000-0000-0000-00000000a002';

/** Records the M22 review data: a rule-raised alert, an ethics review waiting for the auditor, a published transparency report and policy. */
function seed() {
  const database = process.env.THYRON_E2E_DB ?? 'thyron_e2e';
  const sql = `
    SET session_replication_role = replica;
    INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
      ('99999999-0000-0000-0000-00000000e221', 'staff|e2e-m22-writer', 'Policy writer', 'human', 'platform_super_admin', 'active'),
      ('99999999-0000-0000-0000-00000000e222', 'staff|e2e-m22-approver', 'Policy approver', 'human', 'platform_super_admin', 'active') ON CONFLICT DO NOTHING;
    INSERT INTO intelligence.threat_rules (id, tenant_id, workspace_id, rule_code, name, indicator_type, match_kind, keywords, confidence, severity, status, created_by, activated_by, activated_at)
    VALUES ('eeee0000-0000-0000-0000-000000000221', '${T_A}', '${W_A2}', 'TDR-22', 'Contaminated water rumour', 'disinformation_narrative', 'keywords', '{contaminated water,boil notice}', 60, 'high', 'active',
            '11111111-0000-0000-0000-0000000000f6', '11111111-0000-0000-0000-0000000000f6', now()) ON CONFLICT DO NOTHING;
    INSERT INTO intelligence.threat_indicators (id, tenant_id, workspace_id, indicator_type, value, confidence, origin, rule_id)
    VALUES ('eeee0000-0000-0000-0000-000000000222', '${T_A}', '${W_A2}', 'disinformation_narrative', 'contaminated water', 60, 'rule', 'eeee0000-0000-0000-0000-000000000221') ON CONFLICT DO NOTHING;
    INSERT INTO intelligence.alerts (id, tenant_id, workspace_id, module_code, severity, title, generated_by, indicator_id, rule_code)
    VALUES ('eeee0000-0000-0000-0000-000000000223', '${T_A}', '${W_A2}', 'threat_detection', 'high', 'TDR-22: contaminated water rumour', 'rule', 'eeee0000-0000-0000-0000-000000000222', 'TDR-22') ON CONFLICT DO NOTHING;
    INSERT INTO compliance.ethics_reviews (id, tenant_id, use_case, purpose, safeguards, reviewers, requested_by)
    VALUES ('eeee0000-0000-0000-0000-000000000224', '${T_A}', 'guest_access', 'Share selected case files with the prosecutor''s office for the water-supply inquiry',
            'Time-limited guest access, watermarked exports, revoked when the inquiry closes', '{11111111-0000-0000-0000-0000000000f4}', '11111111-0000-0000-0000-0000000013a0') ON CONFLICT DO NOTHING;
    INSERT INTO global.transparency_settings (id, publishing_enabled, cadence, reason) VALUES (1, true, 'half_yearly', 'Review data for the M22 screenshots')
      ON CONFLICT (id) DO UPDATE SET publishing_enabled = true, cadence = 'half_yearly';
    INSERT INTO global.transparency_reports (period_start, period_end, figures, records, published_by)
    VALUES ('2026-01-01', '2026-07-01', '{"by_authority": {"court": 1, "law_enforcement": 1}, "by_type": {"customer_data": 2}, "by_outcome": {"refused": 1, "complied": 1},
            "refusal_grounds": {"no_legal_basis": 1}, "legal_basis_cited": 1, "customer_notified": 2}', 2, '99999999-0000-0000-0000-00000000e221') ON CONFLICT DO NOTHING;
    INSERT INTO global.policy_documents (policy_kind, language, version, legal_text, summary, legal_text_sha256, effective_from, written_by, approved_by, approved_at)
    VALUES ('privacy', 'en', 1, 'Test legal text of the privacy notice for the review screenshots; not a real notice. ' || repeat('Clause. ', 10),
            'We keep your organisation''s data where your contract says, never sell it, and tell you about every government request we may disclose.',
            repeat('a', 64), '2026-12-01', '99999999-0000-0000-0000-00000000e221', '99999999-0000-0000-0000-00000000e222', now()) ON CONFLICT DO NOTHING;
    SET session_replication_role = origin;`;
  execFileSync('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', database], { input: sql, stdio: ['pipe', 'ignore', 'pipe'] });
}

async function as(browser: Browser, appUrl: string, sub: string, options: Record<string, unknown> = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ ...BROWSER, ...options });
  const page = await context.newPage();
  await signInAs(page, appUrl, sub);
  await expect(page.locator('[data-synthetic="dashboard-ready"]')).toBeVisible();
  return { context, page };
}

async function go(page: Page, path: string) {
  await page.evaluate((p) => { history.pushState(null, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path);
}

/** A screenshot of the viewport; `live` for a page that keeps a stream open (it is never network-idle). */
async function shot(page: Page, name: string, live = false) {
  if (!OUT) return;
  if (!live) await page.waitForLoadState('networkidle');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(OUT, name) });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => { applyAgencyFixtures(); seed(); });

test('a person sees their sign-ins and devices; an administrator sees the people they oversee', async ({ browser, stack }) => {
  const { context, page } = await as(browser, stack.appUrl, 'idp|clientadmin');
  await go(page, '/trust');
  await expect(page.getByRole('heading', { level: 1, name: 'Trust centre' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Sign-in history' })).toBeVisible();
  await expectAccessible(page);
  await shot(page, 'a-security-centre.png');
  await page.getByRole('checkbox', { name: 'Show the people I oversee' }).check();
  await expect(page.getByRole('columnheader', { name: 'Person' }).first()).toBeVisible();
  await page.getByRole('table', { name: 'Sign-in history' }).getByRole('button', { name: 'End session' }).first().click();
  await expect(page.getByRole('alertdialog', { name: 'End session' })).toBeVisible();
  await shot(page, 'a-revoke-session.png');
  await page.getByRole('alertdialog').getByRole('button', { name: /Cancel/ }).click();
  await go(page, '/trust?tab=passkeys');
  await expect(page.getByText(/Passkeys are not offered here/)).toBeVisible();
  await shot(page, 'a-passkeys-not-offered.png');
  await context.close();
});

test('an analyst asks why an alert fired', async ({ browser, stack }) => {
  const { context, page } = await as(browser, stack.appUrl, 'idp|analyst');
  await go(page, '/intelligence/alerts');
  await page.getByRole('button', { name: 'Why did “TDR-22: contaminated water rumour” fire?' }).click();
  await expect(page.getByRole('dialog', { name: 'Why this alert fired' }).getByText('Contaminated water rumour')).toBeVisible();
  await shot(page, 'a-why-alert.png', true);
  await context.close();
});

test('an auditor reports, exports the audit chain and decides an ethics review', async ({ browser, stack }) => {
  const { context, page } = await as(browser, stack.appUrl, 'idp|auditor');
  await go(page, '/trust?tab=reports');
  await expect(page.getByRole('heading', { level: 2, name: 'Compliance reports' })).toBeVisible();
  await shot(page, 'a-compliance-reports.png');
  await go(page, '/trust?tab=chain');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export' }).click();
  await download;
  await expect(page.getByText('Last hash', { exact: true })).toBeVisible();
  await shot(page, 'a-audit-chain.png');
  await go(page, '/trust?tab=ethics');
  await expect(page.getByText('Share selected case files', { exact: false }).first()).toBeVisible();
  await expectAccessible(page);
  await shot(page, 'a-ethics-review.png');
  await go(page, '/trust?tab=transparency');
  await expect(page.getByText('Requests counted').first()).toBeVisible();
  await shot(page, 'a-transparency.png');
  await go(page, '/trust?tab=policies');
  await expect(page.getByText(/never sell it/)).toBeVisible();
  await shot(page, 'a-policies.png');
  await context.close();
});

test('the trust centre right to left, in Arabic', async ({ browser, stack }) => {
  // An Arabic browser: the portal follows it (Arabic is a beta language pack).
  const { context, page } = await as(browser, stack.appUrl, 'idp|clientadmin', { locale: 'ar' });
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await go(page, '/trust');
  await expect(page.getByRole('heading', { level: 1, name: 'مركز الثقة' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'سجل تسجيلات الدخول' })).toBeVisible();
  await expectAccessible(page);
  await shot(page, 'a-trust-centre-ar.png');
  await context.close();
});
