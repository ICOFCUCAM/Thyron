import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp, roleRoutes } from './support/fake.js';
import { GH_TENANT } from './support/fixtures.js';

// Milestone M18: the contract lifecycle screens (migration 0035).
const CONTRACT = {
  id: 'k1', tenant_id: GH_TENANT.id, reference: 'GH-PROG-001', contract_type: 'programme', edition: 'national', status: 'draft', approval_authority: 'board_or_delegated',
  approved_by: null, signed_at: null, term_start: '2027-01-01', term_end: null, currency: 'GHS', total_contract_value_minor: null, renewal_notice_days: [90, 30], created_at: '2026-12-01T00:00:00Z',
};
const LIFECYCLE = {
  contract: CONTRACT, required_documents: [{ document_type: 'master_services_agreement', required_for: 'signature' }],
  missing_documents: { signature: ['master_services_agreement', 'exit_transition_schedule'], maintenance: [] },
  approval: { rules: [{ rule_code: 'edition.national', decision: 'National contract', authority: 'board_or_delegated' }], authorities: ['board_or_delegated'],
    unmet: [{ authority: 'board_or_delegated', capacity: 'board' }], terms_digest: 'a'.repeat(64) },
  draft_ip_schedules: 0, signable: false,
};
const MATRIX = {
  capacities: [{ code: 'board', description: 'Board' }],
  authorities: [{ code: 'board_or_delegated', description: 'Board or delegate', required_capacities: ['board'], delegable_to_executive: true }],
  rules: [{ code: 'edition.national', decision: 'National contract', subject: 'contract', condition: { edition: 'national' }, authority: 'board_or_delegated', source: 'spec 11 §16' }],
  document_requirements: [{ required_for: 'signature', contract_type: 'programme', edition: null, document_type: 'master_services_agreement', source: 'spec 11 §9.1' }],
  service_level_objectives: [{ code: 'api-availability', objective: 0.999, window_days: 30 }],
};
const contractRoutes = (extra: Record<string, unknown> = {}) => ({
  ...roleRoutes('commercial_admin'), 'GET /global/tenants': [GH_TENANT], 'GET /global/contracts/:id/lifecycle': LIFECYCLE, 'GET /global/contracts/:id/documents': [],
  'GET /global/contracts/:id/approvals': [], 'GET /global/contracts/:id/amendments': [], 'GET /global/contracts/:id/milestones': [], 'GET /global/contracts/:id/sla-commitments': [],
  'GET /global/contracts/:id/ip-schedules': [], 'GET /global/contracts/:id/subcontracts': [], 'GET /global/licences': [], 'GET /global/approval-matrix': MATRIX, ...extra,
});

describe('a contract\'s lifecycle page', () => {
  it('says what is missing before signature', async () => {
    renderApp({ path: `/tenants/${GH_TENANT.id}/contracts/k1`, routes: contractRoutes() });
    expect(await screen.findByRole('heading', { level: 1, name: 'Contract GH-PROG-001' })).toBeTruthy();
    expect(screen.getByText('Not ready to sign')).toBeTruthy();
    expect(screen.getByText('Master Services Agreement, Exit and Transition Schedule')).toBeTruthy();
    expect(document.querySelector('[data-signable="no"]')).not.toBeNull();
  });

  it('records the signed-in approver\'s own decision, never a typed name; the board names its resolution', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp({ path: `/tenants/${GH_TENANT.id}/contracts/k1`, routes: contractRoutes({
      'POST /global/contracts/:id/approvals': ({ body }: { body: Record<string, unknown> }) => ({ status: 201, body: { id: 'ap1', contract_id: 'k1', ...body, approver_id: 'op', approver_name: 'Counsel',
        approver_title: 'Board secretary', terms_digest: 'a'.repeat(64), decided_at: '2026-12-23T10:00:00Z' } }) }) });
    await user.click(await screen.findByRole('button', { name: 'Record my decision' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByLabelText(/Approved by/)).toBeNull();
    await user.selectOptions(within(dialog).getByLabelText(/^Capacity/), 'board');
    await user.click(within(dialog).getByRole('button', { name: 'Record decision' }));
    expect((await within(dialog).findAllByText('Name the resolution or delegation.')).length).toBeGreaterThan(0);
    await user.type(within(dialog).getByLabelText(/^Resolution or delegation reference/), 'Board resolution 7');
    await user.click(within(dialog).getByRole('button', { name: 'Record decision' }));
    await expect.poll(() => calls.find((c) => c.method === 'POST' && c.path === '/global/contracts/k1/approvals')?.body).toEqual({
      subject: 'contract', capacity: 'board', decision: 'approved', delegated: false, decision_reference: 'Board resolution 7' });
  });

  it('keeps milestones within 100 % before sending', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp({ path: `/tenants/${GH_TENANT.id}/contracts/k1`, routes: contractRoutes({
      'GET /global/contracts/:id/milestones': [{ id: 'm1', contract_id: 'k1', sequence: 1, name: 'Design', payment_percentage: 70, acceptance_criteria: 'Signed off', payment_requires_acceptance: true }] }) });
    expect(await screen.findByText(/add up to 70 %/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Add a milestone' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Name/), 'Go-live');
    await user.type(within(dialog).getByLabelText(/^Payment \(%\)/), '40');
    await user.type(within(dialog).getByLabelText(/^Acceptance criteria/), 'Accepted by the steering group');
    await user.type(within(dialog).getByLabelText(/^Reason/), 'Programme plan agreed');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findAllByText('Milestones would add up to more than 100 %.')).length).toBeGreaterThan(0);
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/milestones'))).toBe(false);
  });
});

describe('signing from the customer page', () => {
  it('has no "approved by" field: approvals come from the named approvers', async () => {
    const user = userEvent.setup();
    renderApp({ path: `/tenants/${GH_TENANT.id}`, routes: { ...roleRoutes('commercial_admin'), 'GET /global/tenants': [GH_TENANT], 'GET /global/contracts': [CONTRACT],
      'GET /global/licences': [], 'GET /global/entitlements': [], 'GET /global/modules': [] } });
    const table = await screen.findByRole('table', { name: 'Contracts' });
    expect(within(table).getByRole('link', { name: 'GH-PROG-001' }).getAttribute('href')).toBe(`/tenants/${GH_TENANT.id}/contracts/k1`);
    await user.click(within(table).getByRole('button', { name: 'Change' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByLabelText(/Approved by/)).toBeNull();
    await user.selectOptions(within(dialog).getByLabelText(/^New status/), 'signed');
    expect(within(dialog).getByText(/Who approved is recorded from those approvals/)).toBeTruthy();
  });
});

describe('renewals and approvers', () => {
  it('lists renewal alerts and acknowledges one', async () => {
    const user = userEvent.setup();
    const alert = { id: 'al1', tenant_id: GH_TENANT.id, licence_id: 'l1', contract_id: 'k1', licence_model: 'perpetual', edition: 'national', subject: 'maintenance_period',
      maintenance_period_id: 'mp1', due_at: '2027-02-01', notice_days: 30, status: 'open', raised_at: '2027-01-02T00:00:00Z', last_check_at: '2027-01-02T00:00:00Z' };
    const { calls } = renderApp({ path: '/renewals', routes: { ...roleRoutes('commercial_admin'), 'GET /global/tenants': [GH_TENANT], 'GET /global/renewal-alerts': [alert],
      'POST /global/renewal-alerts/:id/acknowledge': { ...alert, status: 'acknowledged' } } });
    const table = await screen.findByRole('table', { name: 'Alerts' });
    expect(await within(table).findByText('Maintenance period')).toBeTruthy();
    expect(within(table).getByRole('link', { name: GH_TENANT.legal_name })).toBeTruthy();
    await user.click(within(table).getByRole('button', { name: 'Acknowledge' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Reason/), 'Renewal call booked');
    await user.click(within(dialog).getByRole('button', { name: 'Acknowledge' }));
    await expect.poll(() => calls.find((c) => c.method === 'POST' && c.path === '/global/renewal-alerts/al1/acknowledge')?.body).toEqual({ reason: 'Renewal call booked' });
  });

  it('only super administrators name approvers; commercial administrators read the matrix', async () => {
    const caps = [{ id: 'g1', operator_id: 'op1', operator_name: 'Counsel', capacity: 'legal', title: 'General counsel', status: 'active', granted_by: 'su', granted_at: '2026-12-01T00:00:00Z' }];
    const view = renderApp({ path: '/approvers', routes: { ...roleRoutes('commercial_admin'), 'GET /global/approval-matrix': MATRIX, 'GET /global/approver-capacities': caps } });
    expect(await screen.findByRole('table', { name: 'Named approvers' })).toBeTruthy();
    expect(screen.getByText('General counsel')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Name an approver' })).toBeNull();
    view.unmount();
    renderApp({ path: '/approvers', routes: { ...roleRoutes('platform_super_admin'), 'GET /global/approval-matrix': MATRIX, 'GET /global/approver-capacities': caps } });
    expect(await screen.findByRole('button', { name: 'Name an approver' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Revoke' })).toBeTruthy();
  });
});
