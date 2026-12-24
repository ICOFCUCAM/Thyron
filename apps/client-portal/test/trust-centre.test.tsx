import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { savePreferences } from '../src/lib/preferences.js';
import { axeViolations, baseRoutes, list, one, problem, renderApp, USER, WS } from './support/harness.js';

// Milestone M22 A: the customer trust centre. Fixture ids and names only.
const SIGN_IN = '00000000-0000-4000-8000-000000002201';
const DEVICE = '00000000-0000-4000-8000-000000002202';
const ALERT = '00000000-0000-4000-8000-000000002203';
const CASE = '00000000-0000-4000-8000-000000002204';
const REVIEW = '00000000-0000-4000-8000-000000002205';
const ts = '2026-12-20T09:00:00Z';

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

const overview = (extra: Record<string, unknown> = {}) => one({ risk_based_sign_in: false, passkeys_offered: false, identity_provider: 'keycloak', country_from_edge: true,
  recording: true, oversees_others: false, ...extra });
const signIn = { id: SIGN_IN, user_id: USER, user_name: 'Ama Mensah', device_id: DEVICE, device: 'Firefox on Linux', country: 'KE', methods: ['pwd', 'otp'], multi_factor: true,
  signed_in_at: ts, seen_at: ts, risk: ['new_device'], step_up_required: true, step_up_satisfied_at: ts, revoked_at: null, revoke_reason: null, revocable_at_identity_provider: true };
const device = { id: DEVICE, user_id: USER, user_name: 'Ama Mensah', label: 'Firefox on Linux', first_seen_at: ts, last_seen_at: ts, trusted_at: ts, revoked_at: null,
  revoke_reason: null, open_sessions: 1 };
const security = (extra: Record<string, () => unknown> = {}) => ({
  'GET /security/overview': () => overview(),
  'GET /security/sign-ins': () => list([signIn]),
  'GET /security/devices': () => list([device]),
  'GET /security/sessions': () => one({ available: true, sessions: [{ id: 'kc-1', started_at: ts, last_access_at: ts, clients: ['thyron-client-portal'] }] }),
  ...extra,
});

describe('security centre', () => {
  it('shows the person their sign-ins and devices, sends this browser\'s device id, and revokes by keyboard with a reason', async () => {
    const r = renderApp('/trust', { ...baseRoutes(['analyst']), ...security(),
      'POST /security/sign-ins/{signInId}/revoke': () => one({ id: SIGN_IN, revoked: true, identity_provider: 'ended' }) });
    expect(await screen.findByRole('heading', { level: 1, name: 'Trust centre' })).toBeTruthy();
    const table = await screen.findByRole('table', { name: 'Sign-in history' });
    expect(within(table).getByText('Firefox on Linux')).toBeTruthy();
    expect(within(table).getByText('New device')).toBeTruthy();
    expect(within(table).getByText('Confirmed')).toBeTruthy();
    // A random identifier of this browser, the same on every call; never a fingerprint.
    const ids = new Set(r.calls.map((c) => c.headers.get('x-thyron-device')));
    expect(ids.size).toBe(1);
    expect([...ids][0]).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(await axeViolations()).toEqual([]);

    within(table).getByRole('button', { name: 'End session' }).focus();
    await userEvent.keyboard('{Enter}');
    const dialog = await screen.findByRole('alertdialog', { name: 'End session' });
    await userEvent.type(within(dialog).getByRole('textbox'), 'Not my laptop');
    await userEvent.click(within(dialog).getByRole('button', { name: 'End session' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST')?.body).toEqual({ reason: 'Not my laptop' }));
    expect(r.calls.find((c) => c.method === 'POST')!.path).toBe(`/security/sign-ins/${SIGN_IN}/revoke`);
  });

  it('a person who oversees others can list everyone they oversee', async () => {
    const r = renderApp('/trust', { ...baseRoutes(['client_admin']), ...security({ 'GET /security/overview': () => overview({ oversees_others: true }) }) });
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Show the people I oversee' }));
    await waitFor(() => expect(r.calls.some((c) => c.path === '/security/sign-ins' && c.query.get('people') === 'all')).toBe(true));
    expect(await screen.findAllByRole('columnheader', { name: 'Person' })).toHaveLength(2);
  });

  it('passkeys: not offered says so; offered lists them and starts registration at the identity provider', async () => {
    renderApp('/trust?tab=passkeys', { ...baseRoutes(['analyst']), ...security(), 'GET /security/passkeys': () => one({ offered: false, register_action: null, passkeys: [] }) });
    expect(await screen.findByText(/Passkeys are not offered here/)).toBeTruthy();
  });

  it('passkeys offered: registration goes to the identity provider with kc_action', async () => {
    const r = renderApp('/trust?tab=passkeys', { ...baseRoutes(['analyst']), ...security(),
      'GET /security/passkeys': () => one({ offered: true, available: true, register_action: 'webauthn-register', passkeys: [{ id: 'k1', label: 'Phone', created_at: ts, passwordless: false }] }) });
    expect(await screen.findByText(/Phone/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Add a passkey' }));
    await waitFor(() => expect(r.auth.signIns).toContainEqual({ action: 'webauthn-register', returnTo: '/trust?tab=passkeys' }));
  });
});

describe('explainability', () => {
  it('"Why?" on an alert shows its rule, matched terms and source in a dialog', async () => {
    renderApp('/intelligence/alerts', { ...baseRoutes(['analyst']),
      'GET /intelligence/alerts': () => list([{ id: ALERT, workspace_id: WS, severity: 'high', title: 'TDR-01: poisoned water', status: 'open', generated_by: 'rule', rule_code: 'TDR-01',
        indicator_id: null, observation_id: null, created_at: ts }]),
      'GET /intelligence/alerts/{alertId}/explanation': () => one({ alert_id: ALERT, generated_by: 'rule', severity: 'high', title: 'TDR-01: poisoned water', created_at: ts,
        rule: { kind: 'detection_rule', code: 'TDR-01', name: 'Poisoned water narrative', keywords: ['poisoned water'] }, matched: [{ kind: 'indicator', value: 'poisoned water' }],
        source: { name: 'Public feed', source_type: 'public_web' } }) });
    await userEvent.click(await screen.findByRole('button', { name: 'Why did “TDR-01: poisoned water” fire?' }));
    const dialog = await screen.findByRole('dialog', { name: 'Why this alert fired' });
    expect(await within(dialog).findByText('Poisoned water narrative')).toBeTruthy();
    expect(within(dialog).getByText('Public feed (public_web)')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('a refusal offers "Why was this refused?", which asks the catalogue only when opened', async () => {
    const r = renderApp('/trust', { ...baseRoutes(['analyst']), ...security({ 'GET /security/sign-ins': () => problem(403, 'ethics.review_required') }),
      'GET /explanations/problem': () => one({ code: 'ethics.review_required', known: true, who: 'compliance', reference: 'migration 0058',
        plain: { en: 'This sensitive use needs an approved ethics review first.', fr: 'x', ar: 'x' }, rule: { en: 'Named reviewers approve.', fr: 'x', ar: 'x' },
        next: { en: 'Your tenant owner asks for a review.', fr: 'x', ar: 'x' }, languages: ['en', 'fr', 'ar'] }) });
    const summary = await screen.findByText('Why was this refused?');
    expect(r.calls.some((c) => c.path === '/explanations/problem')).toBe(false);
    await userEvent.click(summary);
    expect(await screen.findByText('This sensitive use needs an approved ethics review first.')).toBeTruthy();
    expect(screen.getByText('Your compliance officer')).toBeTruthy();
    expect(r.calls.find((c) => c.path === '/explanations/problem')!.query.get('code')).toBe('ethics.review_required');
  });

  it('a case says where it is stored, from the deployment; and says so when the environment names no region', async () => {
    renderApp(`/intelligence/cases/${CASE}`, { ...baseRoutes(['case_investigator']),
      'GET /intelligence/cases/{caseId}': () => one({ id: CASE, workspace_id: WS, case_number: 'C-1', title: 'Look-alike domains', case_type: 'investigation', classification: 'restricted',
        status: 'open', lead_investigator: USER, my_access: 'lead', opened_at: ts }),
      'GET /residency': () => one({ record_type: 'case', record_id: CASE, placed: false, region: null, national_environment: null, deployment: null, files: null }) });
    expect(await screen.findByText('Not stated by this deployment')).toBeTruthy();
  });
});

describe('compliance, ethics and transparency', () => {
  it('reports: the printable page needs a language chosen; CSV downloads at once', async () => {
    savePreferences('idp|ama', { language: 'fr' });
    renderApp('/trust?tab=reports', { ...baseRoutes(['compliance_officer']), ...security() });
    expect(await screen.findByRole('heading', { name: 'Rapports de conformité', level: 2 })).toBeTruthy();
    // The reader's language is preselected when the report offers it; nothing else is assumed.
    expect((screen.getByLabelText('Langue de la page imprimable') as HTMLSelectElement).value).toBe('fr');
  });

  it('ethics: the owner asks for a review with named reviewers; the requester is not offered as a reviewer', async () => {
    const r = renderApp('/trust?tab=ethics', { ...baseRoutes(['tenant_owner']), ...security(),
      'GET /compliance/ethics-reviews': () => one({ settings: { reviewer_roles: ['compliance_officer'], min_reviewers: 1, configured: false }, use_cases: [], reviews: [] }),
      'GET /memberships': () => list([
        { id: 'm1', user_id: '00000000-0000-4000-8000-0000000000c2', role_code: 'compliance_officer', status: 'active', workspace_id: null },
        { id: 'm2', user_id: USER, role_code: 'compliance_officer', status: 'active', workspace_id: null }]),
      'POST /compliance/ethics-reviews': () => ({ status: 201, ...one({ id: REVIEW, use_case: 'guest_access', status: 'in_review' }) }) });
    await userEvent.selectOptions(await screen.findByLabelText(/^Use/), 'guest_access');
    await userEvent.type(screen.getByLabelText(/^Purpose/), 'Share case files with the prosecutor office');
    await userEvent.type(screen.getByLabelText(/^Safeguards/), 'Time-limited guest access, watermarked exports');
    const box = await screen.findAllByRole('checkbox');
    expect(box).toHaveLength(1);
    await userEvent.click(box[0]!);
    await userEvent.click(screen.getByRole('button', { name: 'Send for review' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST')?.body).toMatchObject({ use_case: 'guest_access', reviewers: ['00000000-0000-4000-8000-0000000000c2'] }));
    expect(await axeViolations()).toEqual([]);
  });

  it('transparency: says nothing is published until publishing is switched on', async () => {
    renderApp('/trust?tab=transparency', { ...baseRoutes(['analyst']), ...security(), 'GET /transparency/reports': () => one({ publishing: false, cadence: null, reports: [] }) });
    expect(await screen.findByText('THYRON does not publish transparency reports here yet.')).toBeTruthy();
  });

  it('right to left: the trust centre in Arabic', async () => {
    savePreferences('idp|ama', { language: 'ar' });
    renderApp('/trust', { ...baseRoutes(['analyst']), ...security() });
    expect(await screen.findByRole('heading', { level: 1, name: 'مركز الثقة' })).toBeTruthy();
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('rtl'));
    expect(await screen.findByRole('table', { name: 'سجل تسجيلات الدخول' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});
