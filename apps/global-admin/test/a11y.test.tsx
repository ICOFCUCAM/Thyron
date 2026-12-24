import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { renderApp, roleRoutes } from './support/fake.js';
import { DEPLOYMENT, GH_COUNTRY, GH_ENV, GH_JURISDICTION, GH_TENANT, MONITORING, ghPackage } from './support/fixtures.js';

const routes = {
  ...roleRoutes('platform_super_admin', { environments: [GH_ENV] }), 'GET /global/monitoring/deployments': MONITORING,
  'GET /global/countries': [GH_COUNTRY], 'GET /global/tenants': [GH_TENANT], 'GET /global/licences': [], 'GET /global/deployment-registrations': [], 'GET /global/deployments': [DEPLOYMENT],
  'GET /national/environments/:id': GH_ENV, 'GET /national/environments/:id/package': ghPackage(), 'GET /national/environments/:id/jurisdictions': [GH_JURISDICTION],
  'GET /global/modules': [], 'GET /global/platforms': [], 'GET /global/versions': [],
};

async function serious(root: Element) {
  // jsdom has no layout: colour contrast is checked in the browser (e2e).
  const r = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

describe('accessibility', () => {
  for (const [path, title] of [['/', 'Overview'], ['/countries', 'Countries and national environments'], [`/environments/${GH_ENV.id}`, 'Ghana national'], ['/tenants', 'Customers'], ['/registries', 'Registries']] as const) {
    it(`${path} has no serious or critical axe violations`, async () => {
      const { container } = renderApp({ routes, path });
      await screen.findByRole('heading', { level: 1, name: title });
      await new Promise((r) => setTimeout(r, 50));
      expect(await serious(container)).toEqual([]);
    });
  }

  it('switches to Arabic, right to left, with the page still accessible', async () => {
    const user = userEvent.setup();
    const { container } = renderApp({ routes, path: '/' });
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    // The language choice is in the user menu of the top bar (M20 shell).
    await user.click(screen.getByRole('button', { name: /Account menu/ }));
    await user.selectOptions(screen.getByLabelText('Language'), 'ar');
    await screen.findByRole('heading', { level: 1, name: 'نظرة عامة' });
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');
    expect(document.documentElement.getAttribute('lang')).toBe('ar');
    expect(await serious(container)).toEqual([]);
  });

  it('moves focus to the page title after navigation', async () => {
    const user = userEvent.setup();
    renderApp({ routes, path: '/' });
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    await user.click(screen.getByRole('link', { name: 'Registries' }));
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Registries' });
    await expect.poll(() => document.activeElement).toBe(h1);
  });
});
