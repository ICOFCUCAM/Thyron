import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError } from '@thyron/web-core';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import ar from '../gallery/messages/ar.json' with { type: 'json' };
import en from '../gallery/messages/en.json' with { type: 'json' };
import fr from '../gallery/messages/fr.json' with { type: 'json' };
import { ChartsShowcase } from '../gallery/ChartsShowcase.js';
import {
  AreaChart, BarChart, CalendarMonth, countByDay, Donut, Heatmap, KpiRow, KpiTile, lastDays, LineChart, loadWorldMap, Meter, ThyronProvider, Timeline, WorldMap,
  type WorldMapData,
} from '../src/index.js';
import { arcPath, bands, daysBetween, linearScale, linePath, niceTicks, quantile, stack } from '../src/charts/scale.js';
import { axeViolations, localeFor, renderIn } from './support/render.js';

const DAYS = ['2027-03-01', '2027-03-02', '2027-03-03'];
const SERIES = [{ id: 'a', label: 'Alpha', values: [1, 5, 3] }, { id: 'b', label: 'Beta', values: [2, null, 4] }];
const MAP: WorldMapData = {
  width: 1000, height: 440,
  regions: [
    { code: 'GH', d: 'M490 200L500 200L500 220Z', x: 495, y: 210, b: [490, 200, 500, 220] },
    { code: 'KE', d: 'M590 230L600 230L600 250Z', x: 595, y: 240, b: [590, 230, 600, 250] },
    { code: null, d: 'M10 10L20 10L20 20Z', x: 15, y: 15, b: [10, 10, 20, 20] },
  ],
};

/** The hidden table equivalent of a chart, by its caption. */
function dataTable(name: RegExp | string) {
  return screen.getByRole('table', { name });
}

describe('chart geometry', () => {
  it('nice ticks, scales and bands', () => {
    expect(niceTicks(0, 47, 4)).toEqual([0, 20, 40, 60]);
    expect(niceTicks(0, 47, 5)).toEqual([0, 10, 20, 30, 40, 50]);
    expect(niceTicks(0, 3, 4, true)).toEqual([0, 1, 2, 3]);
    const y = linearScale([0, 50], [100, 0]);
    expect(y(0)).toBe(100);
    expect(y.domain).toEqual([0, 60]);
    expect(y(60)).toBe(0);
    const b = bands(2, 0, 100, 0);
    expect(b.map((x) => x.center)).toEqual([25, 75]);
    // Right to left: the bands run from the end edge.
    expect(bands(2, 100, 0, 0).map((x) => x.center)).toEqual([75, 25]);
  });

  it('a missing value breaks the line instead of drawing zero', () => {
    expect(linePath([0, 10, 20], [5, null, 7])).toBe('M0 5M20 7');
    expect(stack([[1, 2], [3, null]])).toEqual([[[0, 1], [0, 2]], [[1, 4], [2, 2]]]);
  });

  it('arcs, quantiles, days and counts per day in the reader time zone', () => {
    expect(arcPath(50, 50, 40, 20, 0, Math.PI)).toMatch(/^M50 10A40 40 0 0 1 50 90L50 70A20 20 0 0 0 50 30Z$/);
    expect([quantile(0, 10), quantile(1, 10), quantile(10, 10), quantile(null, 10)]).toEqual([0, 1, 5, 0]);
    expect(daysBetween('2027-02-27', '2027-03-01')).toEqual(['2027-02-27', '2027-02-28', '2027-03-01']);
    expect(lastDays('2027-03-01', 2)).toEqual(['2027-02-28', '2027-03-01']);
    const key = (v: string) => v.slice(0, 10);
    expect(countByDay(['2027-03-01T10:00:00Z', '2027-03-01T11:00:00Z', null, '2026-01-01T00:00:00Z'], ['2027-02-28', '2027-03-01'], key)).toEqual([0, 2]);
    // A list cut by its page limit: the days it no longer covers are unknown, not zero.
    expect(countByDay([], ['2027-02-28', '2027-03-01'], key, '2027-03-01')).toEqual([null, 0]);
  });
});

describe('line and area charts', () => {
  it('draw a table equivalent, a text summary and a legend; annotations are in all three', () => {
    renderIn('en', <LineChart title="Volume" categories={DAYS} series={SERIES} annotations={[{ at: '2027-03-02', label: 'Statement issued' }]} />);
    const table = dataTable('Volume');
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(within(table).getByRole('columnheader', { name: 'Alpha' })).toBeTruthy();
    expect(within(table).getByText('Statement issued')).toBeTruthy();
    expect(within(table).getAllByText('no data')).toHaveLength(1);
    const svg = screen.getByRole('img', { name: /Chart: Volume/ });
    const summary = document.getElementById(svg.getAttribute('aria-describedby')!)!.textContent!;
    expect(summary).toMatch(/2 series over 3 points/);
    expect(summary).toMatch(/Alpha: latest 3; highest 5 on Mar 2, 2027; lowest 1 on Mar 1, 2027/);
    expect(summary).toMatch(/Note on Mar 2, 2027: Statement issued/);
    expect(screen.getByRole('list', { name: 'Legend' })).toBeTruthy();
    // Lines after the first are dashed, so they differ without colour.
    expect(document.querySelectorAll('path.thy-chart__line.thy-chart-dash-1')).toHaveLength(1);
  });

  it('the keyboard reads each point (no hover needed), Enter opens the records behind it', async () => {
    const onActivate = vi.fn();
    renderIn('en', <LineChart title="Volume" categories={DAYS} series={SERIES} onActivate={onActivate} />);
    const svg = screen.getByRole('img', { name: /Chart: Volume/ });
    svg.focus();
    await userEvent.keyboard('{ArrowRight}');
    const readout = document.querySelector('.thy-chart__readout')!;
    expect(readout.getAttribute('aria-live')).toBe('polite');
    expect(readout.textContent).toMatch(/Mar 1, 2027.*Alpha: 1.*Beta: 2/);
    await userEvent.keyboard('{End}');
    expect(readout.textContent).toMatch(/Mar 3, 2027/);
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(onActivate).toHaveBeenCalledWith('2027-03-03', 'b');
    await userEvent.keyboard('{Escape}');
    expect(readout.textContent).toMatch(/arrow keys/);
  });

  it('"View as table" shows the table and says so', async () => {
    renderIn('en', <AreaChart stacked title="Share" categories={DAYS} series={SERIES} />);
    const button = screen.getByRole('button', { name: 'View as table' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(dataTable('Share').closest('.thy-visually-hidden')).not.toBeNull();
    await userEvent.click(button);
    expect(screen.getByRole('button', { name: 'Hide table' }).getAttribute('aria-expanded')).toBe('true');
    expect(dataTable('Share').closest('.thy-visually-hidden')).toBeNull();
    // The shown table scrolls in its own keyboard-reachable region.
    expect(screen.getAllByRole('region', { name: 'Share' })).toHaveLength(2);
  });

  it('loading, empty and error states', () => {
    const { unmount } = renderIn('en', <LineChart title="A" loading categories={[]} series={[]} />);
    expect(screen.getByRole('status').textContent).toMatch(/Loading/);
    expect(screen.getByRole('region', { name: 'A' }).getAttribute('aria-busy')).toBe('true');
    unmount();
    const r2 = renderIn('en', <LineChart title="B" categories={DAYS} series={[{ id: 'x', label: 'X', values: [null, null, null] }]} emptyTitle="Nothing yet" />);
    expect(screen.getByRole('heading', { name: 'Nothing yet' })).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    r2.unmount();
    const retry = vi.fn();
    renderIn('en', <LineChart title="C" error={new ApiError({ code: 'server.error', status: 500, title: 'x', requestId: 'req-9' })} onRetry={retry} categories={[]} series={[]} />);
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('server.error')).toBeTruthy();
    expect(within(alert).getByText('req-9')).toBeTruthy();
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
  });

  it('right to left: time runs from the right, the arrow keys follow, and nothing has an inline style', async () => {
    renderIn('ar', <LineChart title="حجم" categories={DAYS} series={SERIES} />);
    const labels = [...document.querySelectorAll('svg text.thy-chart__axis-text')].filter((n) => n.getAttribute('y') !== null && n.getAttribute('dy') === null);
    const xs = labels.map((n) => Number(n.getAttribute('x')));
    expect(xs[0]!).toBeGreaterThan(xs[xs.length - 1]!);
    expect(document.body.querySelectorAll('[style]')).toHaveLength(0);
    screen.getByRole('img').focus();
    await userEvent.keyboard('{ArrowLeft}');
    // ArrowLeft moves forward in time right to left: the first day.
    expect(document.querySelector('.thy-chart__readout')!.textContent).toMatch(/Alpha: 1Beta: 2/);
    // Dates in the reader's language and calendar order.
    expect(dataTable('حجم').textContent).toContain(new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(Date.UTC(2027, 2, 1, 12))));
  });
});

describe('bar chart', () => {
  const props = { title: 'Health', categories: ['w1', 'w2'], formatCategory: (c: string) => (c === 'w1' ? 'Comms' : 'Desk'), stacked: true, orientation: 'horizontal' as const,
    series: [{ id: 'ok', label: 'Completed', values: [3, 1], tone: 'success' as const }, { id: 'bad', label: 'Failed', values: [1, 0], tone: 'danger' as const }] };

  it('stacked: a total column, summary per category, textures on every second series, status in words', () => {
    renderIn('en', <BarChart {...props} />);
    const table = dataTable('Health');
    expect(within(table).getByRole('columnheader', { name: 'Total' })).toBeTruthy();
    expect(within(within(table).getByRole('rowheader', { name: 'Comms' }).closest('tr')!).getAllByRole('cell').map((c) => c.textContent)).toEqual(['3', '1', '4']);
    expect(document.body.textContent).toMatch(/Comms: Completed 3 and Failed 1/);
    expect(document.querySelectorAll('path.thy-chart__texture').length).toBe(1);
    expect(within(screen.getByRole('list', { name: 'Legend' })).getByText('Failed')).toBeTruthy();
  });

  it('horizontal: Up and Down move between rows; Enter drills down', async () => {
    const onActivate = vi.fn();
    renderIn('en', <BarChart {...props} onActivate={onActivate} />);
    screen.getByRole('img').focus();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    expect(document.querySelector('.thy-chart__readout')!.textContent).toMatch(/Desk.*Total: 1/);
    await userEvent.keyboard('{ArrowRight}{Enter}');
    expect(onActivate).toHaveBeenCalledWith('w2', 'bad');
  });

  it('grouped and vertical, right to left: the first category is on the right', () => {
    renderIn('ar', <BarChart title="أسبوع" categories={DAYS} series={SERIES} />);
    const bars = [...document.querySelectorAll('path.thy-chart__bar')].map((p) => Number(/^M([\d.]+)/.exec(p.getAttribute('d')!)![1]));
    expect(bars[0]!).toBeGreaterThan(bars[bars.length - 1]!);
    expect(document.body.querySelectorAll('[style]')).toHaveLength(0);
  });
});

describe('KPI tile and sparkline', () => {
  it('the figure, the change in words with its judgement, and the trend as text and table', () => {
    renderIn('en', (
      <KpiRow label="Key figures">
        <KpiTile label="Open alerts" value={14} previous={11} goodDirection="down" comparison="against last week" trend={{ categories: DAYS, values: [2, 6, 4] }} action={<a href="/alerts">View</a>} />
        <KpiTile label="Impressions" value={null} unavailable="Not reported" />
      </KpiRow>
    ));
    const tile = screen.getByRole('listitem', { name: 'Open alerts' });
    expect(within(tile).getByText('14')).toBeTruthy();
    expect(within(tile).getByText(/Up 3 against last week/).closest('.thy-kpi__delta--bad')).not.toBeNull();
    expect(within(tile).getByText(/Trend from Mar 1, 2027 to Mar 3, 2027: from 2 to 4; highest 6 on Mar 2, 2027/)).toBeTruthy();
    expect(within(tile).getByRole('table', { name: 'Trend: Open alerts' })).toBeTruthy();
    expect(tile.querySelector('svg.thy-sparkline')!.getAttribute('aria-hidden')).toBe('true');
    expect(within(screen.getByRole('listitem', { name: 'Impressions' })).getByText('Not reported')).toBeTruthy();
  });
});

describe('donut and meter', () => {
  it('donut: every part named with value and share; arrow keys read each part', async () => {
    renderIn('en', <Donut title="Customers" totalLabel="customers" items={[{ id: 'a', label: 'Active', value: 3, tone: 'success' }, { id: 'o', label: 'Onboarding', value: 1 }, { id: 'z', label: 'Zero', value: 0 }]} />);
    expect(screen.getAllByText('75%').length).toBeGreaterThan(0);
    expect(within(dataTable('Customers')).getAllByRole('row')).toHaveLength(3);
    screen.getByRole('img').focus();
    await userEvent.keyboard('{ArrowRight}{ArrowRight}');
    expect(document.querySelector('.thy-chart__readout')!.textContent).toMatch(/Onboarding.*1 · 25%/);
  });

  it('meter: role meter with the value in words, the alert and limit states in words, and no limit', () => {
    renderIn('en', <Meter title="Capacity" items={[
      { id: 'u', label: 'Members', used: 45, limit: 50, alertPct: 80 },
      { id: 'a', label: 'AI', used: 10, limit: 10, alertPct: 90, hard: true },
      { id: 'n', label: 'API', used: 7, limit: null },
    ]} />);
    const meters = screen.getAllByRole('meter');
    expect(meters.map((m) => m.getAttribute('aria-valuetext'))).toEqual(['45 of 50 (90%), Alert threshold reached', '10 of 10 (100%), Limit reached', '7 used']);
    expect(screen.getByText(/Limit reached · use stops at the limit/)).toBeTruthy();
    expect(within(dataTable('Capacity')).getAllByText('No limit').length).toBeGreaterThan(0);
  });
});

describe('heatmap', () => {
  it('a grid on one hue, the peak in the summary, two-dimensional keyboard reading', async () => {
    renderIn('en', <Heatmap title="Volume" columns={DAYS} rows={[{ key: 'r', label: 'Radio' }, { key: 'p', label: 'Press' }]} values={[[1, 2, 3], [0, 9, null]]} />);
    expect(document.body.textContent).toMatch(/Highest: Press, Mar 2, 2027, 9/);
    expect(document.querySelectorAll('rect.thy-heatmap__q5')).toHaveLength(2); // the cell and the scale swatch
    screen.getByRole('img').focus();
    await userEvent.keyboard('{ArrowRight}{ArrowDown}{ArrowRight}');
    expect(document.querySelector('.thy-chart__readout')!.textContent).toMatch(/Press.*Mar 2, 2027: 9/);
    expect(within(dataTable('Volume')).getAllByText('—')).toHaveLength(1);
  });
});

describe('timeline', () => {
  it('events oldest first, each with its time and status in words; the table has the same', () => {
    renderIn('en', <Timeline title="Incident" events={[
      { id: '2', title: 'Published', at: '2027-03-01T10:20:00Z', tone: 'info' },
      { id: '1', title: 'Alert raised', detail: 'Rose 3×', at: '2027-03-01T09:12:00Z', tone: 'warning' },
    ]} />);
    const items = within(screen.getByRole('region', { name: 'Incident' })).getAllByRole('listitem');
    expect(items.map((i) => i.querySelector('.thy-timeline__title')!.textContent)).toEqual(['Alert raised', 'Published']);
    expect(items[0]!.querySelector('time')!.getAttribute('dateTime')).toBe('2027-03-01T09:12:00Z');
    expect(document.body.textContent).toMatch(/2 events from .* Latest: Published/);
    expect(within(dataTable('Incident')).getAllByRole('row')).toHaveLength(3);
  });
});

describe('calendar month', () => {
  it('lays the month out in the reader week, lists the day events as links, counts the rest, and changes month', async () => {
    const onMonth = vi.fn();
    renderIn('fr', <CalendarMonth title="Publications" month="2027-03" today="2027-03-01" onMonthChange={onMonth} perDay={1} events={[
      { id: 'a', at: '2027-03-12T09:00:00Z', title: 'Avis', renderLink: (c) => <a href="/jobs/a">{c}</a> },
      { id: 'b', at: '2027-03-12T10:00:00Z', title: 'Rappel' },
      { id: 'x', at: '2027-04-02T10:00:00Z', title: 'Hors mois' },
    ]} />);
    const grid = screen.getByRole('table', { name: /^mars 2027$/ });
    // French weeks start on Monday: 1 March 2027 is a Monday, so it is the first cell.
    expect(within(grid).getAllByRole('columnheader')[0]!.textContent).toMatch(/lun/);
    expect(within(grid).getAllByRole('cell')[0]!.getAttribute('aria-current')).toBe('date');
    expect(within(grid).getByRole('link', { name: /Avis/ }).getAttribute('href')).toBe('/jobs/a');
    expect(within(grid).getByText('1 de plus')).toBeTruthy();
    expect(within(grid).queryByText(/Hors mois/)).toBeNull();
    expect(document.body.textContent).toMatch(/mars 2027 : 2 programmé/);
    await userEvent.click(screen.getByRole('button', { name: /Mois suivant/ }));
    expect(onMonth).toHaveBeenCalledWith('2027-04');
  });
});

describe('world map', () => {
  it('bundles the Natural Earth boundaries with ISO codes and no names', async () => {
    const data = await loadWorldMap();
    expect(data.regions.length).toBeGreaterThan(150);
    expect(data.regions.some((r) => r.code === 'GH')).toBe(true);
    expect(JSON.stringify(data.regions[0])).not.toMatch(/name/i);
    const raw = readFileSync(join(__dirname, '..', 'src', 'charts', 'map', 'world-110m.json'), 'utf8');
    expect(raw).toMatch(/Natural Earth.*public domain/);
    expect(raw).not.toMatch(/https?:\/\/(?!www\.naturalearthdata\.com)/);
  });

  it('choropleth and clustered points, names in the reader language, places too small to draw are said', async () => {
    renderIn('fr', <WorldMap title="Déploiements" valueLabel="Environnements" pointLabel="Déploiements" data={MAP}
      regions={[{ code: 'GH', value: 2, statusLabel: 'Pris en charge' }, { code: 'KE', value: 1 }]}
      points={[{ id: '1', code: 'GH', label: 'shared-01', tone: 'success' }, { id: '2', code: 'GH', label: 'dedicated-02', tone: 'warning' }, { id: '3', code: 'SG', label: 'sg-01' }]} />);
    const table = dataTable('Déploiements');
    expect(within(table).getByRole('rowheader', { name: 'Ghana' })).toBeTruthy();
    expect(within(table).getByText('shared-01 et dedicated-02')).toBeTruthy();
    expect(document.body.textContent).toMatch(/Trop petit pour être dessiné à cette échelle : Singapour/);
    // Two deployments in one country: one marker with its count, drawn with the worse status's shape.
    const cluster = document.querySelector('g.thy-map__point')!;
    expect(cluster.classList.contains('thy-chart-tone-warning')).toBe(true);
    expect(cluster.querySelector('text')!.textContent).toBe('2');
    screen.getByRole('img').focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(document.querySelector('.thy-chart__readout')!.textContent).toMatch(/Ghana.*Environnements : 2|Ghana.*Environnements: 2/);
    expect(document.body.querySelectorAll('[style]')).toHaveLength(0);
  });

  it('loads the boundaries itself when none are given', async () => {
    renderIn('en', <WorldMap title="Map" valueLabel="Count" regions={[{ code: 'KE', value: 1 }]} />);
    await waitFor(() => expect(screen.getByRole('img', { name: /Chart: Map/ })).toBeTruthy());
  });
});

describe('the charts gallery', () => {
  for (const language of ['en', 'fr', 'ar'] as const) {
    it(`axe-core finds no violations, in ${language}`, async () => {
      await act(async () => {
        render(<ThyronProvider locale={localeFor(language)} catalogues={{ en, fr, ar }}><ChartsShowcase mapData={MAP} /></ThyronProvider>);
      });
      expect(await axeViolations()).toEqual([]);
      expect(document.body.querySelectorAll('[style]')).toHaveLength(0);
    });
  }

  it('every chart frame offers the table and a summary', async () => {
    await act(async () => {
      render(<ThyronProvider locale={localeFor('en')} catalogues={{ en, fr, ar }}><ChartsShowcase mapData={MAP} /></ThyronProvider>);
    });
    const ready = document.querySelectorAll('.thy-chart[data-state="ready"]');
    expect(ready.length).toBeGreaterThanOrEqual(10);
    for (const frame of ready) expect(frame.querySelector('table'), frame.querySelector('h2')?.textContent ?? '').not.toBeNull();
  });
});
