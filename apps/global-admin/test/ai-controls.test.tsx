import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { renderApp, roleRoutes } from './support/fake.js';

// M21 workstream D: the staff console's AI controls (specification 03 §6.3 to §6.5).
async function serious(root: Element) {
  const r = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

const offer = (provider: string, model: string, position: number, o: Partial<{ is_default: boolean; key_configured: boolean; streaming: boolean; media: string[] }> = {}) => ({
  provider, model, region: 'test-region', deployment_position: position, is_default: o.is_default ?? true, key_configured: o.key_configured ?? true,
  streaming: o.streaming ?? false, media_capabilities: o.media ?? [], registered_at: '2026-12-24T08:00:00Z',
});
const PROPOSED = {
  id: 'c1000000-0000-4000-8000-000000000002', version: 2, mode: 'custom', entries: [{ provider: 'beta', model: 'beta-model', region: 'test-region' }],
  reason: 'Alpha is degraded', proposed_by: 'op-2', proposed_at: '2026-12-24T09:00:00Z', status: 'proposed',
  decided_by: null, decided_at: null, decision_reason: null, activated_at: null, superseded_at: null,
};
const PROMPT = {
  id: 'p1000000-0000-4000-8000-000000000001', agent_code: 'research', version: 3, instructions_sha256: 'ab'.repeat(32), change_note: 'Shorter wording',
  created_by: 'op-1', created_at: '2026-12-24T08:00:00Z', status: 'draft', decided_by: null, decided_at: null, decision_reason: null, release_run_id: null,
  latest_run: { id: 'r1', prompt_version_id: 'p1000000-0000-4000-8000-000000000001', status: 'failed', cases_total: 4, cases_passed: 2, regression: true, results: [] },
};
const CASE = {
  id: 'k1000000-0000-4000-8000-000000000001', agent_code: 'research', task_type: 'source_research', category: 'quality', name: 'Names the hotline',
  input: { brief: 'x' }, checks: {}, rubric: null, min_rubric_score: null, origin: 'customer_feedback', permitted_regions: ['test-region'], status: 'proposed',
  created_by: null, decided_by: null, decision_reason: null, created_at: '2026-12-24T08:00:00Z',
};
const routes = (role: 'platform_super_admin' | 'platform_operator') => ({
  ...roleRoutes(role),
  'GET /global/ai/providers': { offer: [offer('alpha', 'alpha-model', 1, { streaming: true }), offer('alpha', 'alpha-small', 1, { is_default: false }),
    offer('beta', 'beta-model', 2), offer('gamma', 'gamma-model', 3, { key_configured: false })], configurations: [PROPOSED] },
  'GET /global/agents': [{ code: 'research', name: 'Research agent', responsibility: 'x', allowed_tools: [], may_publish: false, status: 'active' }],
  'GET /global/ai/prompts': [PROMPT],
  'GET /global/ai/eval-cases': [CASE],
  'GET /global/ai/feedback-summary': [{ agent_code: 'research', prompt_version_id: null, up: 7, down: 2, with_comment: 3 }],
  'GET /global/ai/prices': [{ id: 'x1', provider: 'alpha', model: 'alpha-model', currency: 'EUR', input_per_million: '3.000000', output_per_million: '15.000000',
    effective_from: '2026-12-01T00:00:00Z', set_by: 'op-1', reason: 'Published price list' }],
  'POST /global/ai/provider-configs': { status: 201, body: { ...PROPOSED, version: 3 } },
  'POST /global/ai/provider-configs/:id/decision': { ...PROPOSED, status: 'active' },
  'POST /global/ai/prompts/:id/evaluations': { status: 202, body: { id: 'r2', prompt_version_id: PROMPT.id, status: 'queued', results: [] } },
  'POST /global/ai/eval-cases/:id/decision': { ...CASE, status: 'active' },
});

describe('AI controls in the staff console', () => {
  it('shows the offer with only whether each key is configured, and proposes a narrower chain in the order ticked', async () => {
    const user = userEvent.setup();
    const r = renderApp({ path: '/ai', routes: routes('platform_super_admin') });
    const offerTable = await screen.findByRole('table', { name: 'Offered by the deployment' });
    expect(await within(offerTable).findAllByText('alpha')).toHaveLength(2);
    expect(within(offerTable).getByText('Alternative')).toBeTruthy();
    // Presence only: no key value or header is ever shown.
    expect(document.body.textContent).not.toMatch(/sk-|Bearer |x-api-key/i);
    await user.click(screen.getByRole('button', { name: 'Propose a change' }));
    const dialog = await screen.findByRole('dialog');
    // A provider without a key cannot be chosen.
    expect(within(dialog).queryByRole('checkbox', { name: /gamma/ })).toBeNull();
    await user.click(within(dialog).getByRole('checkbox', { name: 'beta/beta-model@test-region' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'alpha/alpha-small@test-region' }));
    expect(within(dialog).getByRole('checkbox', { name: '1. beta/beta-model@test-region' })).toBeTruthy();
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Alpha is degraded: beta first');
    await user.click(within(dialog).getByRole('button', { name: 'Propose a change' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST' && c.path === '/global/ai/provider-configs')?.body).toEqual({
      mode: 'custom', reason: 'Alpha is degraded: beta first',
      entries: [{ provider: 'beta', model: 'beta-model', region: 'test-region' }, { provider: 'alpha', model: 'alpha-small', region: 'test-region' }] }));
  });

  it('decides on another person\'s proposal with the keyboard alone, and accepts a case from customers\' feedback', async () => {
    const user = userEvent.setup();
    const r = renderApp({ path: '/ai', routes: routes('platform_super_admin') });
    const configs = await screen.findByRole('table', { name: 'Configurations' });
    (await within(configs).findByRole('button', { name: 'Decide' })).focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog');
    // Approve is chosen; Tab moves on to the reason, then past Cancel to Save.
    while (document.activeElement !== within(dialog).getByRole('textbox', { name: /Reason/ })) await user.tab();
    await user.keyboard('Checked against the incident');
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Save' }));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST' && c.path.endsWith('/decision') && c.path.includes('provider-configs'))?.body)
      .toEqual({ approve: true, reason: 'Checked against the incident' }));
    const cases = await screen.findByRole('table', { name: 'Evaluation cases' });
    expect(await within(cases).findByText('Customer feedback')).toBeTruthy();
    await user.click(within(cases).getByRole('button', { name: 'Decide' }));
    const d2 = await screen.findByRole('dialog');
    await user.type(within(d2).getByRole('textbox', { name: /Reason/ }), 'A good regression case');
    await user.click(within(d2).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(r.calls.find((c) => c.path.includes('/eval-cases/') && c.method === 'POST')?.body).toEqual({ status: 'active', reason: 'A good regression case' }));
  });

  it('shows a failed evaluation with its regression; an operator may evaluate but not release, and sees no prices', async () => {
    const user = userEvent.setup();
    const r = renderApp({ path: '/ai', routes: routes('platform_operator') });
    const prompts = await screen.findByRole('table', { name: 'Prompt library' });
    expect(await within(prompts).findByText('2 of 4 cases passed')).toBeTruthy();
    expect(within(prompts).getByText('Regression')).toBeTruthy();
    expect(within(prompts).queryByRole('button', { name: 'Decide' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Propose a change' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Provider prices' })).toBeNull();
    await user.click(within(prompts).getByRole('button', { name: 'Evaluate' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Evaluate' }));
    await waitFor(() => expect(r.calls.some((c) => c.method === 'POST' && c.path === `/global/ai/prompts/${PROMPT.id}/evaluations`)).toBe(true));
    const feedback = screen.getByRole('table', { name: 'Customers\' feedback' });
    expect(await within(feedback).findByText('7')).toBeTruthy();
  });

  it('has no serious or critical axe violations, in English and right to left in Arabic', async () => {
    const user = userEvent.setup();
    const { container } = renderApp({ path: '/ai', routes: routes('platform_super_admin') });
    await screen.findByRole('table', { name: 'Provider prices' });
    await new Promise((r) => setTimeout(r, 50));
    expect(await serious(container)).toEqual([]);
    await user.click(screen.getByRole('button', { name: /Account menu/ }));
    await user.selectOptions(screen.getByLabelText('Language'), 'ar');
    await screen.findByRole('heading', { level: 1, name: 'ضوابط الذكاء الاصطناعي' });
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');
    expect(await serious(container)).toEqual([]);
  });
});
