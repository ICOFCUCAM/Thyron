import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import axe from 'axe-core';
import { renderApp, roleRoutes } from './support/fake.js';
import { GH_TENANT } from './support/fixtures.js';

/** Serious and critical axe findings, as the console's accessibility test counts them (jsdom has no layout: contrast is checked in the browser). */
async function axeViolations() {
  const r = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id);
}

// Milestone M18, workstream G: just-in-time access, dead letters, platform controls, customer operations, staff notices.
const GRANT = {
  id: 'g1000000-0000-4000-8000-000000000001', tenant_id: GH_TENANT.id, tenant_name: GH_TENANT.legal_name, requested_by: 'op-1', scopes: ['support_read'],
  reason: 'Support ticket 4711 about failed posts', duration_minutes: 30, requested_at: '2026-12-22T09:00:00Z', status: 'requested',
};
const DEAD = {
  id: 'd1000000-0000-4000-8000-000000000001', event_id: 'e1', tenant_id: null, event_type: 'global.version.released', aggregate_type: 'product_version',
  aggregate_id: 'v1', attempts: 5, last_error: 'consumer: timeout', dead_at: '2026-12-22T08:00:00Z', status: 'open',
};

describe('operations', () => {
  it('a super administrator approves another person\'s access request with a reason', async () => {
    const user = userEvent.setup();
    const r = renderApp({ path: '/operations', routes: {
      ...roleRoutes('platform_super_admin'),
      'GET /global/access-grants': [GRANT], 'GET /global/tenants': [GH_TENANT], 'GET /global/dead-letters': [],
      'POST /global/access-grants/:id/decision': { ...GRANT, status: 'approved' },
    } });
    const table = await screen.findByRole('table', { name: 'Access to customers' });
    expect(await within(table).findByText('Support ticket 4711 about failed posts')).toBeTruthy();
    await user.click(within(table).getByRole('button', { name: 'Decide' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Ticket confirmed with the customer');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST' && c.path.endsWith('/decision'))?.body).toEqual({ approve: true, reason: 'Ticket confirmed with the customer' }));
    expect(await axeViolations()).toEqual([]);
  });

  it('an operator asks for time-limited access and replays an undelivered platform event', async () => {
    const user = userEvent.setup();
    const r = renderApp({ path: '/operations', routes: {
      ...roleRoutes('platform_operator'),
      'GET /global/access-grants': [], 'GET /global/tenants': [GH_TENANT], 'GET /global/dead-letters': [DEAD],
      'POST /global/access-grants': { status: 201, body: GRANT },
      'GET /global/dead-letters/:id/payload': { id: DEAD.id, payload: { version: '2.3.0' } },
      'POST /global/dead-letters/:id/replay': { ...DEAD, status: 'replayed' },
    } });
    await user.click(await screen.findByRole('button', { name: 'Ask for access' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: /Customer/ }), GH_TENANT.id);
    await user.click(within(dialog).getByRole('checkbox', { name: /Replaying its events/ }));
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Duration' }), '60');
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Support ticket 4711 about failed posts');
    await user.click(within(dialog).getByRole('button', { name: 'Ask for access' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST' && c.path === '/global/access-grants')?.body).toEqual({
      tenant_id: GH_TENANT.id, scopes: ['support_read', 'event_replay'], reason: 'Support ticket 4711 about failed posts', duration_minutes: 60 }));
    const dead = await screen.findByRole('table', { name: 'Undelivered events' });
    expect(within(dead).getByText('Platform')).toBeTruthy();
    await user.click(within(dead).getByRole('button', { name: 'Payload' }));
    expect(await screen.findByText(/"version": "2.3.0"/)).toBeTruthy();
    await user.click(within(dead).getByRole('button', { name: 'Replay' }));
    const replay = await screen.findByRole('dialog');
    await user.type(within(replay).getByRole('textbox', { name: /Reason/ }), 'Consumer fixed in release 2.3.1');
    await user.click(within(replay).getByRole('button', { name: 'Replay' }));
    await waitFor(() => expect(r.calls.some((c) => c.method === 'POST' && c.path.endsWith('/replay'))).toBe(true));
    // Only super administrators decide.
    expect(screen.queryByRole('button', { name: 'Decide' })).toBeNull();
  });
});

describe('platform controls', () => {
  it('a super administrator switches an AI task type off and edits a rate limit; each with a reason', async () => {
    const user = userEvent.setup();
    const r = renderApp({ path: '/controls', routes: {
      ...roleRoutes('platform_super_admin'),
      'GET /global/agents': [{ code: 'drafting', name: 'Drafting agent', responsibility: 'Drafts', allowed_tools: ['draft'], may_publish: false, status: 'active' }],
      'GET /global/ai-task-types': [{ code: 'draft_post', name: 'Draft a post', agent_code: 'drafting', module_code: null, output_kind: 'draft', requester_roles: [], requires_asset: true, requires_review: true, max_tokens: 2000, status: 'active' }],
      'PATCH /global/ai-task-types/:code': { status: 'disabled' },
      'GET /global/rate-limits': [{ id: 'rl1', platform_id: 'p1', platform_code: 'example_social', scope: 'account', operation: 'publish', window_seconds: 3600, max_requests: 25, source: 'Platform developer documentation' }],
      'PATCH /global/rate-limits/:id': {},
    } });
    const types = await screen.findByRole('table', { name: 'AI task types' });
    await user.click(await within(types).findByRole('button', { name: 'Switch off' }));
    let dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Model output under review');
    await user.click(within(dialog).getByRole('button', { name: 'Switch off' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'PATCH' && c.path === '/global/ai-task-types/draft_post')?.body).toEqual({ status: 'disabled', reason: 'Model output under review' }));
    const limits = screen.getByRole('table', { name: 'Platform rate limits' });
    await user.click(within(limits).getByRole('button', { name: 'Edit' }));
    dialog = await screen.findByRole('dialog');
    const max = within(dialog).getByRole('spinbutton', { name: /Requests allowed/ });
    await user.clear(max); await user.type(max, '20');
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Platform lowered its limit');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'PATCH' && c.path === '/global/rate-limits/rl1')?.body)
      .toEqual({ window_seconds: 3600, max_requests: 20, source: 'Platform developer documentation', reason: 'Platform lowered its limit' }));
  });

  it('an operator reads the controls without switches', async () => {
    renderApp({ path: '/controls', routes: { ...roleRoutes('platform_operator'), 'GET /global/agents': [], 'GET /global/ai-task-types': [], 'GET /global/rate-limits': [] } });
    expect(await screen.findByRole('heading', { level: 1, name: 'Platform controls' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });
});

describe('a customer\'s operations', () => {
  it('the support summary needs a grant; publishing is suspended for containment without one', async () => {
    const user = userEvent.setup();
    const r = renderApp({ path: `/tenants/${GH_TENANT.id}`, routes: {
      ...roleRoutes('platform_operator'), 'GET /global/tenants': [GH_TENANT],
      'GET /global/tenants/:id/support': { status: 403, problem: { code: 'global.access_grant_required' } },
      'PUT /global/tenants/:id/publishing-suspension': { tenant_id: GH_TENANT.id, suspended: true, reason: 'x', by_staff: true },
    } });
    await user.click(await screen.findByRole('button', { name: 'Show the summary' }));
    expect(await screen.findByText(/You have no live access to this customer/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ask for access' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Suspend publishing' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Abuse report under review');
    await user.click(within(dialog).getByRole('button', { name: 'Suspend publishing' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'PUT')?.body).toEqual({ suspended: true, reason: 'Abuse report under review' }));
    // Add-on and deletion are for super administrators.
    expect(screen.queryByRole('heading', { name: 'Verified deletion' })).toBeNull();
  });

  it('a super administrator schedules a deletion; refused without a deletion grant, it offers to ask for one', async () => {
    const user = userEvent.setup();
    renderApp({ path: `/tenants/${GH_TENANT.id}`, routes: {
      ...roleRoutes('platform_super_admin'), 'GET /global/tenants': [GH_TENANT], 'GET /global/tenants/:id/addons': [], 'GET /global/tenant-deletions': [],
      'POST /global/tenants/:id/deletion': { status: 403, problem: { code: 'global.access_grant_required' } },
    } });
    await user.click(await screen.findByRole('button', { name: 'Schedule deletion' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Exit export/ }), 'e1000000-0000-4000-8000-000000000001');
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Contract terminated, exit confirmed');
    await user.click(within(dialog).getByRole('button', { name: 'Schedule deletion' }));
    expect(await screen.findByText('global.access_grant_required')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText(/Deletion needs an approved access grant/)).toBeTruthy();
    expect(screen.getByText('Off.')).toBeTruthy();
  });
});

describe('staff notices', () => {
  it('the console shows unread staff notices and leads to operations', async () => {
    const user = userEvent.setup();
    renderApp({ routes: {
      ...roleRoutes('platform_operator'),
      'GET /global/notifications/summary': { unread: 1, unread_critical: 0 },
      'GET /global/notifications': [{ id: 'n1', operator_id: 'op-1', kind: 'events.dead_lettered', severity: 'warning', subject_type: 'dead_letter', subject_id: DEAD.id, params: { attempts: 5 }, created_at: '2026-12-22T08:00:00Z', read_at: null }],
      'POST /global/notifications/:id/read': {},
      'GET /global/access-grants': [], 'GET /global/tenants': [], 'GET /global/dead-letters': [],
    } });
    await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    await user.click(await screen.findByRole('link', { name: 'An event could not be delivered and was set aside' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Operations' })).toBeTruthy();
  });
});
