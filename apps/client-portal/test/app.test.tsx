import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ACCOUNT, axeViolations, baseRoutes, CONTENT, fakeAuth, list, one, problem, renderApp, SHA, USER, VERSION, WS } from './support/harness.js';

const draft = {
  id: CONTENT, workspace_id: WS, content_type: 'public_announcement', status: 'draft', language: 'en', created_by: USER,
  created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z',
  current_version: { id: VERSION, asset_id: CONTENT, version_number: 1, title: 'Water supply notice', body: 'Water will be off on Tuesday.', language: 'en', ai_generated: false, content_sha256: SHA, created_at: '2026-12-01T10:00:00Z' },
};
const version = draft.current_version;

describe('the shell', () => {
  it('signed out: a sign-in page marked for the synthetic check; sign-in asks the identity provider', async () => {
    const auth = fakeAuth('signed_out');
    renderApp('/', baseRoutes([]), auth);
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in to THYRON' })).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Sign in' });
    expect(button.getAttribute('data-synthetic')).toBe('sign-in');
    await userEvent.click(button);
    expect(auth.signIns).toHaveLength(1);
    expect(await axeViolations()).toEqual([]);
  });

  it('an expired session says so', async () => {
    renderApp('/', baseRoutes([]), fakeAuth('signed_out', { endedBecause: 'expired' }));
    expect(await screen.findByText('Your session ended. Sign in again to continue.')).toBeTruthy();
  });

  it('dashboard: ready marker once every panel has settled; navigation follows roles', async () => {
    const r = renderApp('/', {
      ...baseRoutes(['content_creator']),
      'GET /content': () => list([{ ...draft, status: 'in_review' }]),
    });
    await waitFor(() => expect(document.querySelector('[data-synthetic="dashboard-ready"]')).not.toBeNull());
    expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Water supply notice' }).getAttribute('href')).toBe(`/content/${CONTENT}`);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Editorial Studio' })).toBeTruthy();
    // A content creator has no publishing, analytics or incident role: those screens are not offered.
    for (const hidden of ['Publishing', 'Analytics Studio', 'Incidents']) expect(within(nav).queryByRole('link', { name: hidden })).toBeNull();
    // Every request names the workspace.
    expect(r.calls.filter((c) => c.path === '/content').every((c) => c.headers.get('x-workspace-id') === WS)).toBe(true);
    expect(await axeViolations()).toEqual([]);
  });

  it('an unknown address shows the not-found page inside the shell', async () => {
    renderApp('/no/such/page', baseRoutes(['content_creator']));
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
    expect(document.title).toBe('Page not found · THYRON');
    expect(screen.getByRole('link', { name: 'Go to the dashboard' })).toBeTruthy();
  });

  it('moving to another screen puts focus on its heading and names the page', async () => {
    renderApp('/', baseRoutes(['content_creator']));
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await userEvent.click(within(nav).getByRole('link', { name: 'Editorial Studio' }));
    const h = await screen.findByRole('heading', { level: 1, name: 'Editorial Studio' });
    await waitFor(() => expect(document.activeElement).toBe(h));
    expect(document.title).toBe('Editorial Studio · THYRON');
    expect(window.location.pathname).toBe('/content');
  });

  it('a problem shows its code and request id', async () => {
    renderApp('/', { ...baseRoutes([]), 'GET /identity/me': () => problem(503, 'common.unavailable', { detail: 'Try later.' }) });
    expect(await screen.findByRole('heading', { level: 1, name: 'Your workspace could not be loaded' })).toBeTruthy();
    expect(screen.getByText('common.unavailable')).toBeTruthy();
    expect(screen.getByText('req-problem-7')).toBeTruthy();
  });

  it('auth.mfa_required from the API asks for a sign-in with a second factor', async () => {
    const auth = fakeAuth();
    renderApp('/', { ...baseRoutes(['content_creator']), 'GET /content': () => problem(401, 'auth.mfa_required') }, auth);
    expect(await screen.findByRole('heading', { level: 1, name: 'Confirm it is you' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(auth.signIns).toEqual([expect.objectContaining({ stepUp: true })]);
  });
});

describe('editorial studio', () => {
  it('creates a draft owned by the workspace organisation', async () => {
    const r = renderApp('/content/new', {
      ...baseRoutes(['content_creator']),
      'POST /content': () => ({ status: 201, ...one(draft) }),
      'GET /content/{id}': () => one(draft),
      'GET /content/{id}/versions': () => list([version]),
    });
    await screen.findByRole('heading', { level: 1, name: 'New draft' });
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findAllByText('Choose the type of item')).not.toHaveLength(0);
    await userEvent.selectOptions(screen.getByLabelText(/^Type/), 'public_announcement');
    await userEvent.type(screen.getByLabelText(/^Title/), 'Water supply notice');
    await userEvent.type(screen.getByLabelText(/^Text/), 'Water will be off on Tuesday.');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Water supply notice' })).toBeTruthy();
    const post = r.calls.find((c) => c.method === 'POST' && c.path === '/content')!;
    expect(post.body).toMatchObject({ workspace_id: WS, content_type: 'public_announcement', title: 'Water supply notice', language: 'en' });
    expect((post.body as Record<string, unknown>).responsible_organisation_id).toBeTruthy();
  });

  it('a reviewer approves the exact version (id and fingerprint); a non-approval needs a reason', async () => {
    const inReview = { ...draft, status: 'in_review', created_by: 'someone-else' };
    const r = renderApp(`/content/${CONTENT}?tab=review`, {
      ...baseRoutes(['editorial_manager']),
      'GET /content/{id}': () => one(inReview),
      'GET /content/{id}/versions': () => list([version]),
      'GET /content/{id}/review-requests': () => list([{ id: 'rr-1', asset_id: CONTENT, version_id: VERSION, requested_by: 'someone-else', status: 'open', created_at: '2026-12-01T11:00:00Z' }]),
      'POST /content/{id}/approvals': () => ({ status: 201, ...one({ id: 'ap-1', version_id: VERSION, version_sha256: SHA, reviewer_id: USER, decision: 'approved', created_at: '2026-12-01T12:00:00Z' }) }),
    });
    await screen.findByRole('heading', { level: 1, name: 'Water supply notice' });
    await userEvent.click(await screen.findByRole('radio', { name: 'Reject' }));
    await userEvent.click(screen.getByRole('button', { name: 'Record decision' }));
    expect((await screen.findAllByText(/Give a reason of at least/)).length).toBeGreaterThan(0);
    expect(r.calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.click(screen.getByRole('radio', { name: 'Approve' }));
    await userEvent.click(screen.getByRole('button', { name: 'Record decision' }));
    expect(await screen.findByText('Version approved.')).toBeTruthy();
    const post = r.calls.find((c) => c.method === 'POST')!;
    expect(post.path).toBe(`/content/${CONTENT}/approvals`);
    expect(post.body).toMatchObject({ version_id: VERSION, version_sha256: SHA, decision: 'approved' });
    expect(await axeViolations()).toEqual([]);
  });

  it('the two-person rule, from the API, is explained', async () => {
    const inReview = { ...draft, status: 'in_review', created_by: 'someone-else' };
    renderApp(`/content/${CONTENT}?tab=review`, {
      ...baseRoutes(['editorial_manager']),
      'GET /content/{id}': () => one(inReview),
      'GET /content/{id}/versions': () => list([version]),
      'POST /content/{id}/approvals': () => problem(409, 'editorial.two_person_rule'),
    });
    await userEvent.click(await screen.findByRole('radio', { name: 'Approve' }));
    await userEvent.click(screen.getByRole('button', { name: 'Record decision' }));
    expect(await screen.findByText('Another person must review this: you cannot approve your own work.')).toBeTruthy();
    expect(screen.getByText('editorial.two_person_rule')).toBeTruthy();
  });
});

describe('publishing', () => {
  it('publishes the approved version with an Idempotency-Key that a retry reuses', async () => {
    const approved = { ...draft, status: 'approved' };
    let attempts = 0;
    const r = renderApp(`/content/${CONTENT}?tab=publishing`, {
      ...baseRoutes(['publishing_operator']),
      'GET /content/{id}': () => one(approved),
      'GET /content/{id}/versions': () => list([version]),
      'GET /content/{id}/approvals': () => list([{ id: 'ap-1', version_id: VERSION, version_sha256: SHA, reviewer_id: 'rev', decision: 'approved', created_at: '2026-12-01T12:00:00Z' }]),
      'GET /accounts': () => list([{ id: ACCOUNT, workspace_id: WS, platform_code: 'facebook', account_name: 'Ministry of Information', ownership_status: 'verified', connection_status: 'connected', publishing_enabled: true }]),
      'POST /publishing/jobs': () => (++attempts === 1 ? problem(409, 'publishing.account_not_connected') : { status: 202, ...one({ id: 'pr-1', job_ids: ['job-1'], status: 'queued', account_count: 1 }) }),
    });
    await userEvent.click(await screen.findByRole('checkbox', { name: /Ministry of Information/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('One of the accounts is not connected.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('1 publication queued.')).toBeTruthy();
    const posts = r.calls.filter((c) => c.method === 'POST' && c.path === '/publishing/jobs');
    expect(posts).toHaveLength(2);
    const key = posts[0]!.headers.get('idempotency-key');
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(posts[1]!.headers.get('idempotency-key')).toBe(key);
    expect(posts[1]!.body).toMatchObject({ content_version_id: VERSION, account_ids: [ACCOUNT], approval_reference: 'ap-1' });
  });
});

describe('licence and usage (M18)', () => {
  const CAPACITY = {
    licences: [{ id: '00000000-0000-4000-8000-000000000111', licence_model: 'perpetual', edition: 'Institutional', licensed_entity: 'Example Ministry', term_start: '2026-01-01',
      term_end: null, status: 'active', standing: 'perpetual', terms: { users: 5 } }],
    modules: [{ module_code: 'comms_ops', name: 'Communications operations', enabled: true, licence_id: '00000000-0000-4000-8000-000000000111' }],
    usage: [
      { metric: 'institutional_users', period: 'instant', contracted_limit: 5, alert_threshold_pct: 80, hard_limit: true, used: 5, limit_reached: true, alert: true },
      { metric: 'storage_gb', period: 'instant', contracted_limit: 100, alert_threshold_pct: 80, hard_limit: true, used: 12.3456, limit_reached: false, alert: false },
    ],
    api_rate: { requests_per_minute: 600, source: 'deployment_default' },
  };

  it('a tenant owner sees licences, limits and use, and no price', async () => {
    const routes = { ...baseRoutes(['tenant_owner']), 'GET /commercial/capacity': () => one(CAPACITY) };
    renderApp('/settings', routes);
    expect(await screen.findByRole('heading', { name: 'Licence and usage' })).toBeTruthy();
    expect(await screen.findByText('Perpetual: does not expire')).toBeTruthy();
    const table = screen.getByRole('table', { name: 'Limits with current use' });
    expect(within(table).getByText('Institutional users')).toBeTruthy();
    expect(table.querySelector('[data-usage-state="limitReached"]')).not.toBeNull();
    expect(screen.getByText(/the deployment’s rate; your licence records none/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/price_|_minor|\bUSD\b/);
  });

  it('dates and the time zones offered come from the national environment, not the device (gap G-1)', async () => {
    const routes = { ...baseRoutes(['content_creator']),
      'GET /organisation/locale': () => one({ default_language: 'en', additional_languages: ['fr'], time_zones: ['Pacific/Chatham', 'Pacific/Auckland'], currency: 'XTS' }) };
    renderApp('/settings', routes);
    const zone = await screen.findByLabelText('Time zone') as HTMLSelectElement;
    await waitFor(() => expect([...zone.options].map((o) => o.value)).toEqual(['Pacific/Chatham', 'Pacific/Auckland']));
    expect(zone.value).toBe('Pacific/Chatham');
    expect(screen.queryByText(/could not read your national environment/)).toBeNull();
  });

  it('if the environment cannot be read, the platform\'s and the device\'s are offered, and the screen says so', async () => {
    const routes = { ...baseRoutes(['content_creator']), 'GET /organisation/locale': () => problem(503, 'service.unavailable') };
    renderApp('/settings', routes);
    expect(await screen.findByText(/could not read your national environment/)).toBeTruthy();
  });

  it('a content creator is not offered the licence view', async () => {
    const { calls } = renderApp('/settings', baseRoutes(['content_creator']));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Licence and usage' })).toBeNull();
    expect(calls.some((c) => c.path === '/commercial/capacity')).toBe(false);
  });
});
