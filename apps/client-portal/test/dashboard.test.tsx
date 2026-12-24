import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WALLBOARD_REFRESH_MS } from '../src/screens/Dashboard.js';
import { axeViolations, baseRoutes, list, one, problem, renderApp, WS } from './support/harness.js';

// Milestone M20: the dashboard on the chart layer, fed by mocked API answers.
// Times are relative to the moment the test runs, so the 30-day window is real.
const DAY = 86_400_000;
const ago = (days: number, hours = 0) => new Date(Date.now() - days * DAY - hours * 3_600_000).toISOString();
const ahead = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const INCIDENT = '00000000-0000-4000-8000-00000000aa01';
const entitlements = () => list(['analytics', 'incident', 'comms_ops'].map((m) => ({ module_code: m, enabled: true, workspace_id: null })));
const alert = (n: number, status: string, created: string) => ({ id: `00000000-0000-4000-8000-0000000008${String(n).padStart(2, '0')}`, workspace_id: WS, module_code: 'threat_detection',
  severity: 'high', title: `Alert ${n}`, generated_by: 'rule', status, created_at: created });
const job = (n: number, status: string, extra: Record<string, unknown>) => ({ id: `00000000-0000-4000-8000-0000000009${String(n).padStart(2, '0')}`, workspace_id: WS, content_id: null,
  account_id: '00000000-0000-4000-8000-0000000000d1', status, created_at: ago(20), ...extra });

function routes(extra: Record<string, () => unknown> = {}) {
  return {
    ...baseRoutes(['analyst', 'incident_coordinator', 'client_admin', 'publishing_operator']),
    'GET /commercial/entitlements': entitlements,
    'GET /intelligence/alerts': (r: { query: URLSearchParams }) => (r.query.get('status') === 'open'
      ? list([alert(1, 'open', ago(0, 1)), alert(2, 'open', ago(3))])
      : list([alert(1, 'open', ago(0, 1)), alert(2, 'open', ago(3)), alert(3, 'resolved', ago(3))])),
    'GET /intelligence/cases': () => list([{ id: '00000000-0000-4000-8000-000000000c01', case_number: 'C-1', title: 'Look-alike domains', status: 'open', opened_at: ago(2) }]),
    'GET /intelligence/observations/summary': () => one({ total: 9, by_day: [{ day: ago(1).slice(0, 10), count: 4 }, { day: ago(0).slice(0, 10), count: 5 }], by_platform: [], by_sentiment: [] }),
    'GET /intelligence/incidents': () => list([{ id: INCIDENT, workspace_id: WS, incident_number: 'INC-7', title: 'Water rumour', severity: 'high', status: 'active', declared_at: ago(3) }]),
    'GET /intelligence/incidents/{id}/actions': () => list([
      { id: 2, incident_id: INCIDENT, action_type: 'statement_published', description: 'Statement on the radio', occurred_at: ago(2), recorded_by: null },
      { id: 1, incident_id: INCIDENT, action_type: 'declared', description: 'Declared by the duty officer', occurred_at: ago(3), recorded_by: null },
    ]),
    'GET /commercial/capacity': () => one({ usage: [
      { metric: 'institutional_users', period: 'current', contracted_limit: 50, alert_threshold_pct: 80, hard_limit: true, used: 45, limit_reached: false, alert: true },
    ] }),
    'GET /publishing/jobs': (r: { query: URLSearchParams }) => {
      const s = r.query.get('status');
      if (s === 'completed') return list([job(1, 'completed', { finished_at: ago(1) }), job(2, 'completed', { finished_at: ago(2) }), job(3, 'completed', { finished_at: ago(9) })]);
      if (s === 'queued') return list([job(4, 'queued', { scheduled_at: ahead(2) })]);
      return list([]);
    },
    'GET /analytics/overview': () => one({ period: 'last_30_days', impressions: 1200, engagements: null, published: 3, last_updated_at: ago(0, 2) }),
    ...extra,
  };
}

afterEach(() => { vi.useRealTimers(); });

describe('the dashboard on the chart layer', () => {
  it('key figures with their drill-down links, the activity chart and its table, the incident timeline and capacity', async () => {
    const r = renderApp('/', routes());
    await waitFor(() => expect(document.querySelector('[data-synthetic="dashboard-ready"]')).not.toBeNull());
    const kpis = screen.getByRole('list', { name: 'Key figures' });
    const tile = (name: string) => within(kpis).getByRole('listitem', { name });
    expect(tile('Open alerts').querySelector('.thy-kpi__value')!.textContent).toBe('2');
    expect(within(tile('Open alerts')).getByText('1 raised today')).toBeTruthy();
    expect(within(tile('Open alerts')).getByRole('link', { name: 'View open alerts' }).getAttribute('href')).toBe('/intelligence/alerts?status=open');
    expect(tile('Active incidents').querySelector('.thy-kpi__value')!.textContent).toBe('1');
    expect(within(tile('Open cases')).getByRole('link').getAttribute('href')).toBe('/intelligence/cases?status=open');
    expect(within(tile('Publications scheduled')).getByRole('link').getAttribute('href')).toBe('/publishing?status=queued');
    // Two publications in the last 7 days, one in the 7 before.
    const published = tile('Published in the last 7 days');
    expect(published.querySelector('.thy-kpi__value')!.textContent).toBe('2');
    expect(within(published).getByText(/Up 1 against the 7 days before/)).toBeTruthy();

    // The activity chart: a table equivalent with a row per day and the incident declared as a note.
    const table = screen.getByRole('table', { name: 'Activity per day' });
    expect(within(table).getAllByRole('row')).toHaveLength(31);
    for (const h of ['Observations', 'Alerts raised', 'Publications']) expect(within(table).getByRole('columnheader', { name: h })).toBeTruthy();
    expect(within(table).getByText('INC-7 declared')).toBeTruthy();
    expect(document.body.textContent).toMatch(/Observations: latest 5/);

    // The timeline of the latest open incident, oldest first, and its link.
    const timeline = screen.getByRole('region', { name: 'Latest incident' });
    const items = within(timeline).getAllByRole('listitem');
    expect(items[0]!.textContent).toMatch(/Declared by the duty officer/);
    expect(items[1]!.textContent).toMatch(/Statement on the radio/);

    // Capacity: a meter with its state in words.
    expect(screen.getByRole('meter').getAttribute('aria-valuetext')).toMatch(/45 of 50 \(90%\), Alert threshold reached/);
    // Analytics: read for the same 30 days as the chart.
    expect(r.calls.some((c) => c.path === '/analytics/overview' && c.query.get('period') === 'last_30_days')).toBe(true);
    expect(await axeViolations()).toEqual([]);
  });

  it('Enter on a chart point opens the list behind that series', async () => {
    renderApp('/', routes());
    await waitFor(() => expect(document.querySelector('[data-synthetic="dashboard-ready"]')).not.toBeNull());
    const svg = screen.getByRole('img', { name: /Activity per day/ });
    svg.focus();
    await userEvent.keyboard('{End}{ArrowDown}{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Alerts' })).toBeTruthy();
  });

  it('a part that fails says so with its reference, the others still show', async () => {
    renderApp('/', routes({ 'GET /commercial/capacity': () => problem(500, 'server.error') }));
    await waitFor(() => expect(document.querySelector('[data-synthetic="dashboard-ready"]')).not.toBeNull());
    const capacity = screen.getByRole('region', { name: 'Capacity against your licence' });
    expect(within(capacity).getByRole('alert').textContent).toMatch(/req-problem-7/);
    expect(screen.getByRole('table', { name: 'Activity per day' })).toBeTruthy();
  });

  it('the list screens open with the filter of the link that led there', async () => {
    renderApp('/intelligence/alerts?status=escalated', routes());
    const select = await screen.findByLabelText('Status');
    expect((select as HTMLSelectElement).value).toBe('escalated');
  });

  it('the wallboard offers full screen where the browser allows it', async () => {
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true });
    const request = vi.fn(async () => undefined);
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { configurable: true, value: request });
    try {
      renderApp('/wallboard', routes());
      await userEvent.click(await screen.findByRole('button', { name: 'Full screen' }));
      expect(request).toHaveBeenCalled();
    } finally {
      delete (document as { fullscreenEnabled?: boolean }).fullscreenEnabled;
      delete (HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen;
    }
  });

  it('the wallboard: read-only, the same session, and it reads everything again every minute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const r = renderApp('/wallboard', routes());
    await waitFor(() => expect(document.querySelector('[data-synthetic="dashboard-ready"]')).not.toBeNull());
    expect(screen.getByRole('heading', { level: 1, name: 'Operations wallboard' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to the dashboard' }).getAttribute('href')).toBe('/');
    // Read-only: no review or decision actions, no wallboard link to itself.
    expect(screen.queryByRole('link', { name: 'Wallboard' })).toBeNull();
    const reads = () => r.calls.filter((c) => c.path === '/intelligence/alerts').length;
    const before = reads();
    await act(async () => { vi.advanceTimersByTime(WALLBOARD_REFRESH_MS); });
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    // Every read goes with the person's own session and names the workspace; no other credential.
    expect(r.calls.every((c) => c.method === 'GET')).toBe(true);
    expect(new Set(r.calls.map((c) => c.headers.get('authorization'))).size).toBe(1);
    expect(await axeViolations()).toEqual([]);
  });
});
