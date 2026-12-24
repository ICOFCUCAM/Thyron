import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { savePreferences } from '../src/lib/preferences.js';
import { readSse } from '../src/lib/sse.js';
import { axeViolations, baseRoutes, CONTENT, list, one, renderApp, SHA, USER, VERSION, WS } from './support/harness.js';

// M21 workstream D: AI and transparency for customers, and the content studio's streamed,
// cited AI drafts with feedback (specification 03 §6.3 to §6.11).
const TASK = '00000000-0000-4000-8000-0000000021a1';
const DOC = '00000000-0000-4000-8000-0000000021d1';
const OTHER = '00000000-0000-4000-8000-0000000021c9';
const draft = {
  id: CONTENT, workspace_id: WS, content_type: 'public_announcement', status: 'draft', language: 'en', created_by: USER,
  created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z',
  current_version: { id: VERSION, asset_id: CONTENT, version_number: 1, title: 'Water supply notice', body: 'Water will be off on Tuesday.', language: 'en', ai_generated: false, content_sha256: SHA, created_at: '2026-12-01T10:00:00Z' },
};
const status = (over: Record<string, unknown> = {}) => ({
  ai_active: true, customer: { active: true, reason: null },
  agents: [{ code: 'content', name: 'Content agent', active: true, reason: null }, { code: 'research', name: 'Research agent', active: false, reason: 'Under review after a quality report', changed_at: '2026-12-23T10:00:00Z' }],
  task_types: [{ code: 'content_draft', name: 'Draft a content version', active: true, reason: null }],
  retrieval: { method: 'full_text', vector_available: false, vector_in_use: false }, media_providers: [], ...over,
});
const providers = {
  permitted_regions: ['test-region'], choice: null,
  providers: [
    { chain_position: 1, provider: 'alpha', model: 'alpha-model', region: 'test-region', streaming: true, region_permitted: true, chosen: true },
    { chain_position: 2, provider: 'beta', model: 'beta-model', region: 'test-region', streaming: false, region_permitted: true, chosen: true },
    { chain_position: 3, provider: 'gamma', model: 'gamma-model', region: 'outside-region', streaming: false, region_permitted: false, chosen: true },
  ],
};
const transparency = {
  from: null, to: null, permitted_regions: ['test-region'], fallback_served_calls: 1,
  by_provider: [{ provider: 'alpha', model: 'alpha-model', region: 'test-region', outcome: 'served', calls: 4, input_tokens: 1000, output_tokens: 400 },
    { provider: 'gamma', model: 'gamma-model', region: 'outside-region', outcome: 'not_permitted', calls: 4, input_tokens: 0, output_tokens: 0 }],
  by_month: [{ month: '2026-11', provider: 'alpha', served: 1, outages: 0, passed_over: 1, tokens: 300 }, { month: '2026-12', provider: 'alpha', served: 3, outages: 0, passed_over: 3, tokens: 1100 }],
  tasks: [],
};
const doc = (over: Record<string, unknown> = {}) => ({
  id: DOC, workspace_id: WS, title: 'House style', kind: 'style_guide', language: 'en', body_sha256: SHA, characters: 120, passages: 1, status: 'pending',
  submitted_by: OTHER, decided_by: null, decided_at: null, decision_reason: null, retired_at: null, created_at: '2026-12-20T10:00:00Z', ...over,
});

function aiRoutes(roles: string[]) {
  return {
    ...baseRoutes(roles),
    'GET /ai/status': () => one(status()),
    'GET /ai/providers': () => one(providers),
    'GET /ai/transparency': () => one(transparency),
    'GET /ai/workspaces/{id}/budgets': () => one({ budgets: [{ id: 'b1', metric: 'tokens', currency: null, monthly_limit: '100000.0000', soft_threshold_percent: 80,
      enforcement: 'hard', used: '100400', unpriced_calls: '0', state: 'exhausted', period_start: '2026-12-01' }], alerts: [] }),
    'GET /ai/knowledge-documents': () => list([doc()]),
    'GET /ai/disclosure-policy': () => one({ policy: null, country_scope: null }),
    'PUT /ai/provider-choice': (r: { body: unknown }) => one(r.body),
    'PUT /ai/workspaces/{id}/budgets': () => one({}),
    'POST /ai/knowledge-documents/{id}/decision': () => one(doc({ status: 'approved' })),
    'PUT /ai/disclosure-policy': () => one({}),
  };
}

describe('AI and transparency', () => {
  it('shows every switched-off agent with its reason, and the search method; nothing stopped for the customer', async () => {
    renderApp('/ai', aiRoutes(['content_creator']));
    expect(await screen.findByRole('heading', { level: 1, name: 'AI and transparency' })).toBeTruthy();
    expect(await screen.findByText('AI is running for your organisation.')).toBeTruthy();
    const off = screen.getByRole('heading', { name: 'Switched off' }).nextElementSibling as HTMLElement;
    expect(within(off).getByText('Research agent')).toBeTruthy();
    expect(within(off).getByText(/Under review after a quality report/)).toBeTruthy();
    expect(screen.getByText('Full-text search')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('reports who processed the work, with a chart and its table, and a provider outside the country passed over', async () => {
    renderApp('/ai', aiRoutes(['content_creator']));
    await userEvent.click(await screen.findByRole('tab', { name: 'Transparency' }));
    const table = await screen.findByRole('table', { name: 'Calls by provider, region and result' });
    expect(within(table).getByText('Not permitted: never sent')).toBeTruthy();
    expect(screen.getByText(/permits AI processing in: test-region/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Calls answered by month and provider' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('the tenant owner narrows the providers, with a reason; with the keyboard on the tabs', async () => {
    const user = userEvent.setup();
    const r = renderApp('/ai', aiRoutes(['tenant_owner']));
    const first = await screen.findByRole('tab', { name: 'Status' });
    first.focus();
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Providers' }));
    const alpha = await screen.findByRole('checkbox', { name: 'alpha' });
    // Only providers the country permits can be chosen.
    expect(screen.queryByRole('checkbox', { name: 'gamma' })).toBeNull();
    await user.click(alpha);
    await user.type(screen.getByRole('textbox', { name: /Reason/ }), 'Board decision on providers');
    await user.click(screen.getByRole('button', { name: 'Save the choice' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'PUT' && c.path === '/ai/provider-choice')?.body).toEqual({ providers: ['beta'], reason: 'Board decision on providers' }));
  });

  it('shows a used-up hard budget; a content creator cannot change it', async () => {
    renderApp('/ai', aiRoutes(['content_creator']));
    await userEvent.click(await screen.findByRole('tab', { name: 'Budgets' }));
    const table = await screen.findByRole('table', { name: 'AI budgets' });
    expect(within(table).getByText('Budget used up')).toBeTruthy();
    expect(within(table).getByText('Stop new AI work (hard)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save the budget' })).toBeNull();
  });

  it('a manager approves another person\'s document, never their own', async () => {
    const user = userEvent.setup();
    const r = renderApp('/ai', aiRoutes(['editorial_manager']));
    await user.click(await screen.findByRole('tab', { name: 'Your documents' }));
    const table = await screen.findByRole('table', { name: 'Your documents for AI' });
    await user.click(within(table).getByRole('button', { name: 'Approve' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByRole('textbox'), 'Matches our style guide');
    await user.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST' && c.path.endsWith('/decision'))?.body).toEqual({ decision: 'approved', reason: 'Matches our style guide' }));
  });

  it('is laid out right to left in Arabic, with no serious axe violations', async () => {
    savePreferences('idp|ama', { language: 'ar' });
    renderApp('/ai', aiRoutes(['tenant_owner']));
    expect(await screen.findByRole('heading', { level: 1, name: 'الذكاء الاصطناعي والشفافية' })).toBeTruthy();
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('rtl'));
    expect(await screen.findByText('الذكاء الاصطناعي يعمل لمؤسستك.')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});

describe('the content studio\'s AI drafts', () => {
  const running = { id: TASK, workspace_id: WS, task_type: 'content_draft', agent_code: 'content', asset_id: CONTENT, status: 'executing', created_at: '2026-12-24T10:00:00Z', output: null };
  const done = { ...running, status: 'review_required', confidence: 'medium', confidence_reason: 'One approved document supports it',
    citations: [{ kind: 'document', number: 1, title: 'House style', document_id: DOC, supports: 'The hotline' }],
    output: { title: 'Boil water notice', body: 'Boil tap water for one minute.', summary_of_changes: 'First draft', open_questions: [], cited_sources: [] } };
  const sse = (events: [string, unknown][]) => events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');

  it('streams the draft as it is written, then shows the result with its confidence and citations, and takes feedback', async () => {
    const user = userEvent.setup();
    let calls = 0;
    const r = renderApp(`/content/${CONTENT}?tab=ai`, {
      ...baseRoutes(['content_creator']),
      'GET /content/{id}': () => one(draft), 'GET /content/{id}/versions': () => list([draft.current_version]),
      'GET /global/ai-task-types': () => list([]),
      'GET /ai/tasks': () => list([running]),
      'GET /ai/tasks/{id}': () => one(calls++ < 1 ? running : done),
      'GET /ai/tasks/{id}/stream': () => ({ raw: sse([['status', { status: 'executing', streaming: true }], ['text', { delta: 'Boil tap ' }], ['text', { delta: 'water…' }]]),
        contentType: 'text/event-stream' }),
      'GET /ai/tasks/{id}/feedback': () => one([]),
      'PUT /ai/tasks/{id}/feedback': (q: { body: unknown }) => one({ id: 'f1', rating: 'up', given_by: USER, ...(q.body as object) }),
    });
    await user.click(await screen.findByRole('button', { name: 'content_draft' }));
    expect(await screen.findByText('Boil tap water…')).toBeTruthy();
    expect(r.calls.find((c) => c.path === `/ai/tasks/${TASK}/stream`)?.headers.get('accept')).toBe('text/event-stream');
    expect(await screen.findByText('Medium confidence', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByText('One approved document supports it')).toBeTruthy();
    expect(screen.getByText('Your document 1')).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: /Comment/ }), 'Clear and short');
    await user.click(screen.getByRole('button', { name: 'Helpful' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'PUT' && c.path === `/ai/tasks/${TASK}/feedback`)?.body).toEqual({ rating: 'up', comment: 'Clear and short' }));
    expect(await axeViolations()).toEqual([]);
  });

  it('falls back to asking again when the API does not stream', async () => {
    const user = userEvent.setup();
    let calls = 0;
    renderApp(`/content/${CONTENT}?tab=ai`, {
      ...baseRoutes(['content_creator']),
      'GET /content/{id}': () => one(draft), 'GET /content/{id}/versions': () => list([draft.current_version]),
      'GET /global/ai-task-types': () => list([]),
      'GET /ai/tasks': () => list([running]),
      'GET /ai/tasks/{id}': () => one(calls++ < 1 ? running : { ...done, confidence: null, confidence_reason: null, citations: [] }),
      'GET /ai/tasks/{id}/stream': () => one({ not: 'a stream' }),
      'GET /ai/tasks/{id}/feedback': () => one([]),
    });
    await user.click(await screen.findByRole('button', { name: 'content_draft' }));
    expect(await screen.findByText('Boil tap water for one minute.', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByText('Low confidence')).toBeTruthy();
    expect(screen.getByText(/No source or document is cited/)).toBeTruthy();
  });
});

describe('readSse', () => {
  it('reads events split across chunks, skips keep-alives, and ignores data that is not JSON', async () => {
    const enc = new TextEncoder();
    const parts = ['event: text\ndata: {"del', 'ta":"a"}\n\n: keep-alive\n\n', 'event: text\r\ndata: not json\r\n\r\n', 'event: done\ndata: {"status":"failed"}\n\n'];
    const body = new ReadableStream<Uint8Array>({ start(c) { for (const p of parts) c.enqueue(enc.encode(p)); c.close(); } });
    const got: unknown[] = [];
    await readSse(body, (e) => got.push(e));
    expect(got).toEqual([{ event: 'text', data: { delta: 'a' } }, { event: 'done', data: { status: 'failed' } }]);
  });
});
