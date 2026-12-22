import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp, roleRoutes } from './support/fake.js';
import { DEPLOYMENT, GH_COUNTRY, GH_ENV, GH_JURISDICTION, ghPackage } from './support/fixtures.js';

const OP_A = '98000000-0000-4000-8000-000000000001';
const OP_B = '98000000-0000-4000-8000-000000000002';

function envRoutes(pkg = ghPackage(), extra: Record<string, unknown> = {}) {
  return {
    ...roleRoutes('platform_super_admin', { environments: [GH_ENV] }),
    'GET /national/environments/:id': GH_ENV, 'GET /national/environments/:id/package': pkg, 'GET /global/countries': [GH_COUNTRY], 'GET /global/deployments': [DEPLOYMENT],
    'GET /national/environments/:id/jurisdictions': [GH_JURISDICTION],
    ...extra,
  };
}

describe('national environment', () => {
  it('warns that a profile without an in-force date cannot be approved yet', async () => {
    const user = userEvent.setup();
    renderApp({ path: `/environments/${GH_ENV.id}`, routes: envRoutes(ghPackage(), {
      'GET /national/environments/:id/rules': [{ id: 'p-b', jurisdiction_id: GH_JURISDICTION.id, profile_type: 'privacy', version: 1, rules: {}, review_status: 'under_review', created_by: OP_B }],
    }) });
    await user.click(await screen.findByRole('tab', { name: 'Jurisdiction profiles' }));
    await user.click(await screen.findByRole('button', { name: 'Review' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/no "in force from" date/)).toBeTruthy();
  });

  it('shows the configuration package with no assumed values', async () => {
    renderApp({ routes: envRoutes(), path: `/environments/${GH_ENV.id}` });
    expect(await screen.findByRole('heading', { level: 1, name: 'Ghana national' })).toBeTruthy();
    expect(screen.getByText('GHS')).toBeTruthy();
    expect(screen.getByText('Africa/Accra')).toBeTruthy();
    expect(screen.getByText('With safeguards')).toBeTruthy();
  });

  it('blocks activation until an approved data-protection profile is in force, and says why', async () => {
    renderApp({ routes: envRoutes(), path: `/environments/${GH_ENV.id}` });
    const note = await screen.findByRole('note', { name: 'Activation is blocked' });
    expect(within(note).getByText(/No data-protection profile approved/)).toBeTruthy();
    expect(within(note).getByText('national.no_approved_profile')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Activate environment' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('allows activation once one is in force, with a reason', async () => {
    const user = userEvent.setup();
    const { calls } = renderApp({ routes: envRoutes(ghPackage([{ effective_from: '2026-01-01' }]), { 'POST /national/environments/:id/activate': { ...GH_ENV, status: 'active' } }), path: `/environments/${GH_ENV.id}` });
    const button = await screen.findByRole('button', { name: 'Activate environment' });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    await user.click(button);
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByLabelText(/Reason/), 'Counsel approved the data-protection profile');
    await user.click(within(dialog).getByRole('button', { name: 'Activate environment' }));
    await expect.poll(() => calls.find((c) => c.method === 'POST' && c.path.endsWith('/activate'))?.body).toEqual({ reason: 'Counsel approved the data-protection profile' });
  });

  it('the author of a draft sees it pending and cannot approve it; another super administrator\'s draft can be reviewed', async () => {
    const user = userEvent.setup();
    const profiles: unknown[] = [
      { id: 'p-b', jurisdiction_id: GH_JURISDICTION.id, profile_type: 'privacy', version: 1, rules: {}, review_status: 'under_review', created_by: OP_B, created_at: '2026-12-01T00:00:00Z' },
    ];
    const { calls } = renderApp({
      path: `/environments/${GH_ENV.id}`,
      routes: envRoutes(ghPackage(), {
        'GET /national/environments/:id/rules': () => profiles,
        'POST /national/environments/:id/rules': ({ body }: { body: Record<string, unknown> }) => {
          const p = { id: 'p-a', ...body, version: 1, review_status: 'under_review', created_by: OP_A, created_at: '2026-12-22T00:00:00Z' };
          profiles.unshift(p);
          return { status: 201, body: p };
        },
      }),
    });
    await user.click(await screen.findByRole('tab', { name: 'Jurisdiction profiles' }));
    await user.click(await screen.findByRole('button', { name: 'Draft a profile' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText(/^Jurisdiction/), GH_JURISDICTION.id);
    await user.selectOptions(within(dialog).getByLabelText(/^Profile type/), 'data_protection');
    await user.type(within(dialog).getByLabelText(/^Reason/), 'Ghana Data Protection Act configuration');
    await user.click(within(dialog).getByRole('button', { name: 'Save draft' }));
    await expect.poll(() => calls.some((c) => c.method === 'POST' && c.path.endsWith('/rules'))).toBe(true);

    const own = await screen.findByRole('article', { name: /Data protection/ });
    expect(within(own).getByText('Pending second-person approval')).toBeTruthy();
    expect(within(own).getByText(/you cannot approve it/)).toBeTruthy();
    expect(within(own).queryByRole('button', { name: 'Review' })).toBeNull();
    expect(within(own).getByText('(you)')).toBeTruthy();

    const other = screen.getByRole('article', { name: /Privacy/ });
    expect(within(other).getByRole('button', { name: 'Review' })).toBeTruthy();
  });

  it('shows a server refusal of the second-person rule with its code', async () => {
    const user = userEvent.setup();
    renderApp({
      path: `/environments/${GH_ENV.id}`,
      routes: envRoutes(ghPackage(), {
        'GET /national/environments/:id/rules': [{ id: 'p-b', jurisdiction_id: GH_JURISDICTION.id, profile_type: 'privacy', version: 1, rules: {}, review_status: 'under_review', created_by: OP_B, effective_from: '2026-12-22' }],
        'POST /national/environments/:id/rules/:pid/review': { status: 409, problem: { code: 'national.second_person_required', detail: 'the author of a rules profile cannot approve it' } },
      }),
    });
    await user.click(await screen.findByRole('tab', { name: 'Jurisdiction profiles' }));
    await user.click(await screen.findByRole('button', { name: 'Review' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByLabelText('Approve'));
    await user.type(within(dialog).getByLabelText(/^Approving counsel/), 'Counsel K. Boateng');
    await user.type(within(dialog).getByLabelText(/^Reason/), 'Reviewed against the act');
    await user.click(within(dialog).getByRole('button', { name: 'Record decision' }));
    expect(await within(dialog).findByText('national.second_person_required')).toBeTruthy();
    expect(within(dialog).getByText('the author of a rules profile cannot approve it')).toBeTruthy();
  });
});
