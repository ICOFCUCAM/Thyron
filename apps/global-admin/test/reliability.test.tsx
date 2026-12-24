import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { navigationFor } from '../src/app/Shell.js';
import { renderApp, roleRoutes } from './support/fake.js';
import { GH_TENANT } from './support/fixtures.js';

// M22 workstream D: reliability, support tickets and the status page in the staff console.
async function serious() {
  const r = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

const CHECK = { kind: 'restore_test', check_name: 'scheduled_restore', environment: 'staging', last_result: 'passed', last_finished_at: '2026-12-24T03:40:00Z',
  last_success_at: '2026-12-24T03:40:00Z', last_measurements: { duration_seconds: 140 }, runs_30d: 30, passed_30d: 29 };
const RUN = { id: 'r1000000-0000-4000-8000-000000000001', kind: 'restore_test', check_name: 'scheduled_restore', environment: 'staging', deployment_code: null, result: 'failed',
  started_at: '2026-12-23T03:17:00Z', finished_at: '2026-12-23T03:19:20Z', duration_ms: 140000, measurements: { backup_age_seconds: 3600 }, detail: 'row hashes differ', source: 'restore-test.sh',
  release: null, recorded_at: '2026-12-23T03:19:21Z' };
const LEVEL = (over: Record<string, unknown> = {}) => ({ id: 'l1000000-0000-4000-8000-000000000001', edition: 'enterprise', version: 1, availability_objective: 0.999,
  response_minutes: { sev1: 30, sev2: 120, sev3: 480, sev4: 1440 }, update_minutes: {}, support_coverage: '24x7', status: 'placeholder', note: null, proposed_by: null,
  proposed_at: '2026-12-01T00:00:00Z', reason: null, approved_by: null, approved_at: null, ...over });
const TICKET = { id: 't1000000-0000-4000-8000-000000000001', number: 42, reference: 'TKT-000042', workspace_id: null, subject: 'Alerts not arriving', description: 'Since this morning no alert e-mails.',
  priority: 'sev2', status: 'open', category: 'outage', channel: 'portal', opened_by_user: 'u1', contains_personal_data: false, edition: 'enterprise', service_level_status: 'placeholder',
  first_response_at: null, escalation_level: 0, status_incident_id: null, created_at: '2026-12-24T08:00:00Z', updated_at: '2026-12-24T08:00:00Z', resolved_at: null, closed_at: null,
  tenant_id: GH_TENANT.id, tenant_name: GH_TENANT.legal_name, opened_by_operator: null, service_level_id: null, response_due_at: '2026-12-24T10:00:00Z', next_update_due_at: null,
  response_breached_at: null, update_breached_at: null, assigned_to: null, sla_state: 'response_running',
  events: [{ id: 'e1', kind: 'opened', body: null, from_value: null, to_value: 'open', actor_type: 'user', actor_id: 'u1', created_at: '2026-12-24T08:00:00Z' }], notes: [] };
const ASSIGNEE = { operator_id: 'o1000000-0000-4000-8000-000000000001', display_name: 'Kofi Boateng', role_code: 'platform_operator' };
const COMPONENT = { code: 'alerts', display_order: 3, journeys: ['alert'], automated_status: 'degraded', automated_at: '2026-12-24T08:59:00Z', override_status: null, override_reason: null, override_at: null };
const INCIDENT = { id: 'i1000000-0000-4000-8000-000000000001', reference: 'THY-00012', impact: 'minor', status: 'investigating', components: ['alerts'],
  title: { en: 'Alert e-mails delayed', fr: 'E-mails d\'alerte retardés' }, started_at: '2026-12-24T08:30:00Z', resolved_at: null, published_at: null, created_by: 'o1',
  created_at: '2026-12-24T08:30:00Z', updated_at: '2026-12-24T08:30:00Z', updates: [{ id: 'u1', status: 'investigating', message: { en: 'We are looking into it.' }, created_by: 'o1', created_at: '2026-12-24T08:30:00Z' }],
  tickets: [{ id: TICKET.id, reference: TICKET.reference, tenant_id: GH_TENANT.id, priority: 'sev2', status: 'open' }] };

describe('navigation', () => {
  it('platform staff see reliability, support and the status page; national and commercial administrators do not', () => {
    for (const role of ['platform_super_admin', 'platform_operator'] as const) {
      expect(navigationFor(role).map((n) => n.href)).toEqual(expect.arrayContaining(['/reliability', '/support', '/status-page']));
    }
    for (const role of ['national_admin', 'commercial_admin'] as const) expect(navigationFor(role).map((n) => n.href)).not.toContain('/support');
    for (const role of ['platform_super_admin', 'platform_operator'] as const) {
      const keys = navigationFor(role).map((n) => n.shortcut);
      expect(new Set(keys.filter((k) => ['j', 'u', 'b'].includes(k))).size).toBe(3);
    }
  });
});

describe('reliability', () => {
  it('shows the latest results, the restore history and the placeholder service levels; another super administrator decides a proposal', async () => {
    const user = userEvent.setup();
    const r = renderApp({ path: '/reliability', routes: {
      ...roleRoutes('platform_super_admin'),
      'GET /global/reliability/summary': [CHECK], 'GET /global/reliability/runs': [RUN],
      'GET /global/service-levels': [LEVEL(), LEVEL({ id: 'l2', edition: 'agency', status: 'proposed', availability_objective: 0.995, version: 2 })],
      'GET /global/service-level-reports': [], 'POST /global/service-levels/:id/decision': LEVEL({ id: 'l2', status: 'approved' }),
    } });
    const checks = await screen.findByRole('table', { name: 'Latest results' });
    expect(await within(checks).findByText('scheduled_restore')).toBeTruthy();
    expect(within(checks).getByText(/of 30 runs/)).toBeTruthy();
    const runs = await screen.findByRole('table', { name: 'History' });
    expect(await within(runs).findByText('row hashes differ')).toBeTruthy();
    expect(within(runs).getByText(/backup_age_seconds 3,600/)).toBeTruthy();
    const levels = await screen.findByRole('table', { name: 'Service levels per edition' });
    expect(await within(levels).findByText('Not shown to customers')).toBeTruthy();
    await user.click(within(levels).getByRole('button', { name: 'Decide' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Matches the signed contract terms');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(r.calls.find((c) => c.path.endsWith('/decision'))?.body).toEqual({ approve: true, reason: 'Matches the signed contract terms' }));
    expect(await serious()).toEqual([]);
  });

  it('a super administrator proposes a level with the keyboard; an operator cannot propose', async () => {
    const user = userEvent.setup();
    const routes = { 'GET /global/reliability/summary': [], 'GET /global/reliability/runs': [], 'GET /global/service-levels': [LEVEL()], 'GET /global/service-level-reports': [],
      'POST /global/service-levels': { status: 201, body: LEVEL({ status: 'proposed' }) } };
    const r = renderApp({ path: '/reliability', routes: { ...roleRoutes('platform_super_admin'), ...routes } });
    await user.click(await screen.findByRole('button', { name: 'Propose a level' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: /Edition/ }), 'enterprise');
    await user.type(within(dialog).getByRole('textbox', { name: /Availability objective/ }), '99.95');
    for (const [p, v] of [['P1', '15'], ['P2', '60'], ['P3', '240'], ['P4', '1440']] as const) await user.type(within(dialog).getByRole('textbox', { name: new RegExp(`${p} \\(minutes\\)`) }), v);
    await user.selectOptions(within(dialog).getByRole('combobox', { name: /Support hours/ }), '24x7');
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Enterprise contracts from 2027');
    await user.keyboard('{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Propose a level' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST' && c.path === '/global/service-levels')?.body).toEqual({
      edition: 'enterprise', availability_objective: 0.9995, support_coverage: '24x7', reason: 'Enterprise contracts from 2027', response_minutes: { sev1: 15, sev2: 60, sev3: 240, sev4: 1440 } }));
    r.unmount();
    renderApp({ path: '/reliability', routes: { ...roleRoutes('platform_operator'), ...routes } });
    await screen.findByRole('table', { name: 'Service levels per edition' });
    expect(screen.queryByRole('button', { name: 'Propose a level' })).toBeNull();
  });
});

describe('support tickets', () => {
  it('lists tickets with their SLA timer, and on a ticket answers, assigns and escalates', async () => {
    const user = userEvent.setup();
    const r = renderApp({ path: '/support', routes: {
      ...roleRoutes('platform_operator'),
      'GET /global/support/tickets': [TICKET], 'GET /global/tenants': [GH_TENANT], 'GET /global/support/assignees': [ASSIGNEE],
      'GET /global/support/tickets/:id': TICKET, 'GET /global/status/incidents': [INCIDENT],
      'POST /global/support/tickets/:id/messages': { status: 201, body: TICKET }, 'POST /global/support/tickets/:id/changes': TICKET,
      'POST /global/support/tickets/:id/escalation': TICKET, 'PUT /global/support/tickets/:id/status-incident': TICKET,
    } });
    const table = await screen.findByRole('table', { name: 'Tickets' });
    expect(await within(table).findByText('Awaiting first response')).toBeTruthy();
    expect(within(table).getByText(/placeholder level/)).toBeTruthy();
    await user.click(within(table).getByRole('link', { name: 'TKT-000042' }));
    await screen.findByRole('heading', { level: 1, name: /TKT-000042/ });
    await user.click(screen.getByRole('button', { name: 'Answer' }));
    let dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Message/ }), 'Checked the queue; customer not affected by others.');
    await user.click(within(dialog).getByRole('checkbox', { name: /Internal note/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(r.calls.find((c) => c.path.endsWith('/messages'))?.body).toEqual({ body: 'Checked the queue; customer not affected by others.', internal: true }));
    await user.click(screen.getByRole('button', { name: 'Change' }));
    dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Assigned to' }), ASSIGNEE.operator_id);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(r.calls.find((c) => c.path.endsWith('/changes'))?.body).toEqual({ assigned_to: ASSIGNEE.operator_id }));
    await user.click(screen.getByRole('button', { name: 'Escalate' }));
    dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Several customers report it');
    await user.click(within(dialog).getByRole('button', { name: 'Escalate' }));
    await waitFor(() => expect(r.calls.find((c) => c.path.endsWith('/escalation'))?.body).toEqual({ reason: 'Several customers report it' }));
    await user.click(screen.getByRole('button', { name: 'Link to incident' }));
    dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: /Status-page incident/ }), INCIDENT.id);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'PUT')?.body).toEqual({ status_incident_id: INCIDENT.id }));
    expect(await serious()).toEqual([]);
  });
});

describe('status page', () => {
  it('overrides a component, opens a draft incident in two languages, then publishes it', async () => {
    const user = userEvent.setup();
    const r = renderApp({ path: '/status-page', routes: {
      ...roleRoutes('platform_operator'),
      'GET /global/status/components': [COMPONENT], 'GET /global/status/incidents': [INCIDENT], 'GET /global/status/subscribers': { confirmed: 12, pending: 1, emails_pending: 0, emails_failed_24h: 0 },
      'PUT /global/status/components/:code/override': { ...COMPONENT, override_status: 'outage' }, 'POST /global/status/incidents': { status: 201, body: INCIDENT },
      'GET /global/status/incidents/:id': INCIDENT, 'POST /global/status/incidents/:id/publication': { ...INCIDENT, published_at: '2026-12-24T09:00:00Z' },
    } });
    const comps = await screen.findByRole('table', { name: 'Components' });
    expect(await within(comps).findByText('Degraded')).toBeTruthy();
    await user.click(within(comps).getByRole('button', { name: 'Set status' }));
    let dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Set by staff' }), 'outage');
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Mail relay down, confirmed');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'PUT')?.body).toEqual({ status: 'outage', reason: 'Mail relay down, confirmed' }));
    expect(screen.getByText('12')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Open an incident' }));
    dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Alerts' }));
    const titles = within(dialog).getByRole('group', { name: 'Title' });
    await user.type(within(titles).getByRole('textbox', { name: 'English' }), 'Alert e-mails delayed');
    await user.type(within(titles).getByRole('textbox', { name: 'Arabic' }), 'تأخر رسائل التنبيه');
    expect(within(titles).getByRole('textbox', { name: 'Arabic' }).getAttribute('dir')).toBe('rtl');
    await user.type(within(within(dialog).getByRole('group', { name: 'First update' })).getByRole('textbox', { name: 'English' }), 'We are looking into it.');
    await user.click(within(dialog).getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST' && c.path === '/global/status/incidents')?.body).toEqual({
      impact: 'minor', status: 'investigating', components: ['alerts'], title: { en: 'Alert e-mails delayed', ar: 'تأخر رسائل التنبيه' }, message: { en: 'We are looking into it.' }, publish: false }));
    await user.click(within(await screen.findByRole('table', { name: 'Incidents and maintenance' })).getByRole('link', { name: 'THY-00012' }));
    await screen.findByRole('heading', { level: 1, name: /THY-00012/ });
    expect(screen.getByRole('table', { name: 'Linked support tickets' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(r.calls.some((c) => c.path.endsWith('/publication'))).toBe(true));
    expect(await serious()).toEqual([]);
  });

  it('works in Arabic, right to left', async () => {
    const user = userEvent.setup();
    renderApp({ path: '/status-page', routes: { ...roleRoutes('platform_operator'), 'GET /global/status/components': [COMPONENT], 'GET /global/status/incidents': [INCIDENT],
      'GET /global/status/subscribers': { confirmed: 0, pending: 0, emails_pending: 0, emails_failed_24h: 0 }, 'GET /global/language-packs': [] } });
    await screen.findByRole('heading', { level: 1, name: 'Status page' });
    await user.click(screen.getByRole('button', { name: /Account menu/ }));
    await user.selectOptions(screen.getByLabelText('Language'), 'ar');
    await screen.findByRole('heading', { level: 1, name: 'صفحة الحالة' });
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');
    expect((await screen.findAllByText('التنبيهات')).length).toBeGreaterThan(0);
    expect(await serious()).toEqual([]);
  });
});
