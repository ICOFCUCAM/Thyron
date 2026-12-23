import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { axeViolations, baseRoutes, list, one, problem, renderApp, USER, WS } from './support/harness.js';

// Milestone M18, workstream G: notification centre, emergency controls, and the compliance screens.
const DSR = '00000000-0000-4000-8000-0000000018d1';
const CASE = '00000000-0000-4000-8000-0000000018c1';
const SUBJECT = '00000000-0000-4000-8000-0000000018e1';
const notice = (over: Record<string, unknown> = {}) => ({
  id: '00000000-0000-4000-8000-000000001801', kind: 'incident.declared', severity: 'critical', subject_type: 'incident',
  subject_id: '00000000-0000-4000-8000-000000001802', params: { severity: 'SEV1' }, created_at: '2026-12-20T10:00:00Z', read_at: null, ...over,
});
const request = (over: Record<string, unknown> = {}) => ({
  id: DSR, compliance_case_id: CASE, request_type: 'erasure', received_at: '2026-12-01T10:00:00Z', due_at: '2026-12-31T10:00:00Z',
  identity_verified: true, verified_at: '2026-12-02T10:00:00Z', status: 'in_progress', overdue: false, ...over,
});

describe('the notification centre', () => {
  it('shows the unread count in the shell; a notice leads to its subject and is marked read', async () => {
    const r = renderApp('/', {
      ...baseRoutes(['content_creator']),
      'GET /notifications/summary': () => one({ unread: 1, unread_critical: 1 }),
      'GET /notifications': () => list([notice()]),
      'POST /notifications/{id}/read': () => one({ ...notice(), read_at: '2026-12-21T10:00:00Z' }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    const dialog = await screen.findByRole('dialog', { name: 'Notifications' });
    await userEvent.click(within(dialog).getByRole('link', { name: 'A severe incident was declared' }));
    await waitFor(() => expect(window.location.pathname).toBe('/incidents/00000000-0000-4000-8000-000000001802'));
    expect(r.calls.some((c) => c.method === 'POST' && c.path === '/notifications/00000000-0000-4000-8000-000000001801/read')).toBe(true);
  });
});

describe('settings: notification choices and emergency controls', () => {
  it('a member chooses e-mail for a kind; a mandatory kind stays on', async () => {
    const r = renderApp('/settings', {
      ...baseRoutes(['content_creator']),
      'GET /notifications/preferences': () => list([
        { kind: 'incident.declared', severity: 'critical', mandatory: true, email_default: true, in_app: true, email: true },
        { kind: 'review.requested', severity: 'info', mandatory: false, email_default: false, in_app: true, email: false },
      ]),
      'PUT /notifications/preferences/{kind}': (c) => one({ kind: 'review.requested', ...(c.body as object) }),
    });
    const mandatory = await screen.findByRole('checkbox', { name: 'A severe incident was declared: in the application' });
    expect((mandatory as HTMLInputElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Content is waiting for your review: by e-mail' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'PUT')?.body).toEqual({ in_app: true, email: true }));
    // Not a tenant owner: no emergency controls.
    expect(screen.queryByRole('heading', { name: 'Emergency controls' })).toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  it('the tenant owner stops all publishing and all AI work with a reason; a THYRON suspension is not theirs to lift', async () => {
    let suspended = false;
    const r = renderApp('/settings', {
      ...baseRoutes(['tenant_owner']),
      // The owner's Settings also shows the licence and usage card (M18 money and capacity).
      'GET /commercial/capacity': () => one({ licences: [], modules: [], usage: [], api_rate: { requests_per_minute: 600, source: 'deployment_default' } }),
      'GET /publishing/suspension': () => one({ suspended, by_staff: false, reason: suspended ? 'Account compromise' : null }),
      'PUT /publishing/suspension': (c) => { suspended = (c.body as { suspended: boolean }).suspended; return one({ suspended, by_staff: false }); },
      'GET /ai/suspension': () => one({ suspended: false }),
      'PUT /ai/suspension': (c) => one(c.body),
    });
    expect(await screen.findByText('Publishing is running.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Stop all publishing' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.type(within(dialog).getByRole('textbox'), 'Account compromise');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop all publishing' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'PUT' && c.path === '/publishing/suspension')?.body).toEqual({ suspended: true, reason: 'Account compromise' }));
    expect(await screen.findByText('Publishing is suspended for the whole organisation: Account compromise')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Stop all AI work' }));
    const ai = await screen.findByRole('alertdialog');
    await userEvent.type(within(ai).getByRole('textbox'), 'Suspicious drafts');
    await userEvent.click(within(ai).getByRole('button', { name: 'Stop all AI work' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'PUT' && c.path === '/ai/suspension')?.body).toEqual({ suspended: true, reason: 'Suspicious drafts' }));
  });

  it('a suspension by THYRON is shown without a button to lift it', async () => {
    renderApp('/settings', {
      ...baseRoutes(['tenant_owner']),
      // The owner's Settings also shows the licence and usage card (M18 money and capacity).
      'GET /commercial/capacity': () => one({ licences: [], modules: [], usage: [], api_rate: { requests_per_minute: 600, source: 'deployment_default' } }),
      'GET /publishing/suspension': () => one({ suspended: true, by_staff: true, reason: 'Abuse report under review' }),
      'GET /ai/suspension': () => one({ suspended: false }),
    });
    expect(await screen.findByText(/THYRON suspended publishing for the whole organisation: Abuse report under review/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resume publishing' })).toBeNull();
  });
});

describe('compliance', () => {
  it('a data subject request: locate the subject across data classes, then erase after an explicit confirmation', async () => {
    const r = renderApp('/compliance?tab=requests', {
      ...baseRoutes(['compliance_officer']),
      'GET /compliance/data-subject-requests': () => list([request()]),
      'GET /compliance/data-subject-requests/{id}': () => one(request()),
      'GET /compliance/data-subject-requests/{id}/actions': () => list([]),
      'POST /compliance/data-subject-requests/{id}/subject-search': () => one({ request_id: DSR, action_id: USER, user_ids: [SUBJECT],
        results: [{ data_class: 'identity_accounts', table_name: 'identity.memberships', records: 2, ids: [] }, { data_class: 'draft_content', table_name: 'content.assets', records: 5, ids: [] }] }),
      'POST /compliance/data-subject-requests/{id}/erasure': () => one({ request_id: DSR, user_id: SUBJECT, identity_anonymised: true, memberships_revoked: 2 }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Erasure' }));
    await userEvent.type(await screen.findByRole('textbox', { name: 'E-mail address' }), 'person@example.test');
    await userEvent.click(screen.getByRole('button', { name: 'Locate the subject\'s data' }));
    expect(await screen.findByText('One account found')).toBeTruthy();
    const found = screen.getByRole('table', { name: 'Where the subject\'s data is' });
    expect(within(found).getByText('Draft content')).toBeTruthy();
    expect(r.calls.find((c) => c.path.endsWith('/subject-search'))?.body).toEqual({ email: 'person@example.test' });
    expect(window.location.search).not.toContain('person');
    const erase = screen.getByRole('button', { name: 'Erase' });
    expect((erase as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('checkbox', { name: 'I confirm the erasure of this person\'s data' }));
    await userEvent.click(erase);
    await waitFor(() => expect(r.calls.find((c) => c.path.endsWith('/erasure'))?.body).toEqual({ user_id: SUBJECT, confirm: true }));
    expect(await axeViolations()).toEqual([]);
  });

  it('identity must be verified before the subject can be searched', async () => {
    const r = renderApp('/compliance?tab=requests', {
      ...baseRoutes(['compliance_officer']),
      'GET /compliance/data-subject-requests': () => list([request({ status: 'verifying', identity_verified: false, request_type: 'access' })]),
      'GET /compliance/data-subject-requests/{id}': () => one(request({ status: 'verifying', identity_verified: false, request_type: 'access' })),
      'PATCH /compliance/data-subject-requests/{id}': () => one(request({ request_type: 'access' })),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Access' }));
    expect(await screen.findByText(/once their identity is verified/)).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'E-mail address' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Identity verified: start work' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ identity_verified: true, status: 'in_progress' }));
  });

  it('legal holds are placed on a workspace and released with a reason', async () => {
    const r = renderApp('/compliance?tab=holds', {
      ...baseRoutes(['compliance_officer']),
      'GET /compliance/legal-holds': () => list([{ id: '00000000-0000-4000-8000-0000000018f1', scope: { workspace_id: WS }, reason: 'Litigation notice 4', placed_by: USER, placed_at: '2026-12-01T10:00:00Z', released_at: null }]),
      'POST /compliance/legal-holds': () => ({ status: 201, body: one({ id: 'x' }).body }),
      'POST /compliance/legal-holds/{id}/release': () => one({}),
    });
    expect(await screen.findByText('Workspace Communications')).toBeTruthy();
    await userEvent.type(screen.getByRole('textbox', { name: /^Reason/ }), 'Regulator inquiry');
    await userEvent.click(screen.getByRole('button', { name: 'Place a legal hold' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST' && c.path === '/compliance/legal-holds')?.body).toEqual({ scope: { workspace_id: WS }, reason: 'Regulator inquiry' }));
    await userEvent.click(screen.getByRole('button', { name: 'Release' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.type(within(dialog).getByRole('textbox'), 'Inquiry closed');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Release' }));
    await waitFor(() => expect(r.calls.some((c) => c.path.endsWith('/release'))).toBe(true));
  });

  it('retention: what each round did, and a review to resolve; an auditor reads but does not change', async () => {
    renderApp('/compliance?tab=retention', {
      ...baseRoutes(['auditor']),
      'GET /compliance/retention-runs': () => list([{ id: 'r1', run_id: 'run', data_class: 'draft_content', action: 'delete', eligible: 4, deleted: 3, anonymised: 0, held: 1, ran_at: '2026-12-22T02:00:00Z' }]),
      'GET /compliance/retention-reviews': () => list([{ id: 'v1', data_class: 'evidence', cutoff: '2019-12-22', eligible: 7, held: 0, status: 'open' }]),
    });
    const runs = await screen.findByRole('table', { name: 'Latest retention rounds' });
    expect(within(runs).getByText('Draft content')).toBeTruthy();
    expect(await screen.findByText(/Evidence: 7 records older than/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resolve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve a policy' })).toBeNull();
  });

  it('the audit log is filtered and its chain verified', async () => {
    const r = renderApp('/compliance?tab=audit', {
      ...baseRoutes(['auditor']),
      'GET /compliance/audit-events': () => list([{ chain_id: 'c', seq: 12, actor_type: 'user', actor_id: USER, action: 'content.approved', object_type: 'content_asset', object_id: null, outcome: 'success', occurred_at: '2026-12-20T10:00:00Z', prev_hash: 'a'.repeat(64), row_hash: 'b'.repeat(64), details: {} }]),
      'POST /compliance/audit-chain/verification': () => one({ intact: false, first_broken_seq: 12, events: 40, verified_at: '2026-12-22T10:00:00Z' }),
    });
    expect(await screen.findByText('content.approved')).toBeTruthy();
    await userEvent.type(screen.getByRole('textbox', { name: 'Action' }), 'content.approved');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(r.calls.some((c) => c.path === '/compliance/audit-events' && c.query.get('action') === 'content.approved')).toBe(true));
    await userEvent.click(screen.getByRole('button', { name: 'Verify the chain' }));
    expect(await screen.findByText(/The chain is broken at event 12/)).toBeTruthy();
  });

  it('THYRON staff access to the tenant is listed with its reason', async () => {
    renderApp('/compliance?tab=staff-access', {
      ...baseRoutes(['tenant_owner']),
      // The owner's Settings also shows the licence and usage card (M18 money and capacity).
      'GET /commercial/capacity': () => one({ licences: [], modules: [], usage: [], api_rate: { requests_per_minute: 600, source: 'deployment_default' } }),
      'GET /compliance/staff-access-grants': () => list([{ id: 'g1', scopes: ['support_read'], reason: 'Support ticket 4711', requested_at: '2026-12-20T10:00:00Z', status: 'approved', starts_at: '2026-12-20T10:05:00Z', expires_at: '2026-12-20T10:35:00Z' }]),
    });
    expect(await screen.findByText('Support ticket 4711')).toBeTruthy();
    expect(screen.getByText('Support summary')).toBeTruthy();
    // A tenant owner sees only this part of compliance.
    expect(screen.queryByRole('tab', { name: 'Data subject requests' })).toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  it('a refused search shows the API\'s problem', async () => {
    renderApp('/compliance?tab=requests', {
      ...baseRoutes(['compliance_officer']),
      'GET /compliance/data-subject-requests': () => list([request()]),
      'GET /compliance/data-subject-requests/{id}': () => one(request()),
      'POST /compliance/data-subject-requests/{id}/subject-search': () => problem(409, 'compliance.identity_unverified'),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Erasure' }));
    await userEvent.type(await screen.findByRole('textbox', { name: 'Account id' }), SUBJECT);
    await userEvent.click(screen.getByRole('button', { name: 'Locate the subject\'s data' }));
    expect(await screen.findByText('compliance.identity_unverified')).toBeTruthy();
  });
});
