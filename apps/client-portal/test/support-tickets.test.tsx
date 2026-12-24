import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { savePreferences } from '../src/lib/preferences.js';
import { axeViolations, baseRoutes, list, one, renderApp } from './support/harness.js';

// M22 workstream D: support tickets and monthly service-level reports in the client portal.
const TICKET = (over: Record<string, unknown> = {}) => ({
  id: '00000000-0000-4000-8000-000000002201', number: 42, reference: 'TKT-000042', workspace_id: null, subject: 'Alerts not arriving',
  description: 'Since this morning no alert e-mails.', priority: 'sev2', status: 'open', category: 'outage', channel: 'portal', opened_by_user: 'u1',
  contains_personal_data: false, edition: 'enterprise', service_level_status: 'placeholder', first_response_at: null, escalation_level: 0, status_incident_id: null,
  created_at: '2026-12-24T08:00:00Z', updated_at: '2026-12-24T08:00:00Z', resolved_at: null, closed_at: null, response_due_at: null, next_update_due_at: null, response_breached: null,
  events: [
    { id: 'e1', kind: 'opened', body: null, from_value: null, to_value: 'new', actor_type: 'user', created_at: '2026-12-24T08:00:00Z' },
    { id: 'e2', kind: 'message', body: 'We are looking at it now.', from_value: null, to_value: null, actor_type: 'operator', created_at: '2026-12-24T08:20:00Z' },
  ], ...over });
const REPORT = { id: 'r1', period_start: '2026-11-01', edition: 'enterprise', objective_status: 'placeholder', published_objective: null, measured_availability: 0.9993,
  measurement_basis: 'synthetic_journeys', synthetic_runs: 2880, api_availability: null, tickets_opened: 3, tickets_responded: 3, tickets_response_met: 2, status_incidents: 1,
  generated_at: '2026-12-01T00:10:00Z' };

describe('support tickets', () => {
  it('a member opens a ticket from the keyboard; no due time is shown while the edition\'s level is a placeholder', async () => {
    const user = userEvent.setup();
    const r = renderApp('/support', {
      ...baseRoutes(['content_creator']),
      'GET /support/tickets': () => list([]),
      'POST /support/tickets': () => ({ status: 201, ...one(TICKET()) }),
      'GET /support/tickets/{id}': () => one(TICKET()),
    });
    await screen.findByRole('heading', { level: 1, name: 'Support' });
    // Not an owner or administrator: no service-level reports.
    expect(screen.queryByRole('heading', { name: 'Monthly service-level reports' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open a ticket' }));
    await user.type(screen.getByRole('textbox', { name: /Subject/ }), 'Alerts not arriving');
    await user.type(screen.getByRole('textbox', { name: /Description/ }), 'Since this morning no alert e-mails.');
    await user.selectOptions(screen.getByRole('combobox', { name: /Priority/ }), 'sev2');
    await user.selectOptions(screen.getByRole('combobox', { name: /Category/ }), 'outage');
    await user.keyboard('{Enter}');
    await user.click(screen.getAllByRole('button', { name: 'Open a ticket' }).at(-1)!);
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST')?.body).toEqual({
      subject: 'Alerts not arriving', description: 'Since this morning no alert e-mails.', priority: 'sev2', category: 'outage', contains_personal_data: false }));
    await screen.findByRole('heading', { level: 1, name: /TKT-000042/ });
    expect(screen.getAllByText('Support will answer soon').length).toBeGreaterThan(0);
    expect(screen.getByText('We are looking at it now.')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('a member answers and closes their ticket; the approved level shows its due time', async () => {
    const user = userEvent.setup();
    let closed = false;
    const r = renderApp('/support/00000000-0000-4000-8000-000000002201', {
      ...baseRoutes(['content_creator']),
      'GET /support/tickets/{id}': () => one(TICKET({ service_level_status: 'approved', response_due_at: '2026-12-24T10:00:00Z', status: closed ? 'closed' : 'pending_customer' })),
      'POST /support/tickets/{id}/messages': () => ({ status: 201, ...one(TICKET()) }),
      'POST /support/tickets/{id}/closure': () => { closed = true; return one(TICKET({ status: 'closed' })); },
    });
    await screen.findByRole('heading', { level: 1, name: /TKT-000042/ });
    expect(screen.getByText('Waiting for the customer')).toBeTruthy();
    expect(screen.getAllByText(/Answer by/).length).toBeGreaterThan(0);
    await user.type(screen.getByRole('textbox', { name: /Message/ }), 'It works again, thank you.');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(r.calls.find((c) => c.path.endsWith('/messages'))?.body).toEqual({ body: 'It works again, thank you.' }));
    await user.click(screen.getByRole('button', { name: 'Close the ticket' }));
    await waitFor(() => expect(r.calls.some((c) => c.path.endsWith('/closure'))).toBe(true));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Send' })).toBeNull());
  });

  it('the tenant owner sees monthly reports; the objective stays hidden until the owner approves it', async () => {
    renderApp('/support', {
      ...baseRoutes(['tenant_owner']),
      'GET /support/tickets': () => list([TICKET()]),
      'GET /support/service-level-reports': () => list([REPORT]),
    });
    const reports = await screen.findByRole('table', { name: 'Monthly service-level reports' });
    expect(within(reports).getByText('Not yet published')).toBeTruthy();
    expect(within(reports).getByText('99.93%')).toBeTruthy();
    expect(within(reports).getByText('2 of 3')).toBeTruthy();
    const tickets = screen.getByRole('table', { name: 'Support tickets' });
    expect(within(tickets).getByRole('link', { name: 'TKT-000042' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('works in Arabic, right to left', async () => {
    savePreferences('idp|ama', { language: 'ar', timeZone: 'Africa/Accra' });
    renderApp('/support', { ...baseRoutes(['content_creator']), 'GET /support/tickets': () => list([TICKET()]) });
    expect(await screen.findByRole('heading', { level: 1, name: 'الدعم' })).toBeTruthy();
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('rtl'));
    expect(await screen.findByText('Alerts not arriving')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});
