import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, baseRoutes, CONTENT, list, me, one, problem, renderApp, SHA, USER, VERSION, WS } from './support/harness.js';

// Milestone M18 F: the intelligence workspace (specification 19), invitation
// acceptance and source verification. Fixture ids and names only.
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const AUTH = '00000000-0000-4000-8000-000000000a71';
const SOURCE = '00000000-0000-4000-8000-000000000501';
const REGISTRY = '00000000-0000-4000-8000-000000000601';
const TASK = '00000000-0000-4000-8000-000000000701';
const ALERT = '00000000-0000-4000-8000-000000000801';
const INDICATOR = '00000000-0000-4000-8000-000000000901';
const CASE = '00000000-0000-4000-8000-000000000c01';
const FINDING = '00000000-0000-4000-8000-000000000f01';
const EVIDENCE = '00000000-0000-4000-8000-000000000e01';
const OBS = '00000000-0000-4000-8000-000000000b01';
const ts = '2026-12-01T10:00:00Z';
const entitlements = (...codes: string[]) => () => list(codes.map((m) => ({ module_code: m, enabled: true, workspace_id: null })));

const authorisation = (extra: Record<string, unknown> = {}) => ({
  id: AUTH, workspace_id: WS, reference: 'AUTH-2027-01', legal_basis: 'Statute 12', issuing_authority: 'High Court', purpose: 'Phishing against the ministry',
  permitted_modules: ['psi', 'threat_detection'], permits_individuals: false, subject_scope: 'Look-alike domains', valid_from: '2026-11-01', valid_until: '2027-06-30',
  status: 'pending', recorded_by: OTHER, verified_by: null, document_ref: 'records://court/1', created_at: ts, ...extra,
});
const alert = (extra: Record<string, unknown> = {}) => ({
  id: ALERT, workspace_id: WS, module_code: 'threat_detection', severity: 'high', title: 'TDR-01: Poisoned water narrative', generated_by: 'rule', rule_code: 'TDR-01',
  indicator_id: INDICATOR, observation_id: OBS, status: 'open', created_at: ts, escalated_incident_id: null, escalated_case_id: null, ...extra,
});
const indicator = { id: INDICATOR, workspace_id: WS, indicator_type: 'phishing_domain', value: 'ministry-water.example', confidence: 80, status: 'active', origin: 'rule',
  sightings: 3, first_seen: ts, last_seen: ts, open_alerts: 1, rule_id: 'r-1', updated_at: ts };
const theCase = (extra: Record<string, unknown> = {}) => ({
  id: CASE, workspace_id: WS, case_number: 'C-1', case_type: 'threat_assessment', title: 'Look-alike domains', classification: 'restricted', authorisation_id: null,
  lead_investigator: USER, status: 'open', opened_at: ts, my_access: 'lead', ...extra,
});

afterEach(() => { vi.restoreAllMocks(); });

describe('intelligence navigation', () => {
  it('opens for intelligence roles only, and shows each part to the roles that work in it', async () => {
    renderApp('/intelligence', baseRoutes(['analyst']));
    const main = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(main).getByRole('link', { name: 'Intelligence' })).toBeTruthy();
    const sub = await screen.findByRole('navigation', { name: 'Intelligence workspace' });
    for (const n of ['Alerts', 'Threat board', 'Observations', 'Cases', 'Sources']) expect(within(sub).getByRole('link', { name: n })).toBeTruthy();
    // An analyst does not record authorisations, nor see the oversight view.
    for (const n of ['Legal authorisations', 'Oversight', 'Collection tasks']) expect(within(sub).queryByRole('link', { name: n })).toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  it('is not offered to a content creator', async () => {
    renderApp('/', baseRoutes(['content_creator']));
    const main = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(main).queryByRole('link', { name: 'Intelligence' })).toBeNull();
  });
});

describe('legal authorisations', () => {
  it('an officer records one as pending; the officer who recorded it cannot verify it', async () => {
    const r = renderApp('/intelligence/authorisations', {
      ...baseRoutes(['authorisation_officer']),
      'GET /intelligence/legal-authorisations': () => list([authorisation({ recorded_by: USER })]),
      'POST /intelligence/legal-authorisations': () => ({ status: 201, ...one(authorisation()) }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Record authorisation' }));
    await userEvent.click(screen.getAllByRole('button', { name: 'Record authorisation' }).at(-1)!);
    expect(await screen.findAllByText('Choose at least one module.')).not.toHaveLength(0);
    await userEvent.type(screen.getByLabelText(/^Reference/), 'AUTH-2027-02');
    await userEvent.type(screen.getByLabelText(/^Legal basis/), 'Statute 12');
    await userEvent.type(screen.getByLabelText(/^Issuing authority/), 'High Court');
    await userEvent.type(screen.getByLabelText(/^Purpose/), 'Phishing against the ministry');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Digital threat detection' }));
    await userEvent.type(screen.getByLabelText(/^Subject scope/), 'Look-alike domains');
    await userEvent.type(screen.getByLabelText(/^Valid from/), '2026-12-01');
    await userEvent.type(screen.getByLabelText(/^Valid until/), '2027-06-30');
    await userEvent.type(screen.getByLabelText(/^Document reference/), 'records://court/2');
    await userEvent.click(screen.getAllByRole('button', { name: 'Record authorisation' }).at(-1)!);
    expect(await screen.findByText('Authorisation recorded; it awaits verification.')).toBeTruthy();
    const post = r.calls.find((c) => c.method === 'POST')!;
    expect(post.body).toMatchObject({ workspace_id: WS, reference: 'AUTH-2027-02', permitted_modules: ['threat_detection'], permits_individuals: false,
      valid_from: '2026-12-01', valid_until: '2027-06-30' });
    await userEvent.click(screen.getByRole('button', { name: 'AUTH-2027-01' }));
    expect(await screen.findByText('You recorded this authorisation: another officer must verify it.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Verify and activate' })).toBeNull();
  });

  it('a second officer verifies it against its document', async () => {
    const r = renderApp('/intelligence/authorisations', {
      ...baseRoutes(['authorisation_officer']),
      'GET /intelligence/legal-authorisations': () => list([authorisation()]),
      'POST /intelligence/legal-authorisations/{id}/verification': () => one(authorisation({ status: 'active', verified_by: USER })),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'AUTH-2027-01' }));
    await userEvent.type(screen.getByLabelText(/^Verification note/), 'Checked the signed order');
    await userEvent.click(screen.getByRole('button', { name: 'Verify and activate' }));
    expect(await screen.findByText('Authorisation verified and active.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST')!.body).toEqual({ decision: 'activate', note: 'Checked the signed order' });
    expect(await axeViolations()).toEqual([]);
  });
});

describe('sources', () => {
  it('an administrator links a source to an approved registry entry and switches collection on, with a reason', async () => {
    const r = renderApp('/intelligence/sources', {
      ...baseRoutes(['client_admin']),
      'GET /commercial/entitlements': entitlements('psi'),
      'GET /intelligence/sources': () => list([{ id: SOURCE, workspace_id: WS, source_type: 'news_media', name: 'Testland News', access_terms: 'Licensed', reliability: 'B',
        status: 'active', public_source_id: null, collection_enabled: false }]),
      'GET /intelligence/public-sources': () => list([{ id: REGISTRY, code: 'testland-news', name: 'Testland News feed', publisher: 'Testland News Ltd', source_type: 'news_media',
        collector_type: 'rss', status: 'approved' }]),
      'PUT /intelligence/sources/{id}/collector': () => one({ id: SOURCE, collection_enabled: true }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Testland News' }));
    await userEvent.selectOptions(await screen.findByLabelText(/^Registry entry/), REGISTRY);
    await userEvent.type(screen.getByLabelText(/^Reason/), 'Approved for the water rumours task');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Collection switched on.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'PUT')!.body).toEqual({ public_source_id: REGISTRY, enabled: true, reason: 'Approved for the water rumours task' });
  });
});

describe('collection tasks', () => {
  it('shows the API\'s refusal when activation finds no valid authorisation', async () => {
    renderApp('/intelligence/tasks', {
      ...baseRoutes(['case_investigator']),
      'GET /intelligence/collection-tasks': () => list([{ id: TASK, workspace_id: WS, module_code: 'crime_intel', purpose: 'Fraud ring', targets_individuals: false,
        starts_at: ts, ends_at: '2027-01-01T00:00:00Z', status: 'draft' }]),
      'POST /intelligence/collection-tasks/{id}/activation': () => problem(403, 'intelligence.authorisation_required', { detail: 'No active authorisation covers this task.' }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Activate' }));
    expect(await screen.findByText('The task was not activated')).toBeTruthy();
    expect(screen.getByText('intelligence.authorisation_required')).toBeTruthy();
  });
});

describe('alerts', () => {
  it('an analyst dismisses an alert as a false positive, with a note', async () => {
    const r = renderApp('/intelligence/alerts', {
      ...baseRoutes(['analyst']),
      'GET /intelligence/alerts': () => list([alert()]),
      'PATCH /intelligence/alerts/{id}': () => one(alert({ status: 'dismissed' })),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
    const dialog = await screen.findByRole('dialog', { name: 'Dismiss the alert' });
    await userEvent.type(within(dialog).getByLabelText(/^Note/), 'A cooking blog, not a narrative');
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'It is a false positive' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Dismiss' }));
    expect(await screen.findByText('Alert dismissed.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'PATCH')!.body).toEqual({ status: 'dismissed', note: 'A cooking blog, not a narrative', false_positive: true });
    // An analyst escalates with a note only: declaring an incident is the coordinator's.
    await userEvent.click(screen.getByRole('button', { name: 'Escalate' }));
    const esc = await screen.findByRole('dialog', { name: 'Escalate the alert' });
    expect(within(esc).queryByRole('radio', { name: 'A new incident' })).toBeNull();
    expect(within(esc).getByRole('radio', { name: 'Mark escalated only (with a note)' })).toBeTruthy();
  });

  it('an incident coordinator escalates an alert to a new incident they command', async () => {
    const r = renderApp('/intelligence/alerts', {
      ...baseRoutes(['incident_coordinator']),
      'GET /intelligence/alerts': () => list([alert()]),
      'POST /intelligence/alerts/{id}/escalation': () => one(alert({ status: 'escalated', escalated_incident_id: 'inc-1' })),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Escalate' }));
    const esc = await screen.findByRole('dialog', { name: 'Escalate the alert' });
    await userEvent.type(within(esc).getByLabelText(/^Number/), 'INC-9');
    await userEvent.type(within(esc).getByLabelText(/^Note/), 'Phishing site impersonating the ministry');
    await userEvent.click(within(esc).getByRole('button', { name: 'Escalate' }));
    expect(await screen.findByText('Alert escalated.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST')!.body).toEqual({ note: 'Phishing site impersonating the ministry',
      incident: { incident_number: 'INC-9', title: 'TDR-01: Poisoned water narrative', severity: 'SEV2', category: 'disinformation', commander_id: USER } });
  });
});

describe('threat board', () => {
  it('lists indicators, drafts a rule and downloads the STIX bundle under the TLP chosen', async () => {
    const created = vi.fn(() => 'blob:stix');
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const r = renderApp('/intelligence/threats', {
      ...baseRoutes(['analyst']),
      'GET /intelligence/threat-indicators': () => list([indicator]),
      'GET /intelligence/threat-rules': () => list([]),
      'POST /intelligence/threat-rules': () => ({ status: 201, ...one({ id: 'r-2', rule_code: 'TDR-02', status: 'draft' }) }),
      'GET /intelligence/threat-indicators/stix': () => one({ format: 'stix-2.1', tlp: 'green', exported: 1, not_observable: 2, bundle: { type: 'bundle', id: 'bundle--x', objects: [] } }),
    });
    expect(await screen.findByRole('link', { name: 'ministry-water.example' })).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'TLP:GREEN · the community' }));
    await userEvent.click(screen.getByRole('button', { name: 'Download bundle' }));
    expect(await screen.findByText('1 indicators exported; 2 not observable, left out.')).toBeTruthy();
    expect(r.calls.find((c) => c.path === '/intelligence/threat-indicators/stix')!.query.get('tlp')).toBe('green');
    expect(created).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Draft rule' }));
    await userEvent.type(screen.getByLabelText(/^Code/), 'tdr-02');
    await userEvent.type(screen.getByLabelText(/^Name/), 'Fake refund sites');
    await userEvent.selectOptions(screen.getByLabelText(/^Type/, { selector: '#cp-rule-type' }), 'phishing_domain');
    await userEvent.type(screen.getByLabelText(/^Words or phrases/), 'refund now, claim your grant');
    await userEvent.clear(screen.getByLabelText(/^Sightings that raise an alert/));
    await userEvent.type(screen.getByLabelText(/^Sightings that raise an alert/), '3');
    await userEvent.click(screen.getAllByRole('button', { name: 'Draft rule' }).at(-1)!);
    expect(await screen.findByText('Rule drafted; activate it to apply it.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST')!.body).toMatchObject({ workspace_id: WS, rule_code: 'TDR-02', match_kind: 'keywords',
      keywords: ['refund now', 'claim your grant'], min_sightings: 3, window_minutes: 1440, severity: 'medium', indicator_type: 'phishing_domain' });
  });

  it('a false positive needs a reason, and says it is final', async () => {
    const r = renderApp(`/intelligence/threats/${INDICATOR}`, {
      ...baseRoutes(['analyst']),
      'GET /intelligence/threat-indicators/{id}': () => one({ ...indicator, recent_sightings: [{ id: 's-1', rule_id: 'r-1', rule_code: 'TDR-01', observation_id: null, seen_at: ts }],
        alerts: [{ id: ALERT, severity: 'high', title: 'TDR-01 alert', status: 'open', created_at: ts }] }),
      'PATCH /intelligence/threat-indicators/{id}': () => one({ ...indicator, status: 'false_positive' }),
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'ministry-water.example' })).toBeTruthy();
    expect(screen.getByText('(observation removed by retention)')).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText(/^Status/, { selector: 'select' }), 'false_positive');
    expect(screen.getByText('A false positive stays one: it is never sighted or alerted on again.')).toBeTruthy();
    await userEvent.type(screen.getByLabelText(/^Reason/), 'Our own campaign domain');
    await userEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(await screen.findByText('Indicator updated.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'PATCH')!.body).toEqual({ status: 'false_positive', reason: 'Our own campaign domain' });
    expect(await axeViolations()).toEqual([]);
  });
});

describe('observations', () => {
  it('withholds the summary of personal data in the list and reads it only through the audited drill-down', async () => {
    const r = renderApp('/intelligence/observations', {
      ...baseRoutes(['analyst']),
      'GET /intelligence/observations/summary': () => one({ total: 2, with_personal_data: 1, by_day: [{ day: '2026-12-01', count: 2 }], by_language: { en: 2 }, by_credibility: { 2: 2 } }),
      'GET /intelligence/observations': () => list([
        { id: OBS, workspace_id: WS, source_id: SOURCE, source_name: 'Testland News', observed_at: ts, language: 'en', credibility: 2, contains_personal_data: true, summary: null, retention_until: '2027-03-01' },
      ]),
      'GET /intelligence/observations/{id}': () => one({ id: OBS, workspace_id: WS, source_id: SOURCE, source_name: 'Testland News', observed_at: ts, contains_personal_data: true,
        summary: 'Contact person at the ministry', retention_until: '2027-03-01', content_sha256: SHA }),
    });
    expect(await screen.findByText('Personal data: withheld')).toBeTruthy();
    expect(screen.getByText('Reading an item is recorded in the audit log with your name.')).toBeTruthy();
    expect(r.calls.some((c) => /\/observations\/[0-9a-f-]{36}$/.test(c.path))).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Read' }));
    expect(await screen.findByText('Contact person at the ministry')).toBeTruthy();
  });
});

describe('cases', () => {
  it('the author of a consequential finding waits for a second person; another investigator releases it', async () => {
    const finding = { id: FINDING, case_id: CASE, statement: 'The domains are run by one actor', confidence: 'moderate', consequential: true, ai_assisted: false,
      status: 'pending_review', created_by: USER, created_at: ts };
    const routes = (author: string) => ({
      ...baseRoutes(['case_investigator']),
      'GET /intelligence/cases/{id}': () => one(theCase()),
      'GET /intelligence/cases/{id}/findings': () => list([{ ...finding, created_by: author }]),
      'POST /intelligence/findings/{id}/review': () => one({ ...finding, status: 'released' }),
    });
    const first = renderApp(`/intelligence/cases/${CASE}`, routes(USER));
    expect(await screen.findByText('Awaits a second person')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Release' })).toBeNull();
    first.unmount();
    const r = renderApp(`/intelligence/cases/${CASE}`, routes(OTHER));
    await userEvent.click(await screen.findByRole('button', { name: 'Release' }));
    expect(await screen.findByText('Finding released.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST')!.body).toEqual({ decision: 'release' });
  });

  it('a custodian uploads evidence as bytes, registers it with the SHA-256 computed in the browser, and verifies its chain', async () => {
    const bytes = new TextEncoder().encode('evidence bytes');
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
    const item = { id: EVIDENCE, case_id: CASE, evidence_number: 'EV-1', description: 'Capture of the site', storage_ref: 'worm://x', sha256: digest, size_bytes: '14',
      acquired_at: ts, acquired_by: USER, acquisition_method: 'Forensic capture' };
    const r = renderApp(`/intelligence/cases/${CASE}`, {
      ...baseRoutes(['evidence_custodian']),
      'GET /commercial/entitlements': entitlements('evidence'),
      'GET /intelligence/cases/{id}': () => one(theCase({ my_access: 'contribute' })),
      'GET /intelligence/cases/{id}/evidence': () => list([item]),
      'POST /intelligence/cases/{id}/evidence-uploads': () => ({ status: 201, ...one({ upload_ref: 'worm://x', sha256: digest, size_bytes: 14, version_id: null, retain_until: null, legal_hold: false }) }),
      'POST /intelligence/cases/{id}/evidence': () => ({ status: 201, ...one(item) }),
      'GET /intelligence/evidence/{id}/custody-events': () => one([{ seq: 1, evidence_id: EVIDENCE, action: 'registered', actor_id: USER, observed_sha256: digest, reason: 'Registered',
        occurred_at: ts, prev_hash: '0'.repeat(64), row_hash: SHA }]),
      'POST /intelligence/evidence/{id}/verification': () => one({ intact: true, first_broken_seq: null, events: 1, object_intact: true, verified_at: ts }),
    });
    await userEvent.click(await screen.findByRole('tab', { name: 'Evidence' }));
    await userEvent.upload(await screen.findByLabelText('File'), new File([bytes], 'capture.bin'));
    await userEvent.type(screen.getByLabelText(/^Evidence number/), 'EV-1');
    await userEvent.type(screen.getByLabelText(/^Description/), 'Capture of the site');
    await userEvent.type(screen.getByLabelText(/^Acquisition method/), 'Forensic capture');
    await userEvent.type(screen.getByLabelText(/^Acquired/), '2026-12-01T10:00');
    await userEvent.click(screen.getByRole('button', { name: 'Upload and register' }));
    expect(await screen.findByText('Evidence registered; its custody chain has begun.')).toBeTruthy();
    const upload = r.calls.find((c) => c.path.endsWith('/evidence-uploads'))!;
    expect(upload.headers.get('content-type')).toBe('application/octet-stream');
    expect(r.calls.find((c) => c.method === 'POST' && c.path.endsWith('/evidence'))!.body).toMatchObject({ evidence_number: 'EV-1', upload_ref: 'worm://x', sha256: digest,
      acquisition_method: 'Forensic capture' });
    await userEvent.click(screen.getByRole('button', { name: 'EV-1' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Verify chain and stored object' }));
    expect(await screen.findByText('Intact: 1 event, object unchanged')).toBeTruthy();
  });
});

describe('oversight', () => {
  it('an auditor reads authorisations, tasks, volumes and rules, and can change nothing', async () => {
    renderApp('/intelligence/oversight', {
      ...baseRoutes(['auditor']),
      'GET /intelligence/legal-authorisations': () => list([authorisation({ status: 'active', verified_by: USER })]),
      'GET /intelligence/collection-tasks': () => list([{ id: TASK, workspace_id: WS, module_code: 'psi', purpose: 'Water rumours', targets_individuals: false, authorisation_id: AUTH,
        starts_at: ts, ends_at: '2027-01-01T00:00:00Z', status: 'active' }]),
      'GET /intelligence/observations/summary': () => one({ total: 5, with_personal_data: 0, by_day: [], by_language: {}, by_credibility: {} }),
      'GET /intelligence/threat-rules': () => list([{ id: 'r-1', rule_code: 'TDR-01', name: 'Poisoned water narrative', status: 'active', activated_at: ts }]),
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Oversight' })).toBeTruthy();
    expect(await screen.findByText('Water rumours')).toBeTruthy();
    expect(screen.getAllByText('AUTH-2027-01').length).toBeGreaterThan(0);
    expect(await screen.findByText('Poisoned water narrative')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Audit log and chain verification' })).toBeTruthy();
    const main = screen.getByRole('main');
    expect(within(main).queryAllByRole('button')).toEqual([]);
    expect(await axeViolations()).toEqual([]);
  });
});

describe('invitation acceptance (POST /invitations/accept)', () => {
  it('a signed-in person who is not a member yet joins with the invitation code, then reaches the dashboard', async () => {
    let member = false;
    const token = 'A'.repeat(43);
    const r = renderApp(`/?invitation=${token}`, {
      ...baseRoutes(['content_creator']),
      'GET /identity/me': () => (member ? one(me(['content_creator'])) : problem(403, 'identity.not_provisioned')),
      'POST /invitations/accept': () => { member = true; return one({ id: 'm-1', user_id: USER, workspace_id: WS, role_code: 'content_creator', status: 'active' }); },
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'You are not a member of an organisation yet' })).toBeTruthy();
    const field = screen.getByLabelText(/^Invitation code/) as HTMLInputElement;
    expect(field.value).toBe(token);
    expect(await axeViolations()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(document.querySelector('[data-synthetic="dashboard-ready"]')).not.toBeNull());
    expect(r.calls.find((c) => c.method === 'POST')!.body).toEqual({ token });
    expect(r.calls.find((c) => c.method === 'POST')!.headers.get('x-workspace-id')).toBeNull();
    expect(window.location.search).toBe('');
  });

  it('a malformed code is refused before any request; an expired invitation is explained', async () => {
    const r = renderApp('/', {
      ...baseRoutes([]),
      'GET /identity/me': () => problem(403, 'identity.not_provisioned'),
      'POST /invitations/accept': () => problem(409, 'identity.invitation_expired', { detail: 'Ask for a new invitation.' }),
    });
    await userEvent.type(await screen.findByLabelText(/^Invitation code/), 'too-short');
    await userEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(await screen.findAllByText('This is not an invitation code: check that you copied all of it.')).not.toHaveLength(0);
    expect(r.calls.some((c) => c.method === 'POST')).toBe(false);
    await userEvent.clear(screen.getByLabelText(/^Invitation code/));
    await userEvent.type(screen.getByLabelText(/^Invitation code/), 'B'.repeat(43));
    await userEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(await screen.findAllByText('identity.invitation_expired')).not.toHaveLength(0);
  });
});

describe('source verification (PATCH /content/{id}/sources/{sourceId})', () => {
  it('a reviewer verifies a cited source; disputing needs a note', async () => {
    const asset = { id: CONTENT, workspace_id: WS, content_type: 'public_announcement', status: 'in_review', language: 'en', created_by: OTHER, created_at: ts, updated_at: ts,
      current_version: { id: VERSION, asset_id: CONTENT, version_number: 1, title: 'Water supply notice', body: 'b', language: 'en', ai_generated: false, content_sha256: SHA, created_at: ts } };
    const r = renderApp(`/content/${CONTENT}?tab=sources`, {
      ...baseRoutes(['editorial_manager']),
      'GET /content/{id}': () => one(asset),
      'GET /content/{id}/versions': () => list([asset.current_version]),
      'GET /content/{id}/sources': () => list([{ id: 'src-1', version_id: VERSION, source_title: 'Utility notice', publisher: 'Water board', verification_status: 'pending', created_at: ts }]),
      'PATCH /content/{id}/sources/{sid}': () => one({ id: 'src-1', version_id: VERSION, verification_status: 'verified' }),
    });
    await userEvent.click(await screen.findByRole('button', { name: /^Verify\s*Utility notice$/ }));
    expect(await screen.findByText('Source verified.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'PATCH')!).toMatchObject({ path: `/content/${CONTENT}/sources/src-1`, body: { verification_status: 'verified' } });
    await waitFor(() => expect(r.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/sources')).length).toBeGreaterThan(1));
    await userEvent.click(await screen.findByRole('button', { name: /^Dispute\s*Utility notice$/ }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.type(within(dialog).getByRole('textbox'), 'Date does not match');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Dispute' }));
    await waitFor(() => expect(r.calls.filter((c) => c.method === 'PATCH')).toHaveLength(2));
    expect(r.calls.filter((c) => c.method === 'PATCH')[1]!.body).toEqual({ verification_status: 'disputed', note: 'Date does not match' });
  });
});
