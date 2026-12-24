import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { savePreferences } from '../src/lib/preferences.js';
import { followChannel } from '../src/screens/integrations/live.js';
import { axeViolations, baseRoutes, fakeAuth, list, me, one, problem, renderApp, USER, WS } from './support/harness.js';

// Milestone M21, workstream E: alerts on this device, calendar feeds, integrations, team channels, guests and shared briefings.
const KEY = '00000000-0000-4000-8000-000000002101';
const INCIDENT = '00000000-0000-4000-8000-000000002102';
const CASE = '00000000-0000-4000-8000-000000002103';
const OTHER = '00000000-0000-4000-8000-000000002104';
const apiKey = (over: Record<string, unknown> = {}) => ({
  id: KEY, workspace_id: WS, name: 'SIEM', key_prefix: 'thyk_Ab12', scopes: ['alerts:read'], rate_limit_per_minute: null, created_at: '2026-12-20T10:00:00Z',
  expires_at: '2027-03-20T10:00:00Z', last_used_at: null, revoked_at: null, live: true, ...over,
});
const incident = { id: INCIDENT, incident_number: 'INC-21', title: 'Coordinated false claims', severity: 'SEV2', category: 'disinformation', status: 'responding',
  declared_at: '2026-12-20T09:00:00Z', commander_id: USER, acknowledge_by: '2026-12-20T09:30:00Z', acknowledged_at: '2026-12-20T09:10:00Z', resolved_at: null };

describe('integrations: workspace API keys (v1 preview)', () => {
  it('while the country has the public API off, no key can be made, and it says so', async () => {
    renderApp('/settings/integrations', { ...baseRoutes(['client_admin']), 'GET /integrations/api-keys': () => one({ public_api_switched_on: false, keys: [] }) });
    expect(await screen.findByText('The public API is not switched on for your country. No key can be created and existing keys are refused.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create key' })).toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  it('a new key is shown once, then only its prefix; rotating shows the new one once', async () => {
    let keys = [apiKey()];
    const r = renderApp('/settings/integrations', {
      ...baseRoutes(['client_admin']),
      'GET /integrations/api-keys': () => one({ public_api_switched_on: true, keys }),
      'POST /integrations/api-keys': (c) => { keys = [...keys, apiKey({ id: OTHER, name: (c.body as { name: string }).name })]; return { status: 201, ...one({ ...apiKey({ id: OTHER }), key: 'thyk_SECRET_SHOWN_ONCE' }) }; },
      'POST /integrations/api-keys/{id}/rotate': () => ({ status: 201, ...one({ ...apiKey({ id: OTHER }), key: 'thyk_ROTATED_ONCE' }) }),
    });
    await userEvent.type(await screen.findByRole('textbox', { name: /^Name/ }), 'Dashboard');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Read incidents' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByText('thyk_SECRET_SHOWN_ONCE')).toBeTruthy();
    const body = r.calls.find((c) => c.method === 'POST' && c.path === '/integrations/api-keys')!.body as Record<string, unknown>;
    expect(body).toMatchObject({ workspace_id: WS, name: 'Dashboard', scopes: ['alerts:read', 'incidents:read'], expires_in_days: 90 });
    await userEvent.click(screen.getByRole('button', { name: 'I have saved it' }));
    expect(screen.queryByText('thyk_SECRET_SHOWN_ONCE')).toBeNull();
    expect((await screen.findAllByText('thyk_Ab12…')).length).toBeGreaterThan(0);
    await userEvent.click(screen.getAllByRole('button', { name: 'Rotate' })[0]!);
    expect(await screen.findByText('thyk_ROTATED_ONCE')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('the tabs follow the keyboard, and a webhook to a private address is refused at its field', async () => {
    renderApp('/settings/integrations', {
      ...baseRoutes(['client_admin']),
      'GET /integrations/api-keys': () => one({ public_api_switched_on: true, keys: [] }),
      'POST /integrations/webhooks': () => problem(400, 'request.invalid', { errors: [{ field: '/url', code: 'invalid', message: 'Private, loopback and link-local addresses are refused' }] }),
    });
    const tab = await screen.findByRole('tab', { name: 'API keys' });
    tab.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Webhooks' }));
    await userEvent.type(await screen.findByRole('textbox', { name: /^Address/ }), 'https://10.0.0.5/hook');
    await userEvent.click(screen.getByRole('button', { name: 'Add endpoint' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: /^Address/ }).getAttribute('aria-invalid')).toBe('true'));
  });

  it('a person who is not an administrator sees no integrations', async () => {
    renderApp('/settings/integrations', baseRoutes(['content_creator']));
    expect(await screen.findByText('There is nothing here for your role.')).toBeTruthy();
  });
});

describe('alerts on this device and calendar feeds', () => {
  it('push is off for the country; quiet hours are saved in a zone the member chooses; a feed address is shown once', async () => {
    const r = renderApp('/settings/alerts', {
      ...baseRoutes(['content_creator']),
      'GET /notifications/push': () => one({ available: false, switched_on: false, vapid_public_key: null, devices: [], settings: { quiet_start: null, quiet_end: null, time_zone: null, mandatory_breaks_quiet: true } }),
      'PUT /notifications/push/settings': (c) => one(c.body),
      'POST /calendar-feeds': () => ({ status: 201, ...one({ id: KEY, name: 'Mine', kinds: ['publications'], created_at: '2026-12-20T10:00:00Z', url: 'https://api.test/api/v1/calendar-feeds/ics/thycal_SECRET.ics' }) }),
    });
    expect(await screen.findByText('Push alerts are not switched on for your country.')).toBeTruthy();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'From' }), '22:00');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Until' }), '06:00');
    const zone = screen.getByRole('combobox', { name: 'Time zone' }) as HTMLSelectElement;
    const chosen = [...zone.options].map((o) => o.value).find(Boolean)!;
    await userEvent.selectOptions(zone, chosen);
    await userEvent.click(screen.getByRole('button', { name: 'Save quiet hours' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'PUT')?.body).toEqual({ quiet_start: '22:00', quiet_end: '06:00', time_zone: chosen, mandatory_breaks_quiet: true }));
    await userEvent.type(screen.getByRole('textbox', { name: /^Name/ }), 'Mine');
    await userEvent.click(screen.getByRole('button', { name: 'Create feed' }));
    expect(await screen.findByText('https://api.test/api/v1/calendar-feeds/ics/thycal_SECRET.ics')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });
});

describe('the team channel and meetings of an incident', () => {
  it('lists the record’s messages, posts with mentions, and adds a meeting link', async () => {
    const r = renderApp(`/incidents/${INCIDENT}`, {
      ...baseRoutes(['incident_coordinator']),
      'GET /intelligence/incidents/{id}': () => one(incident),
      'GET /intelligence/incidents/{id}/channel': () => list([
        { id: 'm1', incident_id: INCIDENT, author_id: OTHER, author_name: 'Kofi Boateng', author_kind: 'person', body: 'Takedown requests sent.', mentions: [], created_at: '2026-12-20T09:20:00Z' },
        { id: 'm2', incident_id: INCIDENT, author_id: null, author_name: null, author_kind: 'automation', body: 'Severity raised to SEV2.', mentions: [], created_at: '2026-12-20T09:15:00Z' },
      ]),
      'POST /intelligence/incidents/{id}/channel': (c) => ({ status: 201, ...one({ id: 'm3', ...(c.body as object) }) }),
      'POST /intelligence/incidents/{id}/meetings': (c) => ({ status: 201, ...one({ id: 'mt1', ...(c.body as object) }) }),
    });
    const channel = await screen.findByRole('region', { name: 'Team channel' });
    expect(await within(channel).findByText('Takedown requests sent.')).toBeTruthy();
    expect(within(channel).getAllByText('Automation').length).toBeGreaterThan(0);
    await userEvent.type(within(channel).getByRole('textbox', { name: /^Message/ }), 'Briefing at noon.');
    await userEvent.click(within(channel).getByRole('checkbox', { name: 'Kofi Boateng' }));
    await userEvent.click(within(channel).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST' && c.path.endsWith('/channel'))?.body).toEqual({ body: 'Briefing at noon.', mentions: [OTHER] }));
    const meetings = screen.getByRole('region', { name: 'Meetings' });
    await userEvent.type(within(meetings).getByRole('textbox', { name: /^Title/ }), 'Response call');
    await userEvent.type(within(meetings).getByRole('textbox', { name: /^Meeting link/ }), 'https://meet.example/abc');
    await userEvent.type(within(meetings).getByLabelText(/^Starts/), '2026-12-21T09:00');
    await userEvent.click(within(meetings).getByRole('button', { name: 'Add meeting' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST' && c.path.endsWith('/meetings'))?.body).toMatchObject({ title: 'Response call', join_url: 'https://meet.example/abc' }));
    expect(await axeViolations()).toEqual([]);
  });

  it('follows the live stream: a message event reads the channel again', async () => {
    const enc = new TextEncoder();
    let reads = 0;
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(enc.encode('event: ready\ndata: {}\n\nevent: message\nid: m9\ndata: {"id":"m9"}\n\n')); c.close(); } });
    const stop = followChannel({ authorisedGet: async () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }) }, '/x', () => { reads++; }, 60000);
    await waitFor(() => expect(reads).toBe(1));
    stop();
  });
});

describe('external counsel and shared briefings', () => {
  it('counsel sees only the cases shared with them, with the watermark notice', async () => {
    renderApp('/guest', {
      'GET /identity/me': () => one(me(['external_counsel'])),
      'GET /workspaces': () => list([{ id: WS, name: 'Investigations', status: 'active' }]),
      'GET /global/language-packs': () => list([{ code: 'en', name: 'English', direction: 'ltr', completeness: 100, status: 'available' }]),
      'GET /guest/cases': () => list([{ id: CASE, case_number: 'CASE-7', title: 'Defamation claim', access_until: '2027-01-05T10:00:00Z' }]),
      'GET /guest/cases/{id}': () => one({ id: CASE, case_number: 'CASE-7', title: 'Defamation claim', access_until: '2027-01-05T10:00:00Z', purpose: 'Legal opinion', findings: [{ id: 'f1', statement: 'The post was edited after publication.' }] }),
    });
    await userEvent.click(await screen.findByRole('link', { name: 'CASE-7 · Defamation claim' }));
    expect(await screen.findByText('Everything you download is watermarked with your name and the time.')).toBeTruthy();
    expect(screen.getByText('The post was edited after publication.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download (watermarked)' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('a briefing link opens without signing in, watermarked, without sending any token', async () => {
    const r = renderApp('/shared/thysh_LINK', {
      'GET /global/language-packs': () => list([{ code: 'en', name: 'English', direction: 'ltr', completeness: 100, status: 'available' }, { code: 'ar', name: 'العربية', direction: 'rtl', completeness: 60, status: 'beta' }]),
      'GET /shared/briefings/{token}': () => one({ title: 'Weekly briefing', body: 'All quiet.', language: 'en', expires_at: '2027-01-01T00:00:00Z',
        watermark: { recipient_kind: 'share_link', recipient: 'Partner agency', at: '2026-12-24T10:00:00Z', notice: 'x' } }),
    }, fakeAuth('signed_out'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Weekly briefing' })).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('Partner agency');
    expect(r.calls.find((c) => c.path === '/shared/briefings/thysh_LINK')?.headers.get('authorization')).toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  it('an expired or revoked link shows nothing of the briefing', async () => {
    renderApp('/shared/thysh_GONE', { 'GET /shared/briefings/{token}': () => problem(404, 'common.not_found') }, fakeAuth('signed_out'));
    expect(await screen.findByRole('heading', { level: 1, name: 'This link no longer works' })).toBeTruthy();
  });
});

describe('right to left', () => {
  it('the integrations and alerts screens in Arabic: dir is rtl, the tabs and forms stay accessible', async () => {
    savePreferences('idp|ama', { language: 'ar' });
    renderApp('/settings/integrations', { ...baseRoutes(['client_admin']), 'GET /integrations/api-keys': () => one({ public_api_switched_on: true, keys: [apiKey()] }) });
    expect(await screen.findByRole('heading', { level: 1, name: 'التكاملات' })).toBeTruthy();
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('rtl'));
    const tab = screen.getByRole('tab', { name: 'مفاتيح الواجهة البرمجية' });
    tab.focus();
    // In a right-to-left language the left arrow moves to the next tab.
    await userEvent.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'خطافات الويب' }));
    expect(await axeViolations()).toEqual([]);
  });
});

describe('single sign-on', () => {
  it('the tenant owner asks for a provider; THYRON decides; directory groups grant nothing until mapped', async () => {
    const r = renderApp('/settings/integrations', {
      ...baseRoutes(['tenant_owner']),
      'GET /organisation/identity-providers': () => one({
        providers: [{ id: KEY, alias: 't-sso', protocol: 'oidc', display_name: 'Ministry login', email_domains: ['ministry.test'], status: 'active' }],
        scim_tokens: [], scim_groups: [{ id: OTHER, display_name: 'Analysts', role_code: null, workspace_id: null, members: 3 }],
        scim_base_url: 'https://api.test/api/v1/scim/v2', broker: 'simulated',
      }),
      'GET /organisation/external-access': () => one({ guest_access_enabled: false, share_links_enabled: false, country_allows_guests: false, country_allows_share_links: false }),
      'POST /organisation/identity-providers/{id}/scim-tokens': () => ({ status: 201, ...one({ id: 'tok', identity_provider_id: KEY, token_prefix: 'thyscim_Ab', token: 'thyscim_SHOWN_ONCE' }) }),
      'PUT /organisation/scim-groups/{id}/mapping': (c) => one({ id: OTHER, ...(c.body as object) }),
    });
    await userEvent.click(await screen.findByRole('tab', { name: 'Single sign-on' }));
    expect(await screen.findByText('Ministry login')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Issue a SCIM token' }));
    expect(await screen.findByText('thyscim_SHOWN_ONCE')).toBeTruthy();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Role' }), 'analyst');
    await waitFor(() => expect(r.calls.find((c) => c.method === 'PUT')?.body).toEqual({ role_code: 'analyst', workspace_id: WS }));
    await userEvent.click(screen.getByRole('tab', { name: 'External access' }));
    expect(await screen.findByText('Your country does not allow guest access.')).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Allow external counsel on single cases' }) as HTMLInputElement).disabled).toBe(true);
    expect(await axeViolations()).toEqual([]);
  });
});
