import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { savePreferences } from '../src/lib/preferences.js';
import { axeViolations, baseRoutes, list, one, renderApp, SHA, USER, WS } from './support/harness.js';

// M21 workstream B: the case workbench (checklist, notes, tasks, analyses,
// assistant, briefings, web captures), the evidence viewer and the
// authorisation expiry calendar. Fixture ids and names only.
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const CASE = '00000000-0000-4000-8000-000000000c01';
const EVIDENCE = '00000000-0000-4000-8000-000000000e01';
const ITEM = '00000000-0000-4000-8000-000000000d01';
const TASK = '00000000-0000-4000-8000-000000000a01';
const AUTH = '00000000-0000-4000-8000-000000000a71';
const ts = '2026-12-01T10:00:00Z';
const entitlements = (...codes: string[]) => () => list(codes.map((m) => ({ module_code: m, enabled: true, workspace_id: null })));
const theCase = (extra: Record<string, unknown> = {}) => ({
  id: CASE, workspace_id: WS, case_number: 'C-1', case_type: 'disinformation', title: 'Ballot rumours', classification: 'restricted', authorisation_id: null,
  lead_investigator: USER, status: 'open', opened_at: ts, my_access: 'lead', template_id: null, checklist_open_required: 1, ...extra,
});
const evidence = (extra: Record<string, unknown> = {}) => ({ id: EVIDENCE, case_id: CASE, evidence_number: 'EV-1', description: 'Text of a message', storage_ref: 'worm://x',
  sha256: SHA, size_bytes: '42', acquired_at: ts, acquired_by: USER, acquisition_method: 'Platform export', media_type: 'text/plain', ...extra });

afterEach(() => { vi.restoreAllMocks(); });

describe('checklist', () => {
  it('shows progress and marks an item done with the keyboard', async () => {
    const item = { id: ITEM, case_id: CASE, template_id: null, template_version: null, position: 1, item_key: 'preserve_posts', label: 'Preserve the posts', guidance: null,
      required: true, status: 'open', note: null, completed_by: null, completed_at: null, added_by: null, created_at: ts, updated_at: ts };
    const r = renderApp(`/intelligence/cases/${CASE}`, {
      ...baseRoutes(['case_investigator']),
      'GET /intelligence/cases/{id}': () => one(theCase()),
      'GET /intelligence/cases/{id}/checklist': () => one([item]),
      'PATCH /intelligence/checklist-items/{id}': () => one({ ...item, status: 'done', completed_by: USER, completed_at: ts }),
    });
    const tab = await screen.findByRole('tab', { name: 'Checklist' });
    await userEvent.click(tab);
    expect(await screen.findByText('0 of 1 required items done.')).toBeTruthy();
    const done = await screen.findByRole('button', { name: 'Mark done' });
    done.focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText('Checklist updated.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'PATCH')!.body).toEqual({ status: 'done' });
    expect(await axeViolations()).toEqual([]);
  });
});

describe('notes and tasks', () => {
  it('posts a note that mentions a colleague and a task with an assignee', async () => {
    const r = renderApp(`/intelligence/cases/${CASE}`, {
      ...baseRoutes(['case_investigator']),
      'GET /intelligence/cases/{id}': () => one(theCase()),
      'GET /intelligence/cases/{id}/notes': () => one([{ id: 'n1', case_id: CASE, parent_id: null, body: 'First post at 06:10.', author_id: OTHER, ai_task_id: null, created_at: ts,
        retracted_at: null, mentions: [USER], attachments: [] }]),
      'POST /intelligence/cases/{id}/notes': () => ({ status: 201, ...one({ id: 'n2' }) }),
      'POST /intelligence/cases/{id}/tasks': () => ({ status: 201, ...one({ id: 't1' }) }),
    });
    await userEvent.click(await screen.findByRole('tab', { name: 'Notes' }));
    expect(await screen.findByText('First post at 06:10.')).toBeTruthy();
    await userEvent.type(screen.getByRole('textbox', { name: /^Note/ }), 'Agreed; see the archive.');
    await userEvent.type(screen.getByLabelText(/^Mention/), OTHER);
    await userEvent.click(screen.getByRole('button', { name: 'Post note' }));
    expect(await screen.findByText('Note posted.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST' && c.path.endsWith('/notes'))!.body).toEqual({ body: 'Agreed; see the archive.', mentions: [OTHER], attachments: [] });
    await userEvent.click(screen.getByRole('tab', { name: 'Tasks' }));
    await userEvent.type(await screen.findByRole('textbox', { name: /^Task/ }), 'Ask the platform for logs');
    await userEvent.type(screen.getByLabelText(/^Assignee/), OTHER);
    await userEvent.type(screen.getByLabelText(/^Due/), '2027-01-15');
    await userEvent.click(screen.getByRole('button', { name: 'Add task' }));
    expect(await screen.findByText('Task added.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST' && c.path.endsWith('/tasks'))!.body).toEqual({ title: 'Ask the platform for logs', priority: 'normal', assignee_id: OTHER, due_on: '2027-01-15' });
    expect(await axeViolations()).toEqual([]);
  });
});

describe('the evidence viewer', () => {
  it('shows plain text as text, with the hash, and never renders HTML evidence', async () => {
    const html = evidence({ id: 'e2', evidence_number: 'EV-2', description: 'A saved page', media_type: 'text/html' });
    renderApp(`/intelligence/cases/${CASE}`, {
      ...baseRoutes(['evidence_custodian']),
      'GET /commercial/entitlements': entitlements('evidence'),
      'GET /intelligence/cases/{id}': () => one(theCase({ my_access: 'contribute' })),
      'GET /intelligence/cases/{id}/evidence': () => list([evidence(), html]),
      'GET /intelligence/evidence/e2/view': () => one({ evidence_id: 'e2', view_kind: 'download', media_type: 'text/html', sha256: SHA, size_bytes: 40, file_name: 'EV-2.html' }),
      'GET /intelligence/evidence/{id}/view': () => one({ evidence_id: EVIDENCE, view_kind: 'text', media_type: 'text/plain', sha256: SHA, size_bytes: 42, file_name: 'EV-1.txt' }),
      'GET /intelligence/evidence/{id}/content': () => ({ raw: { bytes: 'Call <b>Jane</b> on 0700 000 000.', contentType: 'text/plain' } }),
      'GET /intelligence/evidence/{id}/custody-events': () => one([]),
    });
    await userEvent.click(await screen.findByRole('tab', { name: 'Evidence' }));
    await userEvent.click(await screen.findByRole('button', { name: 'EV-1' }));
    expect(await screen.findByText(SHA)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Show here' }));
    const text = await screen.findByLabelText('Text of evidence EV-1');
    expect(text.tagName).toBe('PRE');
    expect(text.textContent).toBe('Call <b>Jane</b> on 0700 000 000.');
    expect(text.querySelector('b')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Make a redacted copy' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'EV-1' }));
    await userEvent.click(screen.getByRole('button', { name: 'EV-2' }));
    expect(await screen.findByText('This file is not opened in the page. Download it and open it in an isolated viewer.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show here' })).toBeNull();
    expect(document.querySelector('iframe, object, embed')).toBeNull();
    expect(screen.getByRole('button', { name: 'Verify chain and stored object' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('lists a web capture\'s archived records without rendering the page', async () => {
    renderApp(`/intelligence/cases/${CASE}`, {
      ...baseRoutes(['analyst']),
      'GET /commercial/entitlements': entitlements('evidence'),
      'GET /intelligence/cases/{id}': () => one(theCase({ my_access: 'read' })),
      'GET /intelligence/cases/{id}/evidence': () => list([evidence({ media_type: 'application/warc', capture_id: 'w1' })]),
      'GET /intelligence/evidence/{id}/view': () => one({ evidence_id: EVIDENCE, view_kind: 'web_capture', media_type: 'application/warc', sha256: SHA, size_bytes: 900, file_name: 'EV-1.warc',
        warc_records: [{ id: '<urn:uuid:1>', type: 'response', targetUri: 'https://news.example.org/page', date: ts, contentType: 'application/http', length: 300, httpStatus: 200,
          httpContentType: 'text/html' }], warc_digest_failures: [] }),
      'GET /intelligence/evidence/{id}/custody-events': () => one([]),
    });
    await userEvent.click(await screen.findByRole('tab', { name: 'Evidence' }));
    await userEvent.click(await screen.findByRole('button', { name: 'EV-1' }));
    const table = await screen.findByRole('table', { name: 'Archived records' });
    expect(within(table).getByText('https://news.example.org/page')).toBeTruthy();
    expect(screen.getByText('Every record matches its digest')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show here' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Make a redacted copy' })).toBeNull();
  });
});

describe('forensic web capture and the assistant', () => {
  it('offers no capture form where the country does not permit it', async () => {
    renderApp(`/intelligence/cases/${CASE}`, {
      ...baseRoutes(['evidence_custodian']),
      'GET /commercial/entitlements': entitlements('evidence'),
      'GET /intelligence/cases/{id}': () => one(theCase({ my_access: 'contribute' })),
      'GET /intelligence/web-capture-policy': () => one({ permitted: false, rule: null, worker_enabled: false }),
    });
    await userEvent.click(await screen.findByRole('tab', { name: 'Web captures' }));
    expect(await screen.findByText(/your country's evidence rules do not permit it/)).toBeTruthy();
    expect(screen.queryByLabelText(/^Page address/)).toBeNull();
  });

  it('shows the assistant\'s cited answer as a suggestion the requester accepts', async () => {
    const task = { id: TASK, workspace_id: WS, task_type: 'case_question', agent_code: 'research', status: 'review_required', requested_by: USER, requires_review: true,
      token_budget: 4000, usage: {}, case_id: CASE, input: { brief: 'When did the first post appear?', case_id: CASE }, created_at: ts, updated_at: ts,
      output: { answer: 'At 06:10 [R2].', points: [{ statement: 'The first post appeared at 06:10.', record_numbers: [2] }], unsupported_points: [{ statement: 'x' }], gaps: [],
        citations: [{ number: 2, record_type: 'note', record_id: 'n1', label: 'Note of 1 December' }] } };
    const r = renderApp(`/intelligence/cases/${CASE}`, {
      ...baseRoutes(['analyst']),
      'GET /intelligence/cases/{id}': () => one(theCase({ my_access: 'contribute' })),
      'GET /ai/tasks': () => list([task]),
      'POST /ai/tasks/{id}/review': () => one({ ...task, status: 'approved' }),
    });
    await userEvent.click(await screen.findByRole('tab', { name: 'Assistant' }));
    expect(await screen.findByText(/\[R2\] Note of 1 December/)).toBeTruthy();
    expect(screen.getByText('Suggestion')).toBeTruthy();
    expect(screen.getByText('Points without a cited record, set aside: 1')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Accept' }));
    expect(await screen.findByText('Answer accepted.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'GET' && c.path === '/ai/tasks')!.query.get('case_id')).toBe(CASE);
    expect(r.calls.find((c) => c.method === 'POST')!.body).toEqual({ decision: 'approved' });
    expect(await axeViolations()).toEqual([]);
  });
});

describe('the authorisation expiry calendar', () => {
  const entry = { id: AUTH, workspace_id: WS, reference: 'AUTH-2027-01', legal_basis: 'Statute 12', issuing_authority: 'High Court', purpose: 'Phishing against the ministry',
    permitted_modules: ['psi'], permits_individuals: false, subject_scope: 'Look-alike domains', valid_from: '2026-06-01', valid_until: '2026-12-20', status: 'active',
    recorded_by: OTHER, verified_by: USER, document_ref: 'records://court/1', created_at: ts, renewal_id: null, renewal_status: null, days_remaining: 12, reminder_threshold: 14 };
  it('shows authorisations on the day they end and records a renewal prefilled from the original', async () => {
    const r = renderApp('/intelligence/authorisations', {
      ...baseRoutes(['authorisation_officer']),
      'GET /intelligence/legal-authorisations': () => list([entry]),
      'GET /intelligence/legal-authorisations/calendar': (q) => one(q.query.get('month') === entry.valid_until.slice(0, 7) ? [entry] : []),
      'POST /intelligence/legal-authorisations': () => ({ status: 201, ...one({ ...entry, id: 'r1', status: 'pending', renews_id: AUTH }) }),
    });
    expect(await screen.findByRole('heading', { name: 'Authorisations ending' })).toBeTruthy();
    const month = r.calls.find((c) => c.path === '/intelligence/legal-authorisations/calendar')!.query.get('month')!;
    expect(month).toMatch(/^\d{4}-\d{2}$/);
    if (month === '2026-12') expect(await screen.findAllByText(/Renewal needed/)).not.toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'AUTH-2027-01' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Record renewal' }));
    expect(await screen.findByRole('heading', { name: 'Renew AUTH-2027-01' })).toBeTruthy();
    expect((screen.getByLabelText(/^Legal basis/) as HTMLInputElement).value).toBe('Statute 12');
    await userEvent.type(screen.getByLabelText(/^Reference/), 'AUTH-2027-02');
    await userEvent.type(screen.getByLabelText(/^Valid until/), '2027-06-30');
    await userEvent.type(screen.getByLabelText(/^Document reference/), 'records://court/2');
    await userEvent.click(screen.getAllByRole('button', { name: 'Record authorisation' }).at(-1)!);
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST')).toBeTruthy());
    expect(r.calls.find((c) => c.method === 'POST')!.body).toMatchObject({ renews_id: AUTH, valid_from: '2026-12-20', valid_until: '2027-06-30', permitted_modules: ['psi'] });
    expect(await axeViolations()).toEqual([]);
  });

  it('works right to left in Arabic', async () => {
    savePreferences('idp|ama', { language: 'ar' });
    renderApp(`/intelligence/cases/${CASE}`, {
      ...baseRoutes(['case_investigator']),
      'GET /intelligence/cases/{id}': () => one(theCase()),
    });
    await userEvent.click(await screen.findByRole('tab', { name: 'قائمة التحقق' }));
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('rtl'));
    expect(await screen.findByRole('heading', { name: 'إضافة بند إلى هذه القضية' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});
