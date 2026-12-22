import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp, roleRoutes } from './support/fake.js';
import { GH_TENANT } from './support/fixtures.js';

const REG = {
  id: 'r1', tenant_id: GH_TENANT.id, licence_id: 'l1', deployment_model: 'vendor_operated', technical_mode: 'shared_cloud', status: 'planned',
  data_storage_locations: ['af-south-1'], processing_locations: ['af-south-1'], backup_locations: ['af-south-1'], access_locations: ['af-south-1'], ai_processing_locations: [],
  customer_managed_keys: false, vendor_access: 'just_in_time', registered_at: '2026-12-20T00:00:00Z', status_changed_at: '2026-12-20T00:00:00Z', updated_at: '2026-12-20T00:00:00Z',
};
const LICENCE = { id: 'l1', tenant_id: GH_TENANT.id, contract_id: 'k1', licence_model: 'subscription', edition: 'national', licensed_entity: 'Ghana Example Ministry', status: 'active', term_start: '2026-01-01', term_end: '2027-01-01' };

describe('commercial administrators', () => {
  it('record a contract without choosing a currency and see the environment\'s currency', async () => {
    const user = userEvent.setup();
    const contracts: unknown[] = [];
    const { calls } = renderApp({
      path: `/tenants/${GH_TENANT.id}`,
      routes: {
        ...roleRoutes('commercial_admin'), 'GET /global/tenants': [GH_TENANT], 'GET /global/contracts': () => contracts, 'GET /global/licences': [], 'GET /global/entitlements': [], 'GET /global/modules': [],
        'POST /global/contracts': ({ body }: { body: Record<string, unknown> }) => { const c = { id: 'k1', status: 'draft', ...body, currency: 'GHS' }; contracts.push(c); return { status: 201, body: c }; },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Record a contract' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByText(/always the customer's national environment currency/).length).toBeGreaterThan(0);
    expect(within(dialog).queryByLabelText(/Currency/)).toBeNull();
    await user.type(within(dialog).getByLabelText(/^Reference/), 'GH-MSA-001');
    await user.selectOptions(within(dialog).getByLabelText(/^Contract type/), 'master_services');
    await user.selectOptions(within(dialog).getByLabelText(/^Approval authority/), 'commercial_and_legal');
    await user.click(within(dialog).getByRole('button', { name: 'Record contract' }));
    await expect.poll(() => calls.find((c) => c.method === 'POST' && c.path === '/global/contracts')?.body).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST' && c.path === '/global/contracts')!.body).not.toHaveProperty('currency');
    const table = await screen.findByRole('table', { name: 'Contracts' });
    await expect.poll(() => table.querySelector('[data-contract-currency="GHS"]')).not.toBeNull();
  });

  it('see a residency refusal with its problem code and the server\'s explanation', async () => {
    const user = userEvent.setup();
    renderApp({
      path: '/registrations',
      routes: {
        ...roleRoutes('commercial_admin'), 'GET /global/tenants': [GH_TENANT], 'GET /global/licences': [LICENCE], 'GET /global/deployment-registrations': [REG],
        'POST /global/deployment-registrations': { status: 422, problem: { code: 'commercial.residency_violation', detail: 'AI processing location elsewhere-1 is not an AI processing region of the national environment' } },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Register a deployment' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText(/^Licence/), 'l1');
    await user.selectOptions(within(dialog).getByLabelText(/^Deployment model/), 'vendor_operated');
    await user.selectOptions(within(dialog).getByLabelText(/^Technical mode/), 'shared_cloud');
    for (const l of ['Data storage locations', 'Processing locations', 'Backup locations', 'Access locations']) await user.type(within(dialog).getByLabelText(new RegExp(`^${l}`)), 'af-south-1');
    await user.type(within(dialog).getByLabelText(/^AI processing locations/), 'elsewhere-1');
    await user.selectOptions(within(dialog).getByLabelText(/^THYRON access/), 'just_in_time');
    await user.click(within(dialog).getByRole('button', { name: 'Register deployment' }));
    expect(await within(dialog).findByText('commercial.residency_violation')).toBeTruthy();
    expect(within(dialog).getByText(/elsewhere-1 is not an AI processing region/)).toBeTruthy();
  });

  it('see licence standing worked out from the term', async () => {
    renderApp({
      path: `/tenants/${GH_TENANT.id}`,
      routes: {
        ...roleRoutes('commercial_admin'), 'GET /global/tenants': [GH_TENANT], 'GET /global/contracts': [{ id: 'k1', tenant_id: GH_TENANT.id, reference: 'GH-MSA-001', contract_type: 'master_services', status: 'signed', currency: 'GHS' }],
        'GET /global/licences': [{ ...LICENCE, term_end: '2020-01-01' }], 'GET /global/entitlements': [], 'GET /global/modules': [],
        'GET /global/licences/:id/terms': { status: 404, problem: { code: 'request.not_found' } },
      },
    });
    const card = await screen.findByRole('article', { name: /Ghana Example Ministry/ });
    expect(within(card).getByText('Ended')).toBeTruthy();
  });
});
