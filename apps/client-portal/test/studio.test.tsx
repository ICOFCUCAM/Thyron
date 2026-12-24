import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { blockToY, readDraft } from '../src/lib/draft.js';
import { sideBySide, diffLines } from '../src/lib/diff.js';
import { savePreferences } from '../src/lib/preferences.js';
import { ACCOUNT, axeViolations, baseRoutes, CONTENT, list, one, problem, renderApp, SHA, USER, VERSION, WS, type Recorded } from './support/harness.js';

/** M21 (workstream C): the co-editor, comparison, previews, quality, media library, templates, inbox, approvals and campaigns. */

const document1 = { type: 'doc', schema: 1, blocks: [
  { id: 'h1', type: 'heading', level: 2, text: [{ type: 'text', text: 'Water supply' }] },
  { id: 'p1', type: 'paragraph', text: [{ type: 'text', text: 'Water will be off on ' }, { type: 'text', text: 'Tuesday', marks: [{ type: 'bold' }] }, { type: 'footnote_ref', ref: 'fn1' }] },
  { id: 'l1', type: 'list_item', list: 'bullet', text: [{ type: 'text', text: 'Fill containers' }] },
  { id: 'fn1', type: 'footnote', text: [{ type: 'text', text: 'Utility notice.' }] },
] };
const draft = {
  id: CONTENT, workspace_id: WS, content_type: 'public_announcement', status: 'draft', language: 'en', created_by: USER,
  created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z',
  current_version: { id: VERSION, asset_id: CONTENT, version_number: 2, title: 'Water supply notice', body: 'Water supply', document: document1, language: 'en', ai_generated: false, content_sha256: SHA, created_at: '2026-12-01T10:00:00Z' },
};
const v1 = { ...draft.current_version, id: '00000000-0000-4000-8000-0000000000f0', version_number: 1, document: undefined, body: 'Water will be off on Monday.' };

/** A shared draft state as the server would hold it, made with the same layout. */
function draftState(): string {
  const doc = new Y.Doc();
  const blocks = doc.getArray('blocks');
  for (const b of document1.blocks) blocks.push([blockToY(b as never)]);
  const u = Y.encodeStateAsUpdate(doc);
  return btoa(String.fromCharCode(...u));
}
const other = { user_id: 'u-2', display_name: 'Kofi Boateng', client_id: 'c-other', cursor: { block_id: 'p1', offset: 3 }, seen_at: '2026-12-01T10:00:00Z' };

function studioRoutes(roles: string[], extra: Record<string, (r: Recorded) => { status?: number; body?: unknown } | undefined> = {}) {
  return {
    ...baseRoutes(roles),
    'GET /content/{id}': () => one(draft),
    'GET /content/{id}/versions': () => list([draft.current_version, v1]),
    'GET /content/{id}/draft': () => one({ state: draftState(), seq: 4, presence: [other] }),
    'PUT /content/{id}/draft/presence': () => one([other]),
    'POST /content/{id}/draft/updates': () => ({ status: 201, ...one({ seq: 5 }) }),
    'GET /content/{id}/comments': () => list([{ id: 'cm-1', asset_id: CONTENT, kind: 'suggestion', body: 'Say the day', suggested_text: 'Tuesday 3 March',
      anchor: { block_id: 'p1', start: 21, end: 28, quote: 'Tuesday' }, status: 'open', author_name: 'Kofi Boateng', created_at: '2026-12-01T10:00:00Z' }]),
    ...extra,
  };
}

afterEach(() => { vi.useRealTimers(); localStorage.clear(); });

describe('co-editor', () => {
  it('opens the shared draft with who else is editing, a keyboard toolbar, and accessible blocks', async () => {
    const r = renderApp(`/content/${CONTENT}?tab=text`, studioRoutes(['content_creator']));
    await screen.findByRole('heading', { level: 1, name: 'Water supply notice' });
    // The structured version is rendered: heading, bold, footnote section.
    expect(screen.getByRole('heading', { level: 3, name: 'Water supply' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Footnotes' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Edit together' }));
    expect(await screen.findByText('Also editing: Kofi Boateng')).toBeTruthy();
    const toolbar = screen.getByRole('toolbar', { name: 'Formatting' });
    const blocks = screen.getByRole('list', { name: 'Blocks of the draft' });
    expect(within(blocks).getAllByRole('listitem').length).toBe(4);
    expect(screen.getByText('Kofi Boateng editing here')).toBeTruthy();
    // Keyboard: arrows move along the toolbar's enabled buttons.
    const paragraph = within(toolbar).getByRole('button', { name: 'Paragraph' });
    paragraph.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(within(toolbar).getByRole('button', { name: 'Heading' }));
    await userEvent.keyboard('{End}');
    expect(document.activeElement).toBe(within(toolbar).getByRole('button', { name: 'Media' }));
    // Typing in a block sends a Yjs update for the shared draft.
    const field = screen.getByRole('textbox', { name: 'Block 3: Bulleted list item' });
    await userEvent.type(field, ' and bottles');
    await waitFor(() => expect(r.calls.some((c) => c.method === 'POST' && c.path === `/content/${CONTENT}/draft/updates`)).toBe(true));
    const sent = r.calls.find((c) => c.method === 'POST' && c.path === `/content/${CONTENT}/draft/updates`)!;
    expect(sent.body).toMatchObject({ client_id: expect.stringMatching(/^c-/), update: expect.any(String) });
    // The open suggestion is listed with its quote, and blocks review until resolved.
    expect(screen.getByText('Suggested text: Tuesday 3 March')).toBeTruthy();
    expect(screen.getByText(/must be resolved before the item is sent for review/)).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('a comment someone else adds appears in the open editor without a reload', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const first = { id: 'cm-1', asset_id: CONTENT, kind: 'comment', body: 'Say the day', anchor: null, status: 'open', author_name: 'Kofi Boateng', created_at: '2026-12-01T10:00:00Z' };
    const second = { ...first, id: 'cm-2', body: 'Name the reservoir', author_name: 'Ama Mensah', created_at: '2026-12-01T10:01:00Z' };
    let reads = 0;
    renderApp(`/content/${CONTENT}?tab=text`, studioRoutes(['content_creator'], {
      'GET /content/{id}/comments': () => { reads += 1; return list(reads === 1 ? [first] : [first, second]); },
    }));
    await userEvent.click(await screen.findByRole('button', { name: 'Edit together' }));
    expect(await screen.findByText('Say the day')).toBeTruthy();
    expect(screen.queryByText('Name the reservoir')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(await screen.findByText('Name the reservoir')).toBeTruthy();
  });

  it('adds a table block and moves it; saving a version settles the draft first', async () => {
    const r = renderApp(`/content/${CONTENT}?tab=text`, studioRoutes(['content_creator'], {
      'POST /content/{id}/draft/versions': () => ({ status: 201, ...one({ ...draft.current_version, version_number: 3 }) }),
    }));
    await screen.findByRole('heading', { level: 1, name: 'Water supply notice' });
    await userEvent.click(screen.getByRole('button', { name: 'Edit together' }));
    await screen.findByRole('toolbar', { name: 'Formatting' });
    await userEvent.click(screen.getByRole('button', { name: 'Table' }));
    expect(await screen.findByRole('table', { name: 'Block 5: Table' })).toBeTruthy();
    await userEvent.type(screen.getByRole('textbox', { name: 'Row 1, column 1' }), 'Area');
    await userEvent.click(screen.getByRole('button', { name: 'Move Block 5: Table up' }));
    expect(await screen.findByText('Block moved to position 4')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save as new version' }));
    await waitFor(() => expect(r.calls.some((c) => c.method === 'POST' && c.path === `/content/${CONTENT}/draft/versions`)).toBe(true));
    const save = r.calls.find((c) => c.path === `/content/${CONTENT}/draft/versions`)!;
    expect(save.body).toMatchObject({ language: 'en', title: 'Water supply notice' });
    const lastUpdate = r.calls.map((c, i) => [c, i] as const).filter(([c]) => c.path.endsWith('/draft/updates')).pop()![1];
    expect(lastUpdate).toBeLessThan(r.calls.indexOf(save));
  });

  it('a reader sees the draft read-only (no toolbar)', async () => {
    renderApp(`/content/${CONTENT}?tab=text`, studioRoutes(['auditor']));
    await screen.findByRole('heading', { level: 1, name: 'Water supply notice' });
    expect(screen.queryByRole('button', { name: 'Edit together' })).toBeNull();
  });

  it('the draft layout reads back as the same document (client and server share it)', () => {
    const doc = new Y.Doc();
    for (const b of document1.blocks) doc.getArray('blocks').push([blockToY(b as never)]);
    expect(readDraft(doc).blocks).toEqual(document1.blocks);
  });
});

describe('version comparison', () => {
  it('side by side, the removed line next to the line that replaced it', async () => {
    expect(sideBySide(diffLines('a\nb\nc', 'a\nB\nc'))).toEqual([
      { kind: 'same', left: 'a', right: 'a' }, { kind: 'changed', left: 'b', right: 'B' }, { kind: 'same', left: 'c', right: 'c' }]);
    renderApp(`/content/${CONTENT}?tab=versions`, studioRoutes(['content_creator']));
    await screen.findByRole('heading', { level: 1, name: 'Water supply notice' });
    const table = await screen.findByRole('table', { name: 'Compare versions' });
    expect(within(table).getByRole('columnheader', { name: 'Version 1' })).toBeTruthy();
    expect(within(table).getAllByText(/Removed/).length).toBeGreaterThan(0);
    expect(within(table).getByText(/Fill containers/)).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});

describe('previews and quality', () => {
  it('previews on each connected account, on a phone and on a desktop', async () => {
    renderApp(`/content/${CONTENT}?tab=previews`, studioRoutes(['content_creator'], {
      'GET /content/{id}/previews': () => one({ version_id: VERSION, previews: [{ account_id: ACCOUNT, platform_code: 'x', display_name: 'Ministry', text: 'Water supply…', title: null,
        counted_characters: 300, max_characters: 280, facts_verified: true, media: [], devices: [{ device: 'phone', visible_text: 'Water supply', folded: true }, { device: 'desktop', visible_text: 'Water supply notice', folded: false }],
        problems: [{ code: 'too_long', blocking: true, detail: '300 > 280' }] }] }),
    }));
    expect(await screen.findByText('Too long for the platform')).toBeTruthy();
    expect(screen.getByText('300 of 280 characters')).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'Desktop' }));
    expect(screen.getByText('Water supply notice', { selector: 'p' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('style check findings, and claims without a source', async () => {
    const r = renderApp(`/content/${CONTENT}?tab=quality`, studioRoutes(['content_creator'], {
      'GET /content/{id}/style-checks': () => list([{ id: 'sc-1', version_id: VERSION, error_count: 1, warning_count: 0, metrics: { words: 12, words_per_sentence: 6, lix: 30 },
        issues: [{ rule: 'avoid', severity: 'error', block_id: 'p1', quote: 'utilize', instead: 'use', detail: 'Avoid "utilize"' }], created_at: '2026-12-01T10:00:00Z' }]),
      'POST /content/{id}/style-checks': () => ({ status: 201, ...one({ id: 'sc-2' }) }),
      'GET /content/{id}/claims': () => one({ version_id: VERSION, claims: [{ claim_id: 'claim-1', text: '40% of homes', sources: [] }] }),
    }));
    expect(await screen.findByText('Term to avoid')).toBeTruthy();
    expect(screen.getByText('No source')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Check now' }));
    await waitFor(() => expect(r.calls.some((c) => c.method === 'POST' && c.path.endsWith('/style-checks'))).toBe(true));
    expect(await axeViolations()).toEqual([]);
  });
});

describe('media library', () => {
  it('refuses an upload without the required details, then uploads with rights and alternative text', async () => {
    const r = renderApp('/media', {
      ...baseRoutes(['content_creator']),
      'GET /media': () => list([{ id: 'm-1', workspace_id: WS, media_type: 'image', title: 'Reservoir', alt_text: 'The reservoir at dawn', tags: ['water'], rights_holder: 'Ministry',
        licence: 'Own work', rights_expired: false, status: 'ready', renditions: [{}, {}], created_at: '2026-12-01T10:00:00Z' }]),
      'GET /media/{id}/file': () => ({ status: 404, body: undefined }),
      'POST /media': () => ({ status: 201, ...one({ id: 'm-2', status: 'processing' }) }),
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Media library' })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Media of the workspace' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Upload' }));
    expect(await screen.findAllByText('Choose a file.')).not.toHaveLength(0);
    expect(r.calls.some((c) => c.method === 'POST' && c.path === '/media')).toBe(false);
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'r.png', { type: 'image/png' });
    await userEvent.upload(screen.getByLabelText('File'), file);
    await userEvent.type(screen.getByLabelText(/^Title/), 'Pipes');
    await userEvent.click(screen.getByRole('button', { name: 'Upload' }));
    expect(await screen.findAllByText('Alternative text is required.')).not.toHaveLength(0);
    await userEvent.type(screen.getByLabelText(/^Alternative text/), 'New pipes being laid');
    await userEvent.type(screen.getByLabelText(/^Rights holder/), 'Ministry');
    await userEvent.type(screen.getByLabelText(/^Licence/), 'Own work');
    await userEvent.click(screen.getByRole('button', { name: 'Upload' }));
    await waitFor(() => expect(r.calls.some((c) => c.method === 'POST' && c.path === '/media')).toBe(true));
    const post = r.calls.find((c) => c.method === 'POST' && c.path === '/media')!;
    expect(Object.fromEntries(post.query)).toMatchObject({ workspace_id: WS, title: 'Pipes', alt_text: 'New pipes being laid', rights_holder: 'Ministry', licence: 'Own work' });
    expect(await axeViolations()).toEqual([]);
  });
});

describe('templates and crisis kit', () => {
  it('lists holding statements by scenario; the author cannot approve their own', async () => {
    renderApp('/templates', {
      ...baseRoutes(['editorial_manager']),
      'GET /content-templates': () => list([
        { id: 't-1', workspace_id: WS, kind: 'holding_statement', name: 'Outage', scenario: 'service outage', language: 'en', status: 'draft', created_by: USER, document: document1, created_at: '2026-12-01T10:00:00Z' },
        { id: 't-2', workspace_id: WS, kind: 'holding_statement', name: 'Flood', scenario: 'flood', language: 'en', status: 'draft', created_by: 'u-2', document: document1, created_at: '2026-12-01T10:00:00Z' },
      ]),
    });
    expect(await screen.findByRole('heading', { level: 2, name: 'Outage' })).toBeTruthy();
    expect(screen.getByText('Scenario: service outage')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
    expect(await axeViolations()).toEqual([]);
  });
});

describe('social inbox', () => {
  it('own accounts only; assigning sets the assignee and status; dismissing needs a reason', async () => {
    const r = renderApp('/inbox', {
      ...baseRoutes(['publishing_operator']),
      'GET /inbox/summary': () => one({ by_status: { new: 1 }, assigned_to_me: 0 }),
      'GET /inbox': () => list([{ id: 'i-1', account_id: ACCOUNT, platform_code: 'x', account_name: 'Ministry', kind: 'mention', text: 'When is water back?', author_handle: '@resident',
        received_at: '2026-12-01T10:00:00Z', status: 'new', assigned_to: null }]),
      'PATCH /inbox/{id}': () => one({ id: 'i-1', status: 'assigned' }),
    });
    expect(await screen.findByText('When is water back?')).toBeTruthy();
    expect(screen.getByText(/No one else is monitored/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Dismiss' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.selectOptions(screen.getByLabelText('Assign to'), USER);
    await waitFor(() => expect(r.calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(r.calls.find((c) => c.method === 'PATCH')!.body).toEqual({ assigned_to: USER, status: 'assigned' });
    expect(await axeViolations()).toEqual([]);
  });
});

describe('approvals on a phone', () => {
  it('a decision names the exact version; the API asking for a step-up shows the confirm-it-is-you page', async () => {
    const r = renderApp('/approvals', {
      ...baseRoutes(['editorial_manager']),
      'GET /approvals/pending': () => list([{ review_request_id: 'rr-1', asset_id: CONTENT, version_id: VERSION, version_number: 2, title: 'Water supply notice', excerpt: 'Water will be off',
        content_sha256: SHA, requested_by_name: 'Kofi Boateng', media: 1, unverified_sources: 0, ai_generated: false, created_at: '2026-12-01T10:00:00Z' }]),
      'POST /content/{id}/approvals': () => problem(401, 'auth.mfa_required'),
    });
    expect(await screen.findByRole('heading', { level: 2, name: 'Water supply notice' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    await userEvent.click(screen.getByRole('radio', { name: /Approve/ }));
    await userEvent.click(screen.getByRole('button', { name: /Record/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Confirm it is you' })).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST')!.body).toMatchObject({ version_id: VERSION, version_sha256: SHA, decision: 'approved' });
  });
});

describe('campaign planner and report', () => {
  it('report asks for the member’s time zone; best time is explained or declined from the account’s own data', async () => {
    const r = renderApp('/publishing/campaigns/00000000-0000-4000-8000-00000000ca01', {
      ...baseRoutes(['editorial_manager', 'analyst']),
      'GET /publishing/campaigns/{id}': () => one({ id: 'ca-1', workspace_id: WS, name: 'Water week', objective: 'Inform residents', plan: { objectives: [{ text: 'Reach residents', metric: 'reach', target: 1000 }], audiences: [{ name: 'Residents of the east district' }], status: 'active' }, content: [] }),
      'GET /publishing/campaigns/{id}/report': () => one({ totals: { reach: 500 }, series: [{ metric: 'reach', points: [{ day: '2026-12-01', value: 500 }] }], posts_by_platform: [{ platform_code: 'x', posts: 2 }],
        objectives: [{ text: 'Reach residents', metric: 'reach', target: 1000, measured: 500, progress: 0.5 }, { text: 'Engage', metric: 'engagements', measured: null, progress: null }] }),
      'GET /accounts': () => list([{ id: ACCOUNT, account_name: 'Ministry', platform_code: 'x' }]),
      'GET /analytics/best-times': () => one({ account_id: ACCOUNT, time_zone: 'Africa/Accra', days: 180, posts: 4, measured_posts: 4, overall_median_engagements: 10, enough_data: false, min_posts_per_slot: 3, best: [], slots: [{ weekday: 2, hour: 9, posts: 2, median_engagements: 12 }] }),
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Water week' })).toBeTruthy();
    expect(await screen.findByText('Not reported')).toBeTruthy();
    // The session's zone (the browser's here); THYRON assumes none.
    expect(r.calls.find((c) => c.path.endsWith('/report'))!.query.get('time_zone')).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    await userEvent.selectOptions(screen.getByLabelText('Account'), ACCOUNT);
    expect(await screen.findByText(/Not enough data: 4 measured posts/)).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});

describe('right to left', () => {
  it('the co-editor in Arabic: dir rtl, translated toolbar, arrows reversed', async () => {
    savePreferences('idp|ama', { language: 'ar' });
    renderApp(`/content/${CONTENT}?tab=text`, studioRoutes(['content_creator']));
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('rtl'));
    await userEvent.click(await screen.findByRole('button', { name: 'التحرير المشترك' }));
    const toolbar = await screen.findByRole('toolbar', { name: 'التنسيق' });
    const first = within(toolbar).getByRole('button', { name: 'فقرة' });
    first.focus();
    await userEvent.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(within(toolbar).getByRole('button', { name: 'عنوان' }));
    await act(async () => { await Promise.resolve(); });
    expect(await axeViolations()).toEqual([]);
  });
});
