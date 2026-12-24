import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { NEXT_STATUS } from '../src/pages/Security.js';
import { renderApp, roleRoutes } from './support/fake.js';
import { GH_ENV } from './support/fixtures.js';

// M22 B: control evidence (ISO/IEC 27001 Annex A, SOC 2) and vulnerability disclosure in the staff console.
async function serious(root: Element) {
  const r = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

const MECHANISMS = [
  { code: 'audit_chain', name: 'Audit chain', description: 'x', source_kind: 'database', max_age_hours: 48, collected_at: '2026-12-24T06:00:00Z', status: 'collected', stale: false, sha256: 'a'.repeat(64) },
  { code: 'backups', name: 'Backups', description: 'x', source_kind: 'artefact', max_age_hours: 48, collected_at: '2026-12-24T06:00:00Z', status: 'missing', stale: false, sha256: 'b'.repeat(64) },
  { code: 'restore_tests', name: 'Restore tests', description: 'x', source_kind: 'artefact', max_age_hours: 48, collected_at: '2026-12-20T06:00:00Z', status: 'collected', stale: true, sha256: 'c'.repeat(64) },
];
const OVERVIEW = {
  statement: 'Evidence for controls … not a certification', chain_intact: true, mechanisms: MECHANISMS,
  controls: [
    { framework: 'iso27001_2022', control_id: 'A.8.13', title: 'Information backup', mechanisms: ['backups', 'restore_tests'], evidence_status: 'missing' },
    { framework: 'iso27001_2022', control_id: 'A.8.15', title: 'Logging', mechanisms: ['audit_chain'], evidence_status: 'collected' },
    { framework: 'soc2_tsc', control_id: 'A1.3', title: 'Recovery testing', mechanisms: ['restore_tests'], evidence_status: 'attention' },
  ],
};
const REPORT = { id: 'f2200000-0000-4000-8000-000000000001', reference: 'VR-2026-0001', received_at: '2026-12-22T09:00:00Z', channel: 'security_contact',
  title: 'Open redirect on sign-in', summary: 'The next parameter accepts any host.', affected_component: null, severity: 'unrated', status: 'received',
  reporter_contact: 'researcher@example.org', contains_personal_data: true, reporter_credit: null, duplicate_of: null, recorded_by: null,
  recorded_at: '2026-12-22T09:05:00Z', updated_at: '2026-12-22T09:05:00Z', closed_at: null };
const ENGAGEMENT = { id: 'f2200000-0000-4000-8000-000000000002', kind: 'penetration_test', provider_name: 'Independent tester', scope: 'The public API and the client portal',
  starts_on: '2026-11-01', ends_on: '2026-11-20', status: 'completed', findings_register: null, public_summary: 'An independent penetration test was completed and every finding is tracked.',
  summary_language: 'en', summary_status: 'draft', summary_drafted_by: null, summary_approved_by: null, summary_approved_at: null, recorded_by: null,
  recorded_at: '2026-11-01T09:00:00Z', updated_at: '2026-11-21T09:00:00Z' };

const notes = () => screen.getAllByRole('note').map((n) => n.textContent).join(' ');
const assuranceRoutes = (role: 'platform_super_admin' | 'platform_operator') => ({
  ...roleRoutes(role, { environments: [GH_ENV] }),
  'GET /global/assurance/controls': OVERVIEW, 'GET /global/assurance/access-reviews': [], 'GET /global/assurance/training-records': [],
  'GET /global/security/vulnerability-reports': [REPORT], 'GET /global/security/engagements': [ENGAGEMENT],
});

describe('control evidence', () => {
  it('says it is evidence, not certification, and shows each control\'s status with a text label', async () => {
    const { container } = renderApp({ path: '/assurance', routes: assuranceRoutes('platform_super_admin') });
    await screen.findByRole('heading', { level: 1, name: 'Control evidence' });
    await screen.findByRole('table', { name: 'Mechanisms' });
    expect(notes()).toMatch(/not a certification/);
    expect(notes()).toMatch(/no ISO\/IEC 27001 certificate and no SOC 2 report/);
    const iso = screen.getByRole('table', { name: 'ISO/IEC 27001:2022 Annex A' });
    expect(within(iso).getByText('A.8.13')).toBeTruthy();
    expect(within(iso).getByText('Missing')).toBeTruthy();
    const soc = screen.getByRole('table', { name: 'SOC 2 Trust Services Criteria' });
    expect(within(soc).getByText('Needs attention')).toBeTruthy();
    // Stale evidence is shown as needing attention, with how old it may be.
    const mech = screen.getByRole('table', { name: 'Mechanisms' });
    expect(within(mech).getByText('Stale (older than 48 hours)')).toBeTruthy();
    expect(await serious(container)).toEqual([]);
  });

  it('a super administrator collects evidence now, by keyboard', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp({ path: '/assurance', routes: { ...assuranceRoutes('platform_super_admin'), 'POST /global/assurance/collect': [] } });
    const button = await screen.findByRole('button', { name: 'Collect evidence now' });
    button.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Collect evidence now' }));
    await expect.poll(() => calls.some((c) => c.method === 'POST' && c.path === '/global/assurance/collect')).toBe(true);
  });

  it('an operator reads but cannot collect, export or record', async () => {
    renderApp({ path: '/assurance', routes: assuranceRoutes('platform_operator') });
    await screen.findByRole('heading', { level: 1, name: 'Control evidence' });
    expect(screen.queryByRole('button', { name: 'Collect evidence now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Export for auditors' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record an access review' })).toBeNull();
  });

  it('works right to left in Arabic', async () => {
    const user = userEvent.setup();
    const { container } = renderApp({ path: '/assurance', routes: assuranceRoutes('platform_super_admin') });
    await screen.findByRole('heading', { level: 1, name: 'Control evidence' });
    await user.click(screen.getByRole('button', { name: /Account menu/ }));
    await user.selectOptions(screen.getByLabelText('Language'), 'ar');
    await screen.findByRole('heading', { level: 1, name: 'أدلة الضوابط' });
    await screen.findByRole('table', { name: 'الآليات' });
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');
    expect(notes()).toMatch(/وليست شهادة/);
    expect(await serious(container)).toEqual([]);
  });
});

describe('vulnerability reports', () => {
  it('triages a report with a note, offering only the allowed status changes', async () => {
    const user = userEvent.setup();
    const { calls, container } = renderApp({ path: '/security', routes: { ...assuranceRoutes('platform_operator'),
      'PATCH /global/security/vulnerability-reports/:id': { ...REPORT, status: 'triaging' } } });
    const table = await screen.findByRole('table', { name: 'Reports' });
    expect(within(table).getByText('VR-2026-0001')).toBeTruthy();
    expect(await serious(container)).toEqual([]);
    await user.click(within(table).getByRole('button', { name: 'Triage' }));
    const dialog = await screen.findByRole('dialog');
    const options = within(within(dialog).getByLabelText('New status')).getAllByRole('option').map((o) => o.getAttribute('value')).filter(Boolean);
    expect(options).toEqual([...NEXT_STATUS.received!]);
    await user.selectOptions(within(dialog).getByLabelText('New status'), 'triaging');
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Reproduced on the staging build');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await expect.poll(() => calls.find((c) => c.method === 'PATCH')?.body).toEqual({ status: 'triaging', note: 'Reproduced on the staging build' });
  });

  it('a super administrator approves a completed engagement\'s public summary; an operator cannot', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp({ path: '/security', routes: { ...assuranceRoutes('platform_super_admin'),
      'POST /global/security/engagements/:id/summary/approve': { ...ENGAGEMENT, summary_status: 'approved' } } });
    const table = await screen.findByRole('table', { name: 'Independent security engagements' });
    expect(within(table).getByText('Draft, awaiting approval')).toBeTruthy();
    await user.click(within(table).getByRole('button', { name: 'Approve for the website' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), 'Checked against the final report');
    await user.click(within(dialog).getByRole('button', { name: 'Approve for the website' }));
    await expect.poll(() => calls.find((c) => c.path.endsWith('/summary/approve'))?.body).toEqual({ reason: 'Checked against the final report' });
  });

  it('an operator sees engagements without the actions', async () => {
    renderApp({ path: '/security', routes: assuranceRoutes('platform_operator') });
    const table = await screen.findByRole('table', { name: 'Independent security engagements' });
    expect(within(table).queryByRole('button', { name: 'Approve for the website' })).toBeNull();
  });
});
