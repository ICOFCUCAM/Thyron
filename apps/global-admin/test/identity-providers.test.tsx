import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { renderApp, roleRoutes } from './support/fake.js';
import { GH_ENV, GH_TENANT } from './support/fixtures.js';

// Milestone M21, workstream E: customers' single sign-on requests, decided by a super administrator.
const PROVIDER = { id: 'f2100000-0000-4000-8000-000000000001', tenant_id: GH_TENANT.id, tenant_name: 'Ministry of Information', alias: 't-ministry', protocol: 'oidc',
  display_name: 'Ministry login', email_domains: ['ministry.example'], status: 'requested', requested_at: '2026-12-20T10:00:00Z' };

async function serious(root: Element) {
  const r = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

describe('single sign-on requests', () => {
  it('a super administrator approves a request with a note; the provider is applied at once', async () => {
    const user = userEvent.setup();
    const { calls, container } = renderApp({ path: '/identity-providers', routes: {
      ...roleRoutes('platform_super_admin', { environments: [GH_ENV] }), 'GET /global/identity-providers': [PROVIDER],
      'POST /global/identity-providers/:id/decision': { ...PROVIDER, status: 'active' },
    } });
    const table = await screen.findByRole('table', { name: 'Identity providers' });
    expect(within(table).getByText('Ministry of Information')).toBeTruthy();
    expect(await serious(container)).toEqual([]);
    await user.click(within(table).getByRole('button', { name: 'Approve' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), 'Issuer and domain checked with the customer.');
    await user.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await expect.poll(() => calls.find((c) => c.method === 'POST' && c.path.endsWith('/decision'))?.body)
      .toEqual({ approve: true, note: 'Issuer and domain checked with the customer.' });
  });

  it('an operator reads the requests but cannot decide', async () => {
    renderApp({ path: '/identity-providers', routes: { ...roleRoutes('platform_operator', { environments: [GH_ENV] }), 'GET /global/identity-providers': [PROVIDER] } });
    const table = await screen.findByRole('table', { name: 'Identity providers' });
    expect(within(table).queryByRole('button', { name: 'Approve' })).toBeNull();
  });
});
