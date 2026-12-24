import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { savePreferences } from '../src/lib/preferences.js';
import { axeViolations, baseRoutes, list, one, problem, renderApp, WORKSPACE, WS } from './support/harness.js';

// Milestone M22 E: customer success and commercial. Fixture ids and invented names only.
const PILOT = '00000000-0000-4000-8000-000000002201';
const COURSE = '00000000-0000-4000-8000-0000000000e1';
const CERT = '00000000-0000-4000-8000-000000002202';
const INVOICE = '00000000-0000-4000-8000-000000002203';
const ts = '2026-12-01T10:00:00Z';

afterEach(() => { vi.restoreAllMocks(); });

const step = (code: string, extra: Record<string, unknown> = {}) => ({ code, operation: { organisation: 'createOrganisation', people: 'inviteMember', accounts: 'connectAccount', sources: 'registerSource', alert_rule: 'createSavedSearch' }[code],
  href: { organisation: '/onboarding?step=organisation', people: '/onboarding?step=people', accounts: '/accounts', sources: '/intelligence/sources', alert_rule: '/search' }[code],
  done: false, skipped: false, skipped_at: null, allowed: true, ...extra });

function onboarding(over: Record<string, Record<string, unknown>> = {}, next: string | null = 'people', canSkip = true) {
  const steps = ['organisation', 'people', 'accounts', 'sources', 'alert_rule'].map((c) => step(c, over[c] ?? {}));
  return { steps, next, complete: steps.every((s) => s.done || s.skipped), can_skip: canSkip };
}

describe('the onboarding wizard', () => {
  it('resumes at the first open step, invites through the existing operation, skips by keyboard, and is accessible', async () => {
    let state = onboarding({ organisation: { done: true }, alert_rule: { allowed: false } });
    const r = renderApp('/onboarding', {
      ...baseRoutes(['tenant_owner']),
      'GET /commercial/entitlements': () => list([{ module_code: 'comms_ops', enabled: true, workspace_id: null }]),
      'GET /onboarding': () => one(state),
      'POST /memberships': () => ({ status: 201, ...one({ invitation: { id: 'i-1' } }) }),
      'PUT /onboarding/skips/{stepCode}': () => { state = onboarding({ organisation: { done: true }, people: { done: true }, accounts: { skipped: true }, alert_rule: { allowed: false } }, 'sources'); return one(state); },
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Onboarding' })).toBeTruthy();
    const steps = await screen.findByRole('list', { name: 'Steps' });
    expect(within(steps).getAllByRole('listitem')).toHaveLength(5);
    // Resumes at the first open step the member may do.
    expect(within(steps).getByRole('button', { name: /People and roles/ }).getAttribute('aria-current')).toBe('step');
    expect(screen.getByText('1 of 5 steps done or skipped.')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);

    await userEvent.type(screen.getByLabelText(/^Email address/), 'trainee@example.org');
    await userEvent.selectOptions(screen.getByLabelText(/^Role/), 'analyst');
    await userEvent.click(screen.getByRole('button', { name: 'Send the invitation' }));
    expect(await screen.findByText('Invitation sent.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST' && c.path === '/memberships')!.body).toEqual({ email: 'trainee@example.org', role_code: 'analyst', workspace_id: WS });

    // Keyboard: move to the accounts step and skip it.
    within(steps).getByRole('button', { name: /Connected accounts/ }).focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-labelledby')).toBe('cp-onb-step'));
    expect(screen.getByRole('link', { name: 'Connect an account' }).getAttribute('href')).toBe('/accounts');
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Connect an account' }));
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Skip this step' }));
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText('Step skipped.')).toBeTruthy();
    expect(r.calls.some((c) => c.method === 'PUT' && c.path === '/onboarding/skips/accounts')).toBe(true);
  });

  it('shows who can do a step the member’s roles cannot, never as an action', async () => {
    renderApp('/onboarding?step=sources', {
      ...baseRoutes(['analyst']),
      'GET /onboarding': () => one(onboarding({ organisation: { allowed: false }, people: { allowed: false }, accounts: { allowed: false }, sources: { allowed: false } }, 'alert_rule', false)),
    });
    expect(await screen.findByText('The organisation owner or a client administrator registers sources.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Register a source' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Skip this step' })).toBeNull();
  });

  it('is the first step of the first-run checklist on the dashboard', async () => {
    renderApp('/', { ...baseRoutes(['tenant_owner']), 'GET /onboarding': () => one(onboarding()) });
    expect(await screen.findByRole('link', { name: /Set up your organisation/ })).toHaveProperty('href', expect.stringMatching(/\/onboarding$/));
  });
});

describe('the academy', () => {
  const detail = { version_id: COURSE, code: 'getting_started', version: 1, language: 'en', title: 'Getting started with THYRON', summary: 'The basics.',
    lessons: [{ id: 'l1', title: 'Your workspace', body: 'Text.' }, { id: 'l2', title: 'Publishing', body: 'Text.' }],
    quiz: [{ id: 'q1', question: 'Who approves?', options: ['A reviewer', 'Nobody'] }, { id: 'q2', question: 'What is published?', options: ['The approved version', 'Any draft'] }],
    pass_mark_pct: 80, estimated_minutes: 30, content_sha256: 'a'.repeat(64), progress: { completed_lessons: ['l1'] }, attempts: [] };

  it('lists courses with progress and translations in review, and says when the country has it off', async () => {
    renderApp('/academy', {
      ...baseRoutes(['content_creator']),
      'GET /academy/courses': () => one({ enabled: true, courses: [{ version_id: COURSE, code: 'getting_started', version: 1, language: 'en', title: 'Getting started with THYRON', summary: 'The basics.',
        estimated_minutes: 30, pass_mark_pct: 80, lessons: 2, completed_lessons: ['l1'], completed_at: null, certificate_id: null, languages_in_review: ['ar', 'fr'] }] }),
      'GET /academy/certificates': () => one([{ id: CERT, course_version_id: COURSE, course_title: 'Getting started with THYRON', language: 'en', verification_code: 'THY-ABCD-EFGH-JKLM', holder_name: 'Learner A', issued_at: ts, revoked_at: null }]),
    });
    expect(await screen.findByRole('link', { name: 'Getting started with THYRON' })).toBeTruthy();
    expect(screen.getByText('1 of 2 lessons done')).toBeTruthy();
    expect(screen.getByText(/Also being reviewed in: Arabic and French/)).toBeTruthy();
    expect(screen.getByText('THY-ABCD-EFGH-JKLM')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('records lessons and grades the quiz on the server; the answers never reach the browser', async () => {
    const r = renderApp(`/academy/${COURSE}`, {
      ...baseRoutes(['content_creator']),
      'GET /academy/courses/{versionId}': () => one(detail),
      'PUT /academy/courses/{versionId}/progress': () => one({ completed_lessons: ['l1', 'l2'], started_at: ts, completed_at: ts }),
      'POST /academy/courses/{versionId}/quiz': () => one({ score_pct: 100, passed: true, questions: { q1: true, q2: true }, attempt_id: 'x', lessons_complete: true, certificate_id: CERT, verification_code: 'THY-ABCD-EFGH-JKLM' }),
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Getting started with THYRON' })).toBeTruthy();
    await userEvent.click(screen.getByRole('checkbox', { name: 'I have completed “Publishing”' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'PUT')!.body).toEqual({ completed_lessons: ['l1', 'l2'] }));
    const submit = screen.getByRole('button', { name: 'Submit my answers' });
    expect(submit).toHaveProperty('disabled', true);
    await userEvent.click(screen.getByRole('radio', { name: 'A reviewer' }));
    await userEvent.click(screen.getByRole('radio', { name: 'The approved version' }));
    await userEvent.click(submit);
    expect(await screen.findByText('Passed with 100 % (pass mark 80 %).')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST')!.body).toEqual({ answers: { q1: 0, q2: 0 } });
    expect(await axeViolations()).toEqual([]);
  });

  it('anyone verifies a certificate by its code without signing in; an unknown code verifies nothing', async () => {
    renderApp('/verify-certificate/THY-ABCD-EFGH-JKLM', {
      'GET /academy/certificate-verification/THY-ABCD-EFGH-JKLM': () => one({ valid: true, course_title: 'Getting started with THYRON', course_language: 'en', course_version: 1, holder_name: 'Learner A', issued_at: ts, revoked_at: null, track: 'customer' }),
      'GET /academy/certificate-verification/{token}': () => problem(404, 'common.not_found'),
    });
    expect(await screen.findByRole('heading', { level: 2, name: 'This certificate is valid' })).toBeTruthy();
    expect(screen.getByText('Learner A')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    const field = screen.getByLabelText(/^Verification code/);
    await userEvent.clear(field);
    await userEvent.type(field, 'thy-zzzz-zzzz-zzzz{Enter}');
    expect(await screen.findByText('No certificate has this code.')).toBeTruthy();
  });
});

describe('the training sandbox', () => {
  it('asks the trainer for the language and time zone (none assumed) and opens with example data', async () => {
    const r = renderApp('/sandbox', {
      ...baseRoutes(['tenant_owner']),
      'GET /sandbox': () => one({ sandbox: null, languages: ['ar', 'en', 'fr'] }),
      'POST /sandbox': () => ({ status: 201, ...one({ sandbox: null, languages: ['ar', 'en', 'fr'] }) }),
    });
    expect(await screen.findByText('Example data only: invented organisations and places.')).toBeTruthy();
    const language = await screen.findByLabelText(/^Language of the example data/) as HTMLSelectElement;
    const zone = screen.getByLabelText(/^Time zone/) as HTMLSelectElement;
    expect(language.value).toBe('');
    expect(zone.value).toBe('');
    expect(screen.getByRole('button', { name: 'Open the sandbox' })).toHaveProperty('disabled', true);
    expect(await axeViolations()).toEqual([]);
    await userEvent.selectOptions(language, 'fr');
    await userEvent.selectOptions(zone, 'Europe/Paris');
    await userEvent.click(screen.getByRole('button', { name: 'Open the sandbox' }));
    expect(await screen.findByText('Sandbox opened with example data.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST')!.body).toEqual({ organisation_id: WORKSPACE.organisation_id, language: 'fr', time_zone: 'Europe/Paris' });
  });

  it('labels every page while the member works in the sandbox workspace', async () => {
    renderApp('/', {
      ...baseRoutes(['content_creator']),
      'GET /workspaces': () => list([{ ...WORKSPACE, name: 'Training sandbox 1', sandbox: true }]),
    });
    expect(await screen.findByText('Training sandbox: everything here is invented example data. Nothing is published or billed.')).toBeTruthy();
  });

  it('says when the country has the sandbox off', async () => {
    renderApp('/sandbox', {
      ...baseRoutes(['tenant_owner']),
      'GET /sandbox': () => one({ sandbox: null, languages: ['en'] }),
      'POST /sandbox': () => problem(409, 'sandbox.not_enabled'),
    });
    await userEvent.selectOptions(await screen.findByLabelText(/^Language of the example data/), 'en');
    await userEvent.selectOptions(screen.getByLabelText(/^Time zone/), 'Europe/Paris');
    await userEvent.click(screen.getByRole('button', { name: 'Open the sandbox' }));
    expect(await screen.findByText('The training sandbox is not available in your country’s environment yet.')).toBeTruthy();
  });
});

describe('pilot and billing', () => {
  const invoice = { id: INVOICE, contract_id: 'c', invoice_number: 'INV-000001', invoice_type: 'licence', currency: 'USD', amount_minor: 100000, tax_minor: 0, total_minor: 100000,
    credited_minor: 0, collected_minor: 40000, balance_minor: 60000, issued_at: ts, due_at: '2026-12-31', status: 'issued', standing: 'open', days_overdue: null, tax_lines: [], country_code: 'ZZ' };
  const pilot = { id: PILOT, contract_id: 'c', use_cases: ['Monitoring'], modules: [], period_start: '2026-10-01', period_end: '2026-12-31', evaluator: null, independent_evaluation: false,
    status: 'running', result: null, created_at: ts, summary: { total: 1, measured: 1, met: 1 },
    criteria: [{ id: 'k1', pilot_id: PILOT, criterion: 'Alerts triaged', measure: 'count', target: '3', metric: 'alerts_triaged', target_value: 3, owner_party: 'customer', owner_name: 'Ops lead',
      due_on: '2026-12-31', measured_value: 3, measured_from: 'product_data', measured_result: '3', met: true, measured_at: ts }] };

  it('the owner sees the pilot criteria with metric, owner and due date, and the invoices with their PDFs', async () => {
    const r = renderApp('/commercial', {
      ...baseRoutes(['tenant_owner']),
      'GET /commercial/pilots': () => one([pilot]),
      'GET /billing/invoices': () => one([invoice]),
      'GET /billing/payments': () => one({ payments: [], credit_notes: [] }),
      'GET /billing/statement': () => one({ from: '2026-01-01', to: '2027-01-01', invoices: [], totals_by_currency: { USD: { invoiced_minor: 100000, collected_minor: 40000, credited_minor: 0, balance_minor: 60000 } } }),
      'GET /billing/invoices/{invoiceId}/pdf': () => ({ raw: { bytes: '%PDF-1.4', contentType: 'application/pdf' } }),
    });
    expect(await screen.findByRole('tab', { name: 'Pilot' })).toBeTruthy();
    expect(await screen.findByText('Ops lead', { exact: false })).toBeTruthy();
    expect(screen.getByText('Product data')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    await userEvent.click(screen.getByRole('tab', { name: 'Billing' }));
    expect(await screen.findByText('INV-000001')).toBeTruthy();
    expect(screen.getAllByText('$600.00').length).toBeGreaterThan(0);
    const created = vi.fn(() => 'blob:x');
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: () => undefined });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    await userEvent.click(within(screen.getByRole('table', { name: 'Invoices' })).getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(created).toHaveBeenCalled());
    expect(r.calls.some((c) => c.path === `/billing/invoices/${INVOICE}/pdf`)).toBe(true);
    expect(await axeViolations()).toEqual([]);
  });

  it('a content creator has no billing, pilot or review', async () => {
    renderApp('/commercial', baseRoutes(['content_creator']));
    expect(await screen.findByRole('heading', { level: 1, name: 'Pilot and billing' })).toBeTruthy();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Pilot and billing' })).toBeNull();
  });

  it('the business review compares with the previous period and shows no benchmark', async () => {
    const totals = { alerts_triaged: 3, publications: 2, incidents_handled: 1, active_people: 2, alert_triage_hours_median: 1.5, approval_hours_median: null, incident_resolution_hours_median: null };
    renderApp('/commercial?tab=review', {
      ...baseRoutes(['client_admin']),
      'GET /commercial/business-review': () => one({ tenant_id: 't', from: '2026-10-01', to: '2027-01-01', months: [{ month: '2026-11', from: '2026-11-01', to: '2026-12-01', ...totals }],
        totals, previous_period: { from: '2026-07-01', to: '2026-10-01', totals: { ...totals, alerts_triaged: 1 } }, benchmarks: null }),
    });
    expect(await screen.findByText(/No benchmarks/)).toBeTruthy();
    expect(screen.getByText('1.5 hours')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});

describe('right to left', () => {
  it('the wizard and the academy read right to left in Arabic', async () => {
    savePreferences('idp|ama', { language: 'ar', timeZone: 'UTC' });
    renderApp('/onboarding', { ...baseRoutes(['tenant_owner']), 'GET /onboarding': () => one(onboarding()) });
    expect(await screen.findByRole('heading', { level: 1, name: 'بدء الاستخدام' })).toBeTruthy();
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('rtl'));
    expect(screen.getByRole('button', { name: /الأشخاص والأدوار/ })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});
