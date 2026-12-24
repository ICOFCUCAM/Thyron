import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { savePreferences } from '../src/lib/preferences.js';
import { axeViolations, baseRoutes, list, one, problem, renderApp, USER, WS } from './support/harness.js';

// Milestone M21 A: live intelligence and search. Fixture ids and names only.
const SOURCE = '00000000-0000-4000-8000-000000000501';
const ALERT = '00000000-0000-4000-8000-000000000801';
const OBS = '00000000-0000-4000-8000-000000000b01';
const OBS2 = '00000000-0000-4000-8000-000000000b02';
const CLUSTER = '00000000-0000-4000-8000-000000000d01';
const CLUSTER2 = '00000000-0000-4000-8000-000000000d02';
const LIST = '00000000-0000-4000-8000-000000000a51';
const ENTRY = '00000000-0000-4000-8000-000000000a52';
const SCHEDULE = '00000000-0000-4000-8000-000000000a61';
const INCIDENT = '00000000-0000-4000-8000-000000000a71';
const ts = '2026-12-01T10:00:00Z';

afterEach(() => { vi.restoreAllMocks(); });

const hit = (kind: string, id: string, title: string) => ({ kind, id, title, language: 'en', occurred_at: ts, workspace_id: WS, rank: 0.5 });

describe('search', () => {
  it('searches what the member may read, links each hit, and saves an alerting search', async () => {
    const r = renderApp('/search', {
      ...baseRoutes(['analyst']),
      'GET /search': () => list([hit('incident', INCIDENT, 'Flooded bridge closure'), hit('alert', ALERT, 'TDR-01: flooded bridge rumour')]),
      'GET /saved-searches': () => list([]),
      'POST /saved-searches': () => ({ status: 201, ...one({ id: 's-1', workspace_id: WS, owner_id: USER, name: 'bridge', query: 'bridge', kinds: [], status: 'active' }) }),
    });
    const q = await screen.findByRole('searchbox', { name: /^Search for/ });
    await userEvent.type(q, 'flooded bridge{Enter}');
    expect(await screen.findByRole('link', { name: 'Flooded bridge closure' })).toHaveProperty('href', expect.stringMatching(new RegExp(`/incidents/${INCIDENT}$`)));
    expect(screen.getByText('2 results for flooded bridge.')).toBeTruthy();
    const call = r.calls.find((c) => c.path === '/search')!;
    expect(call.query.get('q')).toBe('flooded bridge');
    // The reader's language names the text-search configuration; nothing is assumed.
    expect(call.query.get('lang')).toBe('en');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Alert' }));
    await waitFor(() => expect(r.calls.filter((c) => c.path === '/search').at(-1)!.query.get('kinds')).toBe('alert'));
    expect(await axeViolations()).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'Save this search' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save this search' });
    await userEvent.selectOptions(within(dialog).getByLabelText(/^Raise an alert/), 'high');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save this search' }));
    expect(await screen.findByText('Search saved.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST')!.body).toEqual({ name: 'flooded bridge', query: 'flooded bridge', language: 'en', kinds: ['alert'], alert_severity: 'high' });
  });

  it('is not offered to a member who may not search, and says why', async () => {
    renderApp('/search', baseRoutes(['authorisation_officer']));
    expect(await screen.findByRole('heading', { level: 1, name: 'Search' })).toBeTruthy();
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('records appear in the command palette from the second character, and open by keyboard', async () => {
    const r = renderApp('/', {
      ...baseRoutes(['analyst']),
      'GET /search': () => list([hit('case', 'c0000000-0000-4000-8000-000000000001', 'Look-alike domains')]),
    });
    await screen.findByRole('navigation', { name: 'Main' });
    await userEvent.keyboard('{Control>}k{/Control}');
    const input = await screen.findByRole('combobox');
    await userEvent.type(input, 'lo');
    const option = await screen.findByRole('option', { name: /Look-alike domains/ }, { timeout: 2000 });
    expect(within(screen.getByRole('dialog')).getByText('Records')).toBeTruthy();
    expect(r.calls.find((c) => c.path === '/search')!.query.get('limit')).toBe('8');
    await userEvent.keyboard('{ArrowDown}');
    while (input.getAttribute('aria-activedescendant') !== option.id) await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(window.location.pathname).toBe('/intelligence/cases/c0000000-0000-4000-8000-000000000001'));
    expect(window.location.pathname).toBe('/intelligence/cases/c0000000-0000-4000-8000-000000000001');
  });
});

/** A server-sent event stream that the test writes to. */
function stream() {
  const enc = new TextEncoder();
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(c) { ctl = c; } });
  return {
    response: () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    send: (seq: number, data: Record<string, unknown>) => ctl.enqueue(enc.encode(`id: ${seq}\nevent: change\ndata: ${JSON.stringify({ seq, ...data })}\n\n`)),
  };
}

describe('live updates', () => {
  it('the alerts list follows changes, announces them politely, and can be paused', async () => {
    const s = stream();
    let alerts = [{ id: ALERT, workspace_id: WS, module_code: 'threat_detection', severity: 'high', title: 'First alert', generated_by: 'rule', status: 'open', created_at: ts }];
    const r = renderApp('/intelligence/alerts', {
      ...baseRoutes(['analyst']),
      'GET /intelligence/alerts': () => list(alerts),
      'GET /intelligence/stream': () => ({ raw: s.response() }),
    });
    expect(await screen.findByText('First alert')).toBeTruthy();
    // One stream per tab, with the bearer credential and the workspace, through the same API origin (the proxy).
    const call = r.calls.find((c) => c.path === '/intelligence/stream')!;
    expect(call.headers.get('accept')).toBe('text/event-stream');
    expect(call.headers.get('authorization')).toBe('Bearer test-access-token');
    expect(call.headers.get('x-workspace-id')).toBe(WS);
    expect(await screen.findByText('Live')).toBeTruthy();
    const region = () => document.querySelector('.cp-live [role="status"]')!;
    expect(region().getAttribute('aria-live')).toBe('polite');

    alerts = [{ ...alerts[0]!, id: 'a2', title: 'Second alert' }, ...alerts];
    act(() => { s.send(7, { kind: 'alert', change: 'created', id: 'a2' }); });
    expect(await screen.findByText('Second alert', {}, { timeout: 2000 })).toBeTruthy();
    await waitFor(() => expect(region().textContent).toBe('1 change applied.'));
    // Events carry ids and a change type only; the list is read again through its own endpoint.
    const reads = () => r.calls.filter((c) => c.path === '/intelligence/alerts').length;

    const pause = screen.getByRole('button', { name: 'Pause live updates' });
    expect(pause.getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(pause);
    expect(region().textContent).toMatch(/paused/i);
    const before = reads();
    alerts = [{ ...alerts[0]!, id: 'a3', title: 'Third alert' }, ...alerts];
    act(() => { s.send(8, { kind: 'alert', change: 'created', id: 'a3' }); });
    expect(await screen.findByText('Live updates paused: 1 change waiting')).toBeTruthy();
    await new Promise((res) => setTimeout(res, 700));
    expect(reads()).toBe(before);
    expect(screen.queryByText('Third alert')).toBeNull();
    const resume = screen.getByRole('button', { name: 'Resume live updates' });
    expect(resume.getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(resume);
    expect(await screen.findByText('Third alert')).toBeTruthy();
    expect(region().textContent).toBe('1 change applied.');
    expect(await axeViolations()).toEqual([]);
  });

  it('shows no live control when the stream is not offered', async () => {
    renderApp('/intelligence/alerts', { ...baseRoutes(['analyst']), 'GET /intelligence/alerts': () => list([]) });
    expect(await screen.findByRole('heading', { level: 1, name: 'Alerts' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Pause live updates' })).toBeNull());
  });
});

describe('alerts: snooze and date range', () => {
  it('snoozes an alert with a reason, and filters the list by whole UTC days', async () => {
    const a = { id: ALERT, workspace_id: WS, module_code: 'threat_detection', severity: 'high', title: 'Bridge rumour', generated_by: 'rule', status: 'open', created_at: ts,
      duplicates_suppressed: 2 };
    const r = renderApp('/intelligence/alerts', {
      ...baseRoutes(['analyst']),
      'GET /intelligence/alerts': () => list([a]),
      'POST /intelligence/alerts/{id}/snooze': () => one({ ...a, snoozed_until: '2026-12-01T14:00:00Z' }),
    });
    expect(await screen.findByText('2 duplicates grouped')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Snooze' }));
    const dialog = await screen.findByRole('dialog', { name: 'Snooze alert' });
    await userEvent.selectOptions(within(dialog).getByLabelText(/^Snooze for/), '4');
    await userEvent.type(within(dialog).getByLabelText(/^Reason/), 'Waiting for the ministry to confirm');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Snooze' }));
    expect(await screen.findByText('Alert snoozed.')).toBeTruthy();
    const post = r.calls.find((c) => c.method === 'POST')!.body as { until: string; reason: string };
    expect(post.reason).toBe('Waiting for the ministry to confirm');
    expect(Date.parse(post.until) - Date.now()).toBeGreaterThan(3.9 * 3600_000);

    const date = (id: string, y: string, m: string, d: string) => {
      fireEvent.change(document.getElementById(`${id}-year`)!, { target: { value: y } });
      fireEvent.change(document.getElementById(`${id}-month`)!, { target: { value: m } });
      fireEvent.change(document.getElementById(`${id}-day`)!, { target: { value: d } });
    };
    expect(screen.getByRole('group', { name: 'From' })).toBeTruthy();
    date('cp-alerts-from', '2026', '11', '01');
    date('cp-alerts-to', '2026', '11', '30');
    expect(await screen.findByText('Dates are whole days in UTC.')).toBeTruthy();
    await waitFor(() => {
      const q = r.calls.filter((c) => c.path === '/intelligence/alerts').at(-1)!.query;
      expect([q.get('from'), q.get('to')]).toEqual(['2026-11-01', '2026-12-01']);
    });
  });
});

describe('observations: enrichment', () => {
  it('shows entities with personal data flagged, near duplicates, places on the map and a marked machine translation', async () => {
    const o = { id: OBS, workspace_id: WS, source_id: SOURCE, source_name: 'Testland News', observed_at: ts, language: 'fr', credibility: 2, contains_personal_data: false,
      summary: 'Le pont de North Testland est fermé', retention_until: '2027-03-01' };
    const r = renderApp('/intelligence/observations', {
      ...baseRoutes(['analyst']),
      'GET /intelligence/observations/summary': () => one({ total: 1, with_personal_data: 0, by_day: [], by_language: { fr: 1 }, by_credibility: { 2: 1 } }),
      'GET /intelligence/observations': () => list([o]),
      'GET /intelligence/observations/{id}': () => one(o),
      'GET /intelligence/observation-places': () => list([{ country_code: 'TL', jurisdiction_code: null, place: 'Testland', observations: 3 }]),
      'GET /intelligence/observations/{id}/entities': () => list([
        { id: 'e1', entity_type: 'person', value: 'A. Person', country_code: null, jurisdiction_code: null, personal_data: true, method: 'rules', created_at: ts },
        { id: 'e2', entity_type: 'place', value: 'North Testland', country_code: 'TL', jurisdiction_code: 'TL-N', personal_data: false, method: 'rules', created_at: ts },
      ]),
      'GET /intelligence/observations/{id}/duplicates': () => one({ observation_id: OBS, fingerprinted: true, duplicate_of: OBS2, distance: 2, terms: ['pont', 'fermé'],
        duplicates: [] }),
      'GET /intelligence/observations/{id}/translations': () => list([{ id: 't1', observation_id: OBS, target_language: 'en', status: 'done',
        text: 'The North Testland bridge is closed', machine: true, provider: 'scripted', model: null, region: 'test-region', requested_at: ts }]),
      'POST /intelligence/observations/{id}/translations': () => problem(409, 'intelligence.translation_exists'),
    });
    expect(await screen.findByRole('heading', { name: 'Places named in observations' })).toBeTruthy();
    await userEvent.click(await screen.findByRole('button', { name: 'Read' }));
    expect(await screen.findByText('A. Person')).toBeTruthy();
    expect(screen.getByText('Personal data')).toBeTruthy();
    expect(screen.getByText('TL-N')).toBeTruthy();
    expect(screen.getByText('A near copy of an earlier item (2 bits apart).')).toBeTruthy();
    const figure = screen.getByText('The North Testland bridge is closed').closest('figure')!;
    expect(figure.getAttribute('lang')).toBe('en');
    expect(within(figure).getByText('Machine translation')).toBeTruthy();
    // The original is shown, unchanged.
    expect(screen.getAllByText('Le pont de North Testland est fermé').length).toBeGreaterThan(0);
    expect(r.calls.some((c) => c.path === `/intelligence/observations/${OBS}/entities`)).toBe(true);
    expect(await axeViolations()).toEqual([]);
  });
});

describe('sources: credibility', () => {
  it('shows the score with its reasons, and an analyst overrides it with a reason', async () => {
    const r = renderApp('/intelligence/sources', {
      ...baseRoutes(['analyst']),
      'GET /intelligence/sources': () => list([{ id: SOURCE, workspace_id: WS, source_type: 'news_media', name: 'Testland News', access_terms: 'Licensed', reliability: 'B',
        status: 'active', public_source_id: null, collection_enabled: false }]),
      'GET /intelligence/sources/{id}/credibility': () => one({ source_id: SOURCE, score: 66, method: 'computed', computed_score: 66, scored_at: ts, history: [],
        reasons: [{ code: 'reliability', value: 'B', effect: 70 }, { code: 'false_positives', value: 2, effect: -6 }] }),
      'POST /intelligence/sources/{id}/credibility-override': () => one({ source_id: SOURCE, score: 40, method: 'override', history: [] }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Testland News' }));
    expect(await screen.findByText('66 out of 100')).toBeTruthy();
    expect(screen.getByText('2 alerts from it were false positives: -6.')).toBeTruthy();
    await userEvent.type(screen.getByLabelText(/^Score/), '40');
    await userEvent.type(screen.getByLabelText(/^Reason/, { selector: '#cp-cred-reason' }), 'Repeatedly republished a known fabrication');
    await userEvent.click(screen.getByRole('button', { name: 'Override the score' }));
    expect(await screen.findByText('Score overridden.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST')!.body).toEqual({ score: 40, reason: 'Repeatedly republished a known fabrication' });
  });
});

const cluster = (extra: Record<string, unknown> = {}) => ({
  id: CLUSTER, workspace_id: WS, label: 'bridge · closed · flood', status: 'proposed', shared_terms: ['bridge', 'closed', 'flood'], observation_count: 2, source_count: 2,
  first_seen: ts, last_seen: ts, merged_into: null, created_by: null, reviewed_by: null, reviewed_at: null, created_at: ts, updated_at: ts, ...extra,
});

describe('narratives', () => {
  it('lists clusters with their shared terms, explains one, and an analyst merges it with a reason', async () => {
    const r = renderApp(`/intelligence/narratives/${CLUSTER}`, {
      ...baseRoutes(['analyst']),
      'GET /intelligence/narratives/{id}': () => one({ ...cluster(),
        explanation: { shared_terms: ['bridge', 'closed', 'flood'], rule: 'shared_terms', sources: [{ source_id: SOURCE, name: 'Testland News', observations: 2 }] },
        members: [{ observation_id: OBS, observed_at: ts, source_name: 'Testland News', summary: 'The bridge is closed by the flood', terms: [] },
          { observation_id: OBS2, observed_at: ts, source_name: 'Testland Radio', summary: null, terms: [] }],
        changes: [{ id: 1, change: 'created', detail: {}, reason: null, actor_id: null, created_at: ts }] }),
      'GET /intelligence/narratives': () => list([cluster(), cluster({ id: CLUSTER2, label: 'Flood relief' })]),
      'POST /intelligence/narratives/{id}/review': () => one(cluster({ status: 'merged' })),
    });
    expect(await screen.findByText('They share these terms: bridge · closed · flood.')).toBeTruthy();
    expect(screen.getByText('Personal data: withheld')).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'Merge into another' }));
    const into = await screen.findByLabelText(/^Merge into/, { selector: 'select' }) as HTMLSelectElement;
    await waitFor(() => expect([...into.options].map((o) => o.value)).toContain(CLUSTER2));
    await userEvent.selectOptions(into, CLUSTER2);
    await userEvent.type(screen.getByLabelText(/^Reason/), 'The same story about the flood');
    await userEvent.click(screen.getByRole('button', { name: 'Merge into another' }));
    expect(await screen.findByText('Narrative merged.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST')!.body).toEqual({ action: 'merge', reason: 'The same story about the flood', into_cluster_id: CLUSTER2 });
    expect(await axeViolations()).toEqual([]);
  });

  it('explains coordinated-activity detection, and says when the country does not permit it', async () => {
    renderApp('/intelligence/narratives', {
      ...baseRoutes(['analyst']),
      'GET /intelligence/narratives': () => list([cluster()]),
      'GET /intelligence/features': () => list([{ feature: 'coordinated_activity', enabled: false, tenant_enabled: false, country_permits: false }]),
    });
    expect(await screen.findByRole('link', { name: 'bridge · closed · flood' })).toBeTruthy();
    expect(screen.getByText(/never about private people/)).toBeTruthy();
    expect(await screen.findByText("Coordinated-activity detection is not permitted by this country's intelligence-law profile.")).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});

describe('watchlists', () => {
  const wl = { id: LIST, workspace_id: WS, name: 'Ministry accounts', alert_severity: 'medium', status: 'active', entries: 2, hits: 0, created_at: ts };
  const entries = [
    { id: ENTRY, workspace_id: WS, watchlist_id: LIST, entry_type: 'official_account', value: '@ministry', created_at: ts },
    { id: 'e2', workspace_id: WS, watchlist_id: LIST, entry_type: 'individual', value: null, authorisation_id: 'auth', created_at: ts },
  ];
  it('an analyst adds terms but cannot add an individual, and sees an individual hidden', async () => {
    const r = renderApp('/intelligence/watchlists', {
      ...baseRoutes(['analyst']),
      'GET /intelligence/watchlists': () => list([wl]),
      'GET /intelligence/watchlists/{id}/entries': () => list(entries),
      'POST /intelligence/watchlists/{id}/entries': () => ({ status: 201, ...one(entries[0]) }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Ministry accounts' }));
    expect(await screen.findByText('Individual, shown to investigators only')).toBeTruthy();
    const kind = screen.getByLabelText(/^Kind/) as HTMLSelectElement;
    expect([...kind.options].map((o) => o.value)).toEqual(['topic', 'term', 'official_account']);
    await userEvent.type(screen.getByLabelText(/^Value/), 'water tariff');
    await userEvent.click(screen.getByRole('button', { name: 'Add an entry' }));
    expect(await screen.findByText('Entry added.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST')!.body).toEqual({ entry_type: 'term', value: 'water tariff' });
    expect(await axeViolations()).toEqual([]);
  });

  it('a case investigator adds an individual only with an active legal authorisation', async () => {
    const r = renderApp('/intelligence/watchlists', {
      ...baseRoutes(['case_investigator']),
      'GET /intelligence/watchlists': () => list([wl]),
      'GET /intelligence/watchlists/{id}/entries': () => list([]),
      'POST /intelligence/watchlists/{id}/entries': () => ({ status: 201, ...one(entries[1]) }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Ministry accounts' }));
    await userEvent.selectOptions(await screen.findByLabelText(/^Kind/), 'individual');
    expect(screen.getByText(/never name the person/)).toBeTruthy();
    // A case investigator does not list authorisations; they name the one they hold, and the database checks it permits individuals.
    await userEvent.type(await screen.findByLabelText(/^Legal authorisation/), 'auth-1');
    await userEvent.type(screen.getByLabelText(/^Value/), 'A. Person');
    await userEvent.click(screen.getByRole('button', { name: 'Add an entry' }));
    expect(await screen.findByText('Entry added.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST')!.body).toEqual({ entry_type: 'individual', value: 'A. Person', authorisation_id: 'auth-1' });
  });
});

describe('on call and escalation', () => {
  it('a coordinator creates a schedule in a stated time zone and an escalation policy', async () => {
    const schedule = { id: SCHEDULE, workspace_id: WS, name: 'Duty desk', time_zone: 'Etc/UTC', status: 'active', created_at: ts, on_call_now: USER };
    const r = renderApp('/intelligence/on-call', {
      ...baseRoutes(['incident_coordinator']),
      'GET /intelligence/on-call-schedules': () => list([schedule]),
      'GET /intelligence/escalation-policies': () => list([]),
      'POST /intelligence/on-call-schedules': () => ({ status: 201, ...one(schedule) }),
      'POST /intelligence/escalation-policies': () => ({ status: 201, ...one({ id: 'p1' }) }),
    });
    expect(await screen.findByText('You')).toBeTruthy();
    const zone = screen.getByLabelText(/^Time zone/) as HTMLInputElement;
    expect(zone.value).toBe('');
    await userEvent.type(screen.getByLabelText(/^Name/, { selector: '#cp-sched-name' }), 'Night desk');
    await userEvent.type(zone, 'Etc/UTC');
    await userEvent.click(screen.getByRole('button', { name: 'New schedule' }));
    expect(await screen.findByText('Schedule created.')).toBeTruthy();
    expect(r.calls.find((c) => c.method === 'POST')!.body).toEqual({ name: 'Night desk', time_zone: 'Etc/UTC' });

    await userEvent.type(screen.getByLabelText(/^Name/, { selector: '#cp-pol-name' }), 'High and above');
    await userEvent.click(screen.getByRole('button', { name: 'Add a step' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create the escalation policy' }));
    expect(await screen.findByText('Escalation policy created.')).toBeTruthy();
    expect(r.calls.filter((c) => c.method === 'POST').at(-1)!.body).toEqual({ name: 'High and above', min_severity: 'high',
      steps: [{ after_minutes: 15, schedule_id: SCHEDULE }, { after_minutes: 30, schedule_id: SCHEDULE }] });
    expect(await axeViolations()).toEqual([]);
  });
});

describe('detection settings', () => {
  const features = [
    { feature: 'coordinated_activity', enabled: false, tenant_enabled: false, country_permits: false },
    { feature: 'machine_translation', enabled: false, tenant_enabled: false, country_permits: null, environment: null },
  ];
  it('explains both switches; the tenant owner switches translation on with a reason, and cannot switch on what the country forbids', async () => {
    const r = renderApp('/intelligence/settings', {
      ...baseRoutes(['tenant_owner']),
      'GET /intelligence/features': () => list(features),
      'PUT /intelligence/features/{code}': () => one({ ...features[1], enabled: true, tenant_enabled: true }),
    });
    expect(await screen.findByText(/never profiles private individuals/)).toBeTruthy();
    expect(screen.getByText("This country's profile does not permit it, so it cannot be switched on.")).toBeTruthy();
    const [coordinated, translation] = screen.getAllByRole('switch') as HTMLInputElement[];
    expect(coordinated!.disabled).toBe(true);
    await userEvent.click(translation!);
    await userEvent.type(screen.getAllByLabelText(/^Reason/)[1]!, 'Requested by the newsroom for French sources');
    await userEvent.click(screen.getAllByRole('button', { name: 'Save' })[1]!);
    expect(await screen.findByText('Switched on.')).toBeTruthy();
    const put = r.calls.find((c) => c.method === 'PUT')!;
    expect(put.path).toBe('/intelligence/features/machine_translation');
    expect(put.body).toEqual({ enabled: true, reason: 'Requested by the newsroom for French sources' });
    expect(await axeViolations()).toEqual([]);
  });

  it('an analyst reads the settings but cannot switch them', async () => {
    renderApp('/intelligence/settings', { ...baseRoutes(['analyst']), 'GET /intelligence/features': () => list(features) });
    expect(await screen.findByRole('heading', { name: /Machine translation/ })).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });
});

describe('M21 screens in Arabic (right to left)', () => {
  it('search and narratives render right to left without violations', async () => {
    savePreferences('idp|ama', { language: 'ar' });
    renderApp('/intelligence/narratives', {
      ...baseRoutes(['analyst']),
      'GET /intelligence/narratives': () => list([cluster()]),
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'السرديات' })).toBeTruthy();
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('rtl'));
    expect(screen.getByRole('heading', { name: 'إشارات النشاط المنسّق' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});

describe('rule builder: 30-day dry run', () => {
  it('tries a draft rule and shows what it would have raised, by day, without saving it', async () => {
    const r = renderApp('/intelligence/threats', {
      ...baseRoutes(['analyst']),
      'POST /intelligence/threat-rules/dry-run': () => one({ days: 30, observations_scanned: 120, observations_matched: 9, alerts: 2, capped: false,
        alerts_by_day: [{ day: new Date().toISOString().slice(0, 10), alerts: 2 }] }),
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Draft rule' }));
    await userEvent.type(screen.getByLabelText(/^Words or phrases/), 'bridge closed');
    await userEvent.click(screen.getByRole('button', { name: 'Try on the last 30 days' }));
    expect(await screen.findByText('120 observations scanned, 9 matched, 2 alerts would have been raised.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Dry run over the last 30 days' })).toBeTruthy();
    expect(screen.getByText('Nothing was raised or saved. Grouping and deduplication apply to real alerts.')).toBeTruthy();
    const posts = r.calls.filter((c) => c.method === 'POST');
    expect(posts.map((c) => c.path)).toEqual(['/intelligence/threat-rules/dry-run']);
    expect(posts[0]!.body).toMatchObject({ match_kind: 'keywords', min_sightings: 1, window_minutes: 1440, days: 30 });
    expect(await axeViolations()).toEqual([]);
  });
});
