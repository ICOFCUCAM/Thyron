import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { renderApp, roleRoutes } from './support/fake.js';
import { GH_COUNTRY, GH_ENV, GH_TENANT } from './support/fixtures.js';

// Milestone M15: the certified-partner programme in the staff console (synthetic data).
const PARTNER = {
  id: 'f5000000-0000-4000-8000-000000000001', code: 'accra-integration', legal_name: 'Accra Integration Ltd', headquarters_country_id: GH_COUNTRY.id,
  registration_reference: 'GH-CS-0001', contact_reference: 'desk@partner.example', status: 'active', status_reason: null, agreement_reference: 'PA-GH-001',
  commercial_terms_status: 'signed', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z', status_changed_at: '2026-12-01T10:00:00Z',
  countries: [{ partner_id: 'f5000000-0000-4000-8000-000000000001', country_id: GH_COUNTRY.id, status: 'active', added_at: '2026-12-01T10:00:00Z', withdrawn_at: null }],
};
const ENGINEER = { id: 'f5100000-0000-4000-8000-000000000001', partner_id: PARTNER.id, display_name: 'K. Engineer', partner_staff_reference: 'AI-0001', status: 'active' };
const CERT = {
  id: 'f5200000-0000-4000-8000-000000000001', partner_id: PARTNER.id, engineer_id: null, scope: 'support', level: 'professional', support_tiers: ['standard'],
  valid_from: '2026-01-01', expires_on: '2027-01-10', days_remaining: 18, evidence_reference: 'cert://gh/support/2026', issuer: 'THYRON Partner Assurance', renews_id: null,
  status: 'pending', proposed_by: '99999999-0000-4000-8000-000000000001', created_at: '2026-12-01T10:00:00Z',
};
const ARRANGEMENT = {
  id: 'f5300000-0000-4000-8000-000000000001', partner_id: PARTNER.id, environment_id: GH_ENV.id, tenant_id: GH_TENANT.id, deployment_registration_id: null,
  scopes: ['support'], support_tier: 'standard', starts_on: '2026-12-01', ends_on: null, agreement_reference: 'SA-GH-001', status: 'active', cover_gaps: ['support'],
  status_changed_at: '2026-12-01T10:00:00Z',
};
const expiry = { as_of: '2026-12-23', within_days: 60, items: [{ ...CERT, status: 'active', past_expiry: false, live_arrangements: 1 }] };

async function serious(root: Element) {
  const r = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

const superRoutes = {
  ...roleRoutes('platform_super_admin', { environments: [GH_ENV] }), 'GET /global/countries': [GH_COUNTRY], 'GET /global/partners': [PARTNER],
  'GET /global/partner-certification-expiry': expiry, 'GET /global/partners/:id': PARTNER, 'GET /global/partners/:id/engineers': [ENGINEER],
  'GET /global/partner-certifications': [CERT], 'GET /global/partners/:id/changes': [
    { id: 1, object_type: 'partner', object_id: PARTNER.id, partner_id: PARTNER.id, change_type: 'created', from_status: null, to_status: 'onboarding', changed_fields: [], previous: {}, reason: null, actor_id: null, occurred_at: '2026-12-01T10:00:00Z' },
  ],
};

describe('partners', () => {
  it('lists partners with the countries they serve and the certifications that expire soon', async () => {
    const { container } = renderApp({ routes: superRoutes, path: '/partners' });
    const table = await screen.findByRole('table', { name: 'Certified partners' });
    expect(await within(table).findByRole('link', { name: 'Accra Integration Ltd' })).toBeTruthy();
    expect(within(table).getByText('GH')).toBeTruthy();
    const expiring = await screen.findByRole('table', { name: 'Certifications expiring soon' });
    await expect.poll(() => expiring.querySelector('[data-live-arrangements="1"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Register a partner' })).toBeTruthy();
    expect(await serious(container)).toEqual([]);
  });

  it('registers a partner with a code the database accepts', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp({ routes: { ...superRoutes, 'POST /global/partners': ({ body }: { body: Record<string, unknown> }) => ({ status: 201, body: { ...PARTNER, ...body, status: 'onboarding', countries: [] } }) },
      path: '/partners' });
    await user.click(await screen.findByRole('button', { name: 'Register a partner' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Code/), 'Bad Code');
    await user.type(within(dialog).getByLabelText(/^Legal name/), 'Accra Integration Ltd');
    await user.selectOptions(within(dialog).getByLabelText(/^Headquarters country/), GH_COUNTRY.id);
    await user.click(within(dialog).getByRole('button', { name: 'Register partner' }));
    expect(calls.some((c) => c.method === 'POST' && c.path === '/global/partners')).toBe(false);
    await user.clear(within(dialog).getByLabelText(/^Code/));
    await user.type(within(dialog).getByLabelText(/^Code/), 'accra-integration');
    await user.click(within(dialog).getByRole('button', { name: 'Register partner' }));
    await expect.poll(() => calls.find((c) => c.method === 'POST' && c.path === '/global/partners')?.body)
      .toEqual({ code: 'accra-integration', legal_name: 'Accra Integration Ltd', headquarters_country_id: GH_COUNTRY.id });
  });

  it('shows a partner\'s engineers and certifications, and issues a proposal with a reason', async () => {
    const user = userEvent.setup();
    const { calls, container } = renderApp({ routes: { ...superRoutes, 'POST /global/partner-certifications/:id/issue': { ...CERT, status: 'active' } }, path: `/partners/${PARTNER.id}` });
    expect(await screen.findByRole('heading', { level: 1, name: 'Accra Integration Ltd' })).toBeTruthy();
    expect(await screen.findByText('K. Engineer')).toBeTruthy();
    const certs = screen.getByRole('table', { name: /Certification records/ });
    expect(within(certs).getByText('The organisation')).toBeTruthy();
    expect(within(certs).getByRole('button', { name: 'Withdraw' })).toBeTruthy();
    expect(screen.getByText(/no prices or revenue share/)).toBeTruthy();
    expect(await serious(container)).toEqual([]);
    await user.click(within(certs).getByRole('button', { name: 'Issue' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Reason/), 'Assessment reviewed');
    await user.click(within(dialog).getByRole('button', { name: 'Issue' }));
    await expect.poll(() => calls.find((c) => c.method === 'POST' && c.path === `/global/partner-certifications/${CERT.id}/issue`)?.body).toEqual({ reason: 'Assessment reviewed' });
  });

  it('shows the two-person refusal with its problem code', async () => {
    const user = userEvent.setup();
    renderApp({ routes: { ...superRoutes, 'POST /global/partner-certifications/:id/issue': { status: 409, problem: { code: 'partner.second_person_required',
      detail: 'a certification is issued by someone other than the person who proposed it' } } }, path: `/partners/${PARTNER.id}` });
    const certs = await screen.findByRole('table', { name: /Certification records/ });
    await user.click(await within(certs).findByRole('button', { name: 'Issue' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Reason/), 'Assessment reviewed');
    await user.click(within(dialog).getByRole('button', { name: 'Issue' }));
    expect(await within(dialog).findByText('partner.second_person_required')).toBeTruthy();
  });

  it('operators read the registry without changing it', async () => {
    renderApp({ routes: { ...superRoutes, ...roleRoutes('platform_operator', { environments: [GH_ENV] }) }, path: `/partners/${PARTNER.id}` });
    await screen.findByText('K. Engineer');
    expect(screen.queryByRole('button', { name: 'Propose a certification' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change status' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record the agreement' })).toBeNull();
  });
});

describe('support arrangements', () => {
  const commercialRoutes = {
    ...roleRoutes('commercial_admin'), 'GET /global/partners': [PARTNER], 'GET /global/tenants': [GH_TENANT], 'GET /global/support-arrangements': [ARRANGEMENT],
    'GET /global/support-arrangements/:id': ARRANGEMENT, 'GET /global/partners/:id': PARTNER,
  };

  it('flags an arrangement whose partner lost its cover', async () => {
    const { container } = renderApp({ routes: commercialRoutes, path: '/support-arrangements' });
    const table = await screen.findByRole('table', { name: 'Support arrangements' });
    await expect.poll(() => table.querySelector('[data-cover="lapsed"]')).not.toBeNull();
    expect(within(table).getByText(/no valid certification for Support/)).toBeTruthy();
    expect(await serious(container)).toEqual([]);
  });

  it('commercial administrators assign a partner; a refusal names its code', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp({ routes: { ...commercialRoutes, 'POST /global/support-arrangements': { status: 409, problem: { code: 'partner.not_certified',
      detail: 'the partner is not certified for support, covering the support tier' } } }, path: '/support-arrangements' });
    await user.click(await screen.findByRole('button', { name: 'Assign a partner' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText(/^Partner/), PARTNER.id);
    await user.selectOptions(within(dialog).getByLabelText(/^National environment/), GH_ENV.id);
    await user.selectOptions(within(dialog).getByLabelText(/^Customer/), GH_TENANT.id);
    await user.click(within(dialog).getByLabelText('Support'));
    await user.selectOptions(within(dialog).getByLabelText(/^Support tier/), 'platform_24x7');
    const starts = within(dialog).getByRole('group', { name: /^Starts on/ });
    await user.type(within(starts).getByRole('textbox', { name: 'Day' }), '1');
    await user.type(within(starts).getByRole('textbox', { name: 'Month' }), '1');
    await user.type(within(starts).getByRole('textbox', { name: 'Year' }), '2027');
    await user.click(within(dialog).getByRole('button', { name: 'Assign' }));
    expect(await within(dialog).findByText('partner.not_certified')).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST' && c.path === '/global/support-arrangements')!.body).toMatchObject({
      partner_id: PARTNER.id, environment_id: GH_ENV.id, tenant_id: GH_TENANT.id, scopes: ['support'], support_tier: 'platform_24x7', starts_on: '2027-01-01' });
  });

  it('national administrators read arrangements but cannot assign', async () => {
    renderApp({ routes: { ...roleRoutes('national_admin', { environments: [GH_ENV] }), 'GET /global/partners': [PARTNER], 'GET /global/support-arrangements': [ARRANGEMENT] },
      path: '/support-arrangements' });
    await screen.findByRole('table', { name: 'Support arrangements' });
    expect(screen.queryByRole('button', { name: 'Assign a partner' })).toBeNull();
  });
});
