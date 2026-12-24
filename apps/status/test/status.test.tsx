import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { App, parseRoute } from '../src/App.js';
import { overall, pick, tokenFromHash } from '../src/feed.js';
import { scanTree } from '../../../packages/web-core/test/support/no-defaults.js';

const TOKEN = 'A'.repeat(42) + 'b';
const INCIDENT = {
  id: '11111111-2222-4333-8444-555555555555', reference: 'THY-00012', impact: 'minor', status: 'monitoring', components: ['alerts'],
  title: { en: 'Alert e-mails delayed', ar: 'تأخر رسائل التنبيه' }, started_at: '2026-12-24T08:30:00Z', resolved_at: null, published_at: '2026-12-24T08:35:00Z',
  updates: [{ status: 'monitoring', message: { en: 'A fix is deployed; we are watching.' }, at: '2026-12-24T09:30:00Z' },
    { status: 'investigating', message: { en: 'We are looking into it.' }, at: '2026-12-24T08:35:00Z' }],
};
const PAST = { ...INCIDENT, id: '11111111-2222-4333-8444-666666666666', reference: 'THY-00011', status: 'resolved', resolved_at: '2026-12-20T10:00:00Z', title: { fr: 'Publication ralentie' } };
const FEED = { generated_at: '2026-12-24T10:00:00Z', incidents: [INCIDENT, PAST],
  components: ['web_application', 'api', 'alerts'].map((code) => ({ code, status: code === 'alerts' ? 'degraded' : 'operational', automated_status: 'operational', checked_at: null })) };

type Call = { url: string; method: string; body: unknown };
function fakeFetch(opts: { config?: unknown; feed?: unknown; feedStatus?: number; post?: (c: Call) => { status: number; body: unknown } }) {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (url === '/config.json') return opts.config === undefined ? new Response('', { status: 404 }) : json(200, opts.config);
    if (method === 'GET') return json(opts.feedStatus ?? 200, opts.feedStatus === 404 ? { code: 'status.not_enabled' } : { data: opts.feed ?? FEED, meta: {} });
    const r = opts.post?.({ url, method, body }) ?? { status: 500, body: {} };
    return json(r.status, r.body);
  }) as typeof fetch;
  return { fn, calls };
}

async function serious() {
  const r = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

function at(path: string) { history.replaceState(null, '', path); }

describe('routing and helpers', () => {
  it('takes the language from the address, else the browser; there is no country or language default beyond the fallback catalogue', () => {
    expect(parseRoute('/fr/', []).route).toEqual({ lang: 'fr', view: 'home' });
    expect(parseRoute('/', ['ar-EG', 'en']).route).toEqual({ lang: 'ar', view: 'home' });
    expect(parseRoute('/', ['sw-TZ']).route.lang).toBe('en');
    expect(parseRoute(`/en/incidents/${INCIDENT.id}`, []).route).toEqual({ lang: 'en', view: 'incident', id: INCIDENT.id });
    expect(parseRoute('/en/subscription/cancel', []).route).toEqual({ lang: 'en', view: 'cancel' });
    expect(tokenFromHash(`#${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromHash('#short')).toBeNull();
    expect(pick({ fr: 'Bonjour' }, 'en', ['en', 'fr', 'ar'])).toBe('Bonjour');
    expect(overall(FEED.components)).toBe('degraded');
    expect(overall([])).toBe('unknown');
  });

  it('compiles in no country, currency, language, time zone or region, and every string comes from a catalogue', () => {
    expect(scanTree(join(__dirname, '../src'), () => false)).toEqual([]);
    const src = readdirSync(join(__dirname, '../src')).filter((f) => f.endsWith('.tsx')).map((f) => readFileSync(join(__dirname, '../src', f), 'utf8')).join('\n');
    expect([...src.matchAll(/(?<!=)>\s*([A-Za-z][^<>{}\n]*)\s*</g)].map((m) => m[1]!.trim()).filter((s) => !/[:,;()=|&]/.test(s))).toEqual([]);
  });

  it('every message exists in English, French and Arabic', async () => {
    const { appCatalogues } = await import('../src/messages/index.js');
    const en = Object.keys(appCatalogues.en!).sort();
    for (const l of ['fr', 'ar']) expect(Object.keys(appCatalogues[l]!).sort()).toEqual(en);
  });
});

describe('the status page', () => {
  it('says it is not published while hosting is not configured, and reads nothing else', async () => {
    at('/en/');
    const f = fakeFetch({});
    render(<App fetchFn={f.fn} languages={[]} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'The status page is not published yet' })).toBeTruthy();
    expect(f.calls.map((c) => c.url)).toEqual(['/config.json']);
    expect(await serious()).toEqual([]);
  });

  it('treats the API\'s 404 status.not_enabled as not configured', async () => {
    at('/en/');
    render(<App fetchFn={fakeFetch({ config: { apiBaseUrl: 'https://api.test/api/v1' }, feedStatus: 404 }).fn} languages={[]} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'The status page is not published yet' })).toBeTruthy();
  });

  it('shows the overall state, components, current incidents and history, and opens an incident with the keyboard', async () => {
    at('/en/');
    const user = userEvent.setup();
    render(<App fetchFn={fakeFetch({ config: { feedUrl: 'https://status.test/feed.json' } }).fn} languages={[]} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'THYRON service status' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Some services are degraded');
    const services = screen.getByRole('region', { name: 'Services' });
    expect(within(services).getByText('Alerts')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Current incidents' })).getByText('Alert e-mails delayed')).toBeTruthy();
    const history = screen.getByRole('region', { name: 'Past incidents (90 days)' });
    expect(within(history).getByText('Publication ralentie').getAttribute('lang')).toBe('fr');
    expect(within(history).getByText(/written in another language/)).toBeTruthy();
    // No API: no subscription form.
    expect(screen.getByText('E-mail updates are not available yet.')).toBeTruthy();
    expect(await serious()).toEqual([]);
    const link = screen.getByRole('link', { name: 'Details of THY-00012' });
    link.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Alert e-mails delayed' })).toBeTruthy();
    expect(location.pathname).toBe(`/en/incidents/${INCIDENT.id}`);
    expect(screen.getByText('A fix is deployed; we are watching.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.id).toBe('st-main'));
    expect(await serious()).toEqual([]);
  });

  it('subscribes by e-mail in the page\'s language, for the chosen services only', async () => {
    at('/fr/');
    const user = userEvent.setup();
    const f = fakeFetch({ config: { apiBaseUrl: 'https://api.test/api/v1' }, post: () => ({ status: 202, body: { data: { status: 'confirmation_sent' } } }) });
    render(<App fetchFn={f.fn} languages={[]} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'État des services THYRON' })).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: /Adresse e-mail/ }), 'not-an-address');
    await user.click(screen.getByRole('button', { name: 'S\'abonner' }));
    expect(screen.getByText(/Saisissez une adresse e-mail/)).toBeTruthy();
    await user.clear(screen.getByRole('textbox', { name: /Adresse e-mail/ }));
    await user.type(screen.getByRole('textbox', { name: /Adresse e-mail/ }), 'reader@example.org');
    await user.click(screen.getByRole('checkbox', { name: 'Alertes' }));
    await user.click(screen.getByRole('button', { name: 'S\'abonner' }));
    expect(await screen.findByText(/Consultez votre boîte de réception/)).toBeTruthy();
    expect(f.calls.find((c) => c.method === 'POST')).toEqual({ url: 'https://api.test/api/v1/status/subscriptions', method: 'POST', body: { email: 'reader@example.org', language: 'fr', components: ['alerts'] } });
  });

  it('confirms a subscription from the e-mailed link only when the person presses the button, then forgets the secret', async () => {
    at(`/en/subscription/confirm#${TOKEN}`);
    const user = userEvent.setup();
    const f = fakeFetch({ config: { apiBaseUrl: 'https://api.test/api/v1' }, post: () => ({ status: 200, body: { data: { status: 'confirmed' } } }) });
    render(<App fetchFn={f.fn} languages={[]} />);
    const button = await screen.findByRole('button', { name: 'Confirm' });
    expect(f.calls.some((c) => c.method === 'POST')).toBe(false);
    await user.click(button);
    expect(await screen.findByText('Your subscription is confirmed.')).toBeTruthy();
    expect(f.calls.find((c) => c.method === 'POST')?.body).toEqual({ token: TOKEN });
    expect(location.hash).toBe('');
    expect(await serious()).toEqual([]);
  });

  it('says when an unsubscribe link is invalid', async () => {
    at(`/en/subscription/cancel#${TOKEN}`);
    const user = userEvent.setup();
    render(<App fetchFn={fakeFetch({ config: { apiBaseUrl: 'https://api.test/api/v1' }, post: () => ({ status: 404, body: { code: 'status.link_invalid' } }) }).fn} languages={[]} />);
    await user.click(await screen.findByRole('button', { name: 'Unsubscribe' }));
    expect(await screen.findByText(/This link is not valid or has expired/)).toBeTruthy();
  });

  it('works in Arabic, right to left, and switches language keeping the page', async () => {
    at('/', );
    const user = userEvent.setup();
    render(<App fetchFn={fakeFetch({ config: { feedUrl: 'https://status.test/feed.json' } }).fn} languages={['ar']} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'حالة خدمات THYRON' })).toBeTruthy();
    expect(location.pathname).toBe('/ar/');
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('rtl'));
    expect(screen.getByText('تأخر رسائل التنبيه').getAttribute('lang')).toBe('ar');
    expect(await serious()).toEqual([]);
    await user.click(screen.getByRole('link', { name: 'English' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'THYRON service status' })).toBeTruthy();
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('ltr'));
  });
});
