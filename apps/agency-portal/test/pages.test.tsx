import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, creatorWorld, on, ownerWorld, problem, renderApp } from './support/harness.js';
import * as W from './support/world.js';

// "Now" is fixed: the calendar and the dashboard's upcoming list depend on it. Only Date is faked.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(W.NOW)); });

async function ready() {
  await waitFor(() => expect(document.querySelector('[data-synthetic="dashboard-ready"]')).not.toBeNull(), { timeout: 5000 });
}

describe('the dashboard', () => {
  it('shows clients and workspaces, publishing health, accounts needing attention and what is scheduled next', async () => {
    const r = renderApp('/', ownerWorld());
    await ready();
    expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeTruthy();
    const clients = screen.getByRole('table', { name: /Workspaces with their organisation/ });
    expect(within(clients).getByText('Volta Health Desk')).toBeTruthy();
    expect(within(clients).getAllByText('None')).toHaveLength(1);
    const attention = screen.getByRole('region', { name: 'Accounts needing attention' });
    expect(within(attention).getByText('Volta Health')).toBeTruthy();
    expect(within(attention).queryByText('Harmattan News')).toBeNull();
    // In the month calendar and in the list of the next ten, both to the job's page.
    const upcoming = screen.getAllByRole('link', { name: /Harmattan News, Accra Newsroom/ });
    expect(upcoming.length).toBeGreaterThan(0);
    for (const l of upcoming) expect(l.getAttribute('href')).toBe(`/calendar/jobs/${W.WS_AGENCY}/${W.JOB}`);
    // Jobs are read only where the caller's roles allow it, with the workspace header; the API stays the authority.
    const jobReads = r.api.calls.filter((c) => c.path === '/publishing/jobs');
    expect(jobReads.map((c) => c.workspace)).toEqual([W.WS_AGENCY]);
    expect(screen.getByText(/Not shown for 1 workspace/)).toBeTruthy();
    expect(r.api.unhandled).toEqual([]);
    expect(await axeViolations()).toEqual([]);
  });

  it('M20: key figures as tiles, publishing health as a stacked bar with its table, and the month of upcoming publications', async () => {
    renderApp('/', ownerWorld());
    await ready();
    const kpis = screen.getByRole('list', { name: 'Summary' });
    expect(within(kpis).getAllByRole('listitem')).toHaveLength(5);
    expect(within(kpis).getByRole('link', { name: 'Open the Campaign Calendar' }).getAttribute('href')).toBe('/calendar?status=queued');
    // The health chart's table equivalent: a row per workspace whose jobs the roles show, a column per status and the total.
    const health = screen.getByRole('table', { name: 'Publishing jobs by status in each workspace' });
    expect(within(health).getByRole('rowheader', { name: 'Accra Newsroom' })).toBeTruthy();
    expect(within(health).getByRole('columnheader', { name: 'Total' })).toBeTruthy();
    // Enter on a bar opens the calendar filtered to that workspace and status.
    screen.getByRole('img', { name: /Publishing health/ }).focus();
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Campaign Calendar' })).toBeTruthy();
  });

  it('M20: the upcoming calendar lays out the month with the job linked on its day', async () => {
    renderApp('/', ownerWorld());
    await ready();
    const region = screen.getByRole('region', { name: 'Upcoming scheduled publications' });
    const grid = within(region).getAllByRole('table')[0]!;
    expect(within(grid).getByRole('link', { name: /Harmattan News, Accra Newsroom/ }).getAttribute('href')).toBe(`/calendar/jobs/${W.WS_AGENCY}/${W.JOB}`);
    expect(within(grid).getAllByRole('cell').some((c) => c.getAttribute('aria-current') === 'date')).toBe(true);
    expect(await axeViolations()).toEqual([]);
  });

  it('is ready for a content creator with workspace roles only, and shows only what the roles allow', async () => {
    const r = renderApp('/', creatorWorld());
    await ready();
    const nav = screen.getByRole('navigation');
    expect(within(nav).queryByRole('link', { name: 'People' })).toBeNull();
    expect(within(nav).queryByRole('link', { name: 'Account Manager' })).toBeNull();
    expect(r.api.unhandled).toEqual([]);
    expect(await axeViolations()).toEqual([]);
  });

  it('shows the problem code and request id when the session cannot load', async () => {
    renderApp('/', [on('GET', '/identity/me', problem(503, 'service_unavailable'))]);
    expect(await screen.findByRole('heading', { name: 'THYRON could not load' })).toBeTruthy();
    expect(screen.getByText(/req-test-1/)).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});

describe('joining with an invitation (POST /invitations/accept)', () => {
  it('a signed-in person who is not a member yet enters the code and the session loads', async () => {
    const user = userEvent.setup();
    let joined = false;
    const token = 'C'.repeat(43);
    const r = renderApp('/', [
      on('GET', '/identity/me', () => (joined ? undefined : problem(403, 'identity.not_provisioned'))),
      on('POST', '/invitations/accept', () => { joined = true; return { data: { id: 'm9', user_id: 'u9', workspace_id: W.WS_AGENCY, role_code: 'content_creator', status: 'active' } }; }),
      ...ownerWorld(),
    ]);
    expect(await screen.findByRole('heading', { level: 1, name: 'Join your organisation' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    await user.type(screen.getByLabelText(/^Invitation code/), 'short');
    await user.click(screen.getByRole('button', { name: 'Join' }));
    expect(await screen.findAllByText('This is not an invitation code: check that you copied all of it.')).not.toHaveLength(0);
    await user.clear(screen.getByLabelText(/^Invitation code/));
    await user.type(screen.getByLabelText(/^Invitation code/), token);
    await user.click(screen.getByRole('button', { name: 'Join' }));
    await ready();
    expect(r.api.calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([{ token }]);
  });
});

describe('people', () => {
  it('invites someone with a role the caller may grant, and shows the one-time token once', async () => {
    const user = userEvent.setup();
    const created = { ...W.invitations[0], id: 'i2', email: 'kofi@example.org', role_code: 'content_creator', token: 'one-time-token-0123456789abcdef' };
    const r = renderApp('/people', ownerWorld([on('POST', '/memberships', { status: 201, data: created })]));
    await screen.findByRole('table', { name: /Memberships in/ });
    await user.selectOptions(screen.getByLabelText('Show people for'), W.WS_AGENCY);
    await user.click(screen.getByRole('button', { name: 'Invite someone' }));
    const dialog = await screen.findByRole('dialog');
    const roles = within(dialog).getByLabelText(/^Role/) as HTMLSelectElement;
    const offered = [...roles.options].map((o) => o.value).filter(Boolean);
    expect(offered).toContain('content_creator');
    expect(offered).not.toContain('tenant_owner');
    // Validation before anything is sent.
    await user.click(within(dialog).getByRole('button', { name: 'Create invitation' }));
    expect((await within(dialog).findAllByText('Enter E-mail address')).length).toBeGreaterThan(0);
    expect(r.api.calls.some((c) => c.method === 'POST')).toBe(false);
    await user.type(within(dialog).getByLabelText(/^E-mail address/), 'kofi@example.org');
    await user.selectOptions(roles, 'content_creator');
    expect(await axeViolations()).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Create invitation' }));
    expect((await screen.findByTestId('invitation-token')).textContent).toBe(created.token);
    const post = r.api.calls.find((c) => c.method === 'POST' && c.path === '/memberships')!;
    expect(post.body).toEqual({ email: 'kofi@example.org', role_code: 'content_creator', workspace_id: W.WS_AGENCY });
    expect(post.workspace).toBe(W.WS_AGENCY);
  });

  it('explains a refusal from the API with its message and request id', async () => {
    const user = userEvent.setup();
    renderApp('/people', ownerWorld([on('POST', '/memberships', problem(403, 'identity.grant_not_permitted'))]));
    await user.click(await screen.findByRole('button', { name: 'Invite someone' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^E-mail address/), 'kofi@example.org');
    await user.selectOptions(within(dialog).getByLabelText(/^Role/), 'auditor');
    await user.click(within(dialog).getByRole('button', { name: 'Create invitation' }));
    expect(await within(dialog).findByText('Your roles do not allow granting this role here.')).toBeTruthy();
    expect(within(dialog).getByText(/req-test-1/)).toBeTruthy();
  });

  it('resends an invitation as a revocation and a new invitation, with a reason', async () => {
    const user = userEvent.setup();
    const created = { ...W.invitations[0], id: 'i3', token: 'second-token-0123456789abcdef' };
    const r = renderApp('/people', ownerWorld([
      on('POST', '/invitations/:id/revoke', { data: { ...W.invitations[0], status: 'revoked' } }),
      on('POST', '/memberships', { status: 201, data: created }),
    ]));
    const table = await screen.findByRole('table', { name: /invitations/i });
    await user.click(within(table).getByRole('button', { name: 'Resend' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByRole('textbox'), 'The first token was lost');
    await user.click(within(dialog).getByRole('button', { name: 'Resend' }));
    expect((await screen.findByTestId('invitation-token')).textContent).toBe(created.token);
    const posts = r.api.calls.filter((c) => c.method === 'POST').map((c) => c.path);
    expect(posts).toEqual([`/invitations/${W.invitations[0]!.id}/revoke`, '/memberships']);
  });
});

describe('the Account Manager', () => {
  it('registers an account in a workspace; a suspended platform is not offered', async () => {
    const user = userEvent.setup();
    const r = renderApp('/accounts', ownerWorld([on('POST', '/accounts', (c) => ({ status: 201, data: { ...W.accounts[1], id: 'new', ...(c.body as object) } }))]));
    await screen.findByRole('table', { name: '2 accounts' });
    await user.click(screen.getByRole('button', { name: 'Register account' }));
    const dialog = await screen.findByRole('dialog');
    const platform = dialog.querySelector('#acc-pf') as HTMLSelectElement;
    expect([...platform.options].map((o) => o.value)).toEqual(['', 'facebook']);
    await user.selectOptions(dialog.querySelector('#acc-ws')!, W.WS_CLIENT);
    await user.selectOptions(platform, 'facebook');
    await user.type(dialog.querySelector('#acc-name')!, 'Volta Health Alerts');
    await user.selectOptions(dialog.querySelector('#acc-type')!, 'official_page');
    await user.type(dialog.querySelector('#acc-identity')!, '@voltahealth');
    await user.click(within(dialog).getByRole('button', { name: 'Register' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const post = r.api.calls.find((c) => c.method === 'POST')!;
    expect(post).toMatchObject({ path: '/accounts', workspace: W.WS_CLIENT, body: { workspace_id: W.WS_CLIENT, platform: 'facebook', account_name: 'Volta Health Alerts', account_type: 'official_page', public_identity: '@voltahealth' } });
    expect(await screen.findByText('Volta Health Alerts was registered.')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('registers in bulk, all or none, and points at the lines the API refused', async () => {
    const user = userEvent.setup();
    const r = renderApp('/accounts', ownerWorld([on('POST', '/accounts/bulk', problem(422, 'validation_failed', { errors: [{ field: '/accounts/1/public_identity', message: 'already registered' }] }))]));
    await user.click(await screen.findByRole('button', { name: 'Register in bulk' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText(/^Workspace/), W.WS_AGENCY);
    const text = within(dialog).getByLabelText(/^Accounts, one per line/);
    await user.type(text, 'facebook, Harmattan Events, official_page, @events{enter}facebook, Harmattan Sport, official_page, @sport');
    expect(within(dialog).getByText('2 accounts read.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Register 2 accounts' }));
    expect(await within(dialog).findByText(/Line 2: refused by THYRON/)).toBeTruthy();
    const post = r.api.calls.find((c) => c.method === 'POST')!;
    expect((post.body as { accounts: unknown[] }).accounts).toHaveLength(2);
    expect(post.workspace).toBe(W.WS_AGENCY);
  });

  it('opens an account with its health and the platform rate limits', async () => {
    renderApp(`/accounts/${W.WS_AGENCY}/${W.ACC_OK}`, ownerWorld([
      on('GET', '/accounts/:id/health', { data: { account_id: W.ACC_OK, connection_status: 'connected', status: 'healthy', checked_at: '2026-03-09T08:00:00Z' } }),
    ]));
    expect(await screen.findByRole('heading', { level: 1, name: 'Harmattan News' })).toBeTruthy();
    expect(await screen.findByText(/25 per 3,600 s/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Revoke' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});

describe('the Campaign Calendar', () => {
  it('lays a month out as a table of weeks in the session time zone, with each job linking to its detail', async () => {
    renderApp('/calendar', ownerWorld());
    const grid = await screen.findByRole('table', { name: /Publications, March 2026/ });
    const headers = within(grid).getAllByRole('columnheader');
    expect(headers).toHaveLength(7);
    for (const h of headers) expect(h.getAttribute('scope')).toBe('col');
    const link = within(grid).getByRole('link', { name: /Harmattan News/ });
    expect(link.textContent).toContain('10:00');
    expect(link.getAttribute('href')).toBe(`/calendar/jobs/${W.WS_AGENCY}/${W.JOB}`);
    const cell = link.closest('td')!;
    expect(within(cell).getByText(/12 March 2026|March 12, 2026/)).toBeTruthy();
    expect(screen.getByText('1 publication in this period.')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('shows the job on the day of the session time zone, not the device', async () => {
    renderApp('/calendar?view=day&date=2026-03-12', ownerWorld(), { timeZone: 'Pacific/Kiritimati' });
    // 10:00 UTC is 00:00 the next day at UTC+14.
    expect(await screen.findByText('Nothing on this day.')).toBeTruthy();
  });

  it('is usable by keyboard: views are toggle buttons and moving announces the new range', async () => {
    const user = userEvent.setup();
    renderApp('/calendar', ownerWorld());
    await screen.findByRole('table', { name: /March 2026/ });
    const week = screen.getByRole('button', { name: 'Week' });
    expect(week.getAttribute('aria-pressed')).toBe('false');
    week.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-pressed')).toBe('true');
    expect(window.location.search).toContain('view=week');
    const next = screen.getByRole('button', { name: 'Next week' });
    next.focus();
    await user.keyboard('{Enter}');
    expect(window.location.search).toContain('date=2026-03-17');
    const label = document.querySelector('[aria-live] , h2[aria-live]');
    expect(label?.getAttribute('aria-live')).toBe('polite');
    await user.click(screen.getByRole('button', { name: 'Today' }));
    const link = await screen.findByRole('link', { name: /Harmattan News/ });
    link.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Publishing detail' })).toBeTruthy();
    // Focus moves to the new page's heading after an in-app navigation.
    await waitFor(() => expect(document.activeElement?.tagName).toBe('H1'));
  });

  it('filters by workspace, account and status', async () => {
    const user = userEvent.setup();
    renderApp('/calendar', ownerWorld());
    await screen.findByRole('link', { name: /Harmattan News/ });
    await user.selectOptions(screen.getByLabelText('Status'), 'failed');
    expect(screen.queryByRole('link', { name: /Harmattan News/ })).toBeNull();
    expect(screen.getByText('No publications in this period.')).toBeTruthy();
  });
});

describe('languages and direction', () => {
  it('switches to Arabic, right to left, with no serious accessibility problem', async () => {
    const user = userEvent.setup();
    renderApp('/', ownerWorld());
    await ready();
    // The language choice is in the user menu of the top bar (M20 shell).
    await user.click(screen.getByRole('button', { name: /Account menu/ }));
    await user.selectOptions(screen.getByLabelText('Language'), 'ar');
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('rtl'));
    expect(document.documentElement.getAttribute('lang')).toBe('ar');
    expect(await screen.findByRole('heading', { level: 1, name: 'لوحة المعلومات' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('takes French from the browser when the platform offers it', async () => {
    renderApp('/', ownerWorld(), { browserLanguages: ['fr-GH', 'en'] });
    expect(await screen.findByRole('heading', { level: 1, name: 'Tableau de bord' })).toBeTruthy();
    expect(document.documentElement.getAttribute('lang')).toMatch(/^fr/);
  });

  it('offers only the languages the platform publishes packs for', async () => {
    renderApp('/', ownerWorld([on('GET', '/global/language-packs', { data: [W.packs[0], W.packs[2]] })]));
    await ready();
    await userEvent.click(screen.getByRole('button', { name: /Account menu/ }));
    const options = [...(screen.getByLabelText('Language') as HTMLSelectElement).options].map((o) => o.value);
    expect(options.sort()).toEqual(['ar', 'en']);
  });
});

describe('organisation structure', () => {
  it('shows an organisation hierarchy and creates a workspace in it', async () => {
    const user = userEvent.setup();
    const hierarchy = { organisation_id: W.ORG_AGENCY, levels: [{ id: 'l1', organisation_id: W.ORG_AGENCY, level_order: 1, name: 'Region' }],
      units: [{ id: 'n1', organisation_id: W.ORG_AGENCY, level_id: 'l1', parent_unit_id: null, name: 'Greater Accra', status: 'active' }] };
    const r = renderApp('/structure', ownerWorld([
      on('GET', '/organisations/:id/hierarchy', { data: hierarchy }),
      on('POST', '/workspaces', (c) => ({ status: 201, data: { ...W.workspaces[0], id: 'new-ws', ...(c.body as object) } })),
    ]));
    const orgs = await screen.findByRole('table', { name: 'Organisations in your tenant' });
    await user.click(within(orgs).getByRole('button', { name: 'Show Harmattan Communications Ltd' }));
    expect(await screen.findByText('Greater Accra')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Create workspace' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Workspace name/), 'Tamale Desk');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(r.api.calls.some((c) => c.method === 'POST' && c.path === '/workspaces')).toBe(true));
    expect(r.api.calls.find((c) => c.path === '/workspaces' && c.method === 'POST')!.body).toMatchObject({ organisation_id: W.ORG_AGENCY, name: 'Tamale Desk' });
  });

  it('is not offered to a role that cannot read it', async () => {
    renderApp('/structure', creatorWorld());
    expect(await screen.findByText('Your roles do not include the organisation structure.')).toBeTruthy();
  });
});

describe('sign-in strength and modules', () => {
  it('asks for a second factor when the API requires one', async () => {
    renderApp('/', [on('GET', '/identity/me', { status: 401, body: { type: 'about:blank', title: 'MFA required', status: 401, code: 'auth.mfa_required', request_id: 'req-test-1' } })]);
    expect(await screen.findByRole('heading', { name: 'Confirm with your second factor' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /second factor|sign in/i })).toBeTruthy();
  });

  it('offers analytics only where the module and a role allow it', async () => {
    const analyst = [
      on('GET', '/identity/me', { data: W.me(['analyst'], W.WS_AGENCY) }),
      on('GET', '/workspaces', { data: [W.workspaces[0]] }),
      on('GET', '/global/language-packs', { data: W.packs }),
      on('GET', '/accounts', { data: [W.accounts[0]] }),
      on('GET', '/publishing/jobs', { data: W.jobs }),
      on('GET', '/analytics/overview', { data: { workspace_id: W.WS_AGENCY, period: 'last_30_days', publications: 12, accounts_connected: 1, pending_approvals: 2, failed_jobs: 0, impressions: 34000, engagements: 1200, last_updated: '2026-03-10T08:00:00Z' } }),
    ];
    renderApp('/analytics', analyst);
    expect(await screen.findByRole('heading', { level: 1, name: 'Analytics' })).toBeTruthy();
    expect(await screen.findByText('34,000')).toBeTruthy();
    expect(within(screen.getByRole('navigation')).getByRole('link', { name: 'Analytics' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});

describe('licence and usage (M18)', () => {
  const CAPACITY = {
    licences: [{ id: 'a0000000-0000-4000-8000-000000000001', licence_model: 'subscription', edition: 'Agency', licensed_entity: 'Example Agency', term_start: '2026-01-01',
      term_end: '2027-01-01', status: 'active', standing: 'in_term', terms: { users: 20 } }],
    modules: [{ module_code: 'comms_ops', name: 'Communications operations', enabled: true, licence_id: 'a0000000-0000-4000-8000-000000000001' }],
    usage: [{ metric: 'connected_accounts', period: 'instant', contracted_limit: 10, alert_threshold_pct: 80, hard_limit: true, used: 9, limit_reached: false, alert: true }],
    api_rate: { requests_per_minute: 1200, source: 'licence' },
  };

  it('the owner sees the licence, the limits with use and the API rate, and no price', async () => {
    const r = renderApp('/licence', ownerWorld([on('GET', '/commercial/capacity', { data: CAPACITY }, null)]));
    expect(await screen.findByRole('heading', { level: 1, name: 'Licence and usage' })).toBeTruthy();
    const table = await screen.findByRole('table', { name: 'Limits with current use' });
    expect(within(table).getByText('Connected accounts')).toBeTruthy();
    expect(table.querySelector('[data-usage-state="nearing"]')).not.toBeNull();
    expect(screen.getByText(/API requests allowed per minute/)).toBeTruthy();
    expect(within(screen.getByRole('navigation')).getByRole('link', { name: 'Licence and usage' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/_minor|price_|amount/i);
    expect(r.api.unhandled).toEqual([]);
    expect(await axeViolations()).toEqual([]);
  });

  it('a content creator is not offered it and the API is not asked', async () => {
    const r = renderApp('/licence', creatorWorld());
    expect(await screen.findByText(/Licence and usage are shown to the organisation’s owner/)).toBeTruthy();
    expect(within(screen.getByRole('navigation')).queryByRole('link', { name: 'Licence and usage' })).toBeNull();
    expect(r.api.calls.some((c) => c.path === '/commercial/capacity')).toBe(false);
  });
});

describe('notifications (M18)', () => {
  it('the shell shows unread notices for the workspace; a failed job leads to the job', async () => {
    const user = userEvent.setup();
    const n = { id: 'n1', kind: 'publishing.failed', severity: 'warning', subject_type: 'publishing_job', subject_id: W.JOB, workspace_id: W.WS_AGENCY,
      params: { error_code: 'platform.rejected' }, created_at: W.NOW, read_at: null };
    const r = renderApp('/', ownerWorld([
      on('GET', '/notifications/summary', { data: { unread: 1, unread_critical: 0 } }),
      on('GET', '/notifications', { data: [n] }),
      on('POST', '/notifications/:id/read', { data: { ...n, read_at: W.NOW } }),
    ]));
    await ready();
    await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    await user.click(await screen.findByRole('link', { name: 'A post failed and will not be retried' }));
    await waitFor(() => expect(window.location.pathname).toBe(`/calendar/jobs/${W.WS_AGENCY}/${W.JOB}`));
    expect(r.api.calls.some((c) => c.method === 'POST' && c.path === '/notifications/n1/read')).toBe(true);
  });

  it('notification choices: a mandatory kind stays on', async () => {
    renderApp('/notifications', ownerWorld([
      on('GET', '/notifications/preferences', { data: [
        { kind: 'publishing.suspended', severity: 'critical', mandatory: true, email_default: true, in_app: true, email: true },
        { kind: 'publishing.failed', severity: 'warning', mandatory: false, email_default: false, in_app: true, email: false },
      ] }),
    ]));
    expect(await screen.findByRole('heading', { level: 1, name: 'Notification choices' })).toBeTruthy();
    const box = await screen.findByRole('checkbox', { name: 'Publishing was suspended for the whole organisation: in the application' });
    expect((box as HTMLInputElement).disabled).toBe(true);
    expect(await axeViolations()).toEqual([]);
  });
});
