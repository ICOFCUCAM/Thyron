// Every chart of @thyron/ui on one page (gallery ?page=charts), for review and
// for the chart tests. The figures, places and events are sample data, not defaults.
import { ApiError } from '@thyron/web-core';
import { BadgeCheck, CircleAlert, Megaphone, Siren } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  AreaChart, BarChart, CalendarMonth, Donut, Heatmap, KpiRow, KpiTile, LineChart, Meter, Timeline, useI18n, WorldMap, daysBetween,
  type WorldMapData,
} from '../src/index.js';

export const SAMPLE_DAYS = daysBetween('2027-02-01', '2027-03-02');
const wave = (phase: number, base: number, amp: number) => SAMPLE_DAYS.map((_, i) => Math.round(base + amp * Math.sin(i / 4.2 + phase) + (i % 3)));
export const SAMPLE_SERIES = [
  { id: 'water', key: 'gallery.chart.water', values: wave(0, 30, 14) },
  { id: 'election', key: 'gallery.chart.election', values: wave(2, 26, 10) },
  { id: 'health', key: 'gallery.chart.health', values: wave(4, 22, 12) },
];
const WEEK = daysBetween('2027-02-24', '2027-03-02');

export function ChartsShowcase({ mapData, toolbar }: { mapData?: WorldMapData; toolbar?: ReactNode }) {
  const { t } = useI18n();
  const [month, setMonth] = useState('2027-03');
  const series = SAMPLE_SERIES.map((s, i) => ({ id: s.id, label: t(s.key), values: s.values, slot: i }));
  return (
    <main className="gallery-charts" id="thy-main">
      <h1>{t('gallery.charts.title')}</h1>
      {toolbar}
      <KpiRow label={t('gallery.charts.kpis')}>
        <KpiTile label={t('gallery.chart.openAlerts')} value={14} previous={11} goodDirection="down" comparison={t('gallery.chart.vsPrevious')} trend={{ categories: SAMPLE_DAYS.slice(-14), values: SAMPLE_SERIES[0]!.values.slice(-14) }} slot={1} />
        <KpiTile label={t('gallery.chart.activeIncidents')} value={2} previous={2} goodDirection="down" comparison={t('gallery.chart.vsPrevious')} detail={t('gallery.chart.severityDetail')} trend={{ categories: SAMPLE_DAYS.slice(-14), values: SAMPLE_SERIES[2]!.values.slice(-14).map((v) => v % 4) }} slot={2} />
        <KpiTile label={t('gallery.chart.casesInReview')} value={9} previous={12} goodDirection="down" comparison={t('gallery.chart.vsPrevious')} trend={{ categories: SAMPLE_DAYS.slice(-14), values: SAMPLE_SERIES[1]!.values.slice(-14) }} slot={0} />
        <KpiTile label={t('gallery.chart.scheduled')} value={6} detail={t('gallery.chart.nextIn')} trend={{ categories: SAMPLE_DAYS.slice(-14), values: SAMPLE_SERIES[0]!.values.slice(-14).reverse() }} slot={5} />
      </KpiRow>
      <div className="gallery-chart-grid">
        <LineChart className="gallery-wide" title={t('gallery.chart.narrativeVolume')} description={t('gallery.chart.narrativeVolumeHelp')}
          categories={SAMPLE_DAYS} series={series} integer annotations={[{ at: '2027-02-19', label: t('gallery.chart.statementIssued') }]} />
        <Timeline title={t('gallery.chart.timeline')} description={t('gallery.chart.timelineHelp')} events={[
          { id: 'e1', title: t('gallery.chart.alertRaised'), detail: t('gallery.chart.alertRaisedDetail'), at: '2027-03-01T09:12:00Z', tone: 'warning', icon: <CircleAlert /> },
          { id: 'e2', title: t('gallery.chart.incidentOpened'), detail: t('gallery.chart.incidentOpenedDetail'), at: '2027-03-01T09:40:00Z', tone: 'danger', icon: <Siren /> },
          { id: 'e3', title: t('gallery.chart.statementApproved'), detail: t('gallery.chart.statementApprovedDetail'), at: '2027-03-01T10:05:00Z', tone: 'success', icon: <BadgeCheck /> },
          { id: 'e4', title: t('gallery.chart.published'), detail: t('gallery.chart.publishedDetail'), at: '2027-03-01T10:20:00Z', tone: 'info', icon: <Megaphone /> },
        ]} />
        <BarChart title={t('gallery.chart.publishingHealth')} orientation="horizontal" stacked integer
          categories={['ws-a', 'ws-b', 'ws-c']} formatCategory={(c) => t(`gallery.chart.${c}`)}
          series={[
            { id: 'completed', label: t('ui.status.completed'), values: [18, 9, 4], tone: 'success' },
            { id: 'queued', label: t('ui.status.queued'), values: [5, 2, 1], tone: 'info' },
            { id: 'ambiguous', label: t('ui.status.ambiguous'), values: [1, 0, 0], tone: 'warning' },
            { id: 'failed', label: t('ui.status.failed'), values: [2, 1, 0], tone: 'danger' },
          ]} />
        <BarChart title={t('gallery.chart.weekly')} integer categories={WEEK} series={series.slice(0, 2).map((s) => ({ ...s, values: s.values.slice(-7) }))} />
        <AreaChart title={t('gallery.chart.stacked')} stacked integer categories={SAMPLE_DAYS.slice(-14)} series={series.map((s) => ({ ...s, values: s.values.slice(-14) }))} />
        <Donut title={t('gallery.chart.customers')} totalLabel={t('gallery.chart.customersUnit')} items={[
          { id: 'active', label: t('ui.status.active'), value: 12, tone: 'success' },
          { id: 'onboarding', label: t('ui.status.onboarding'), value: 3, tone: 'info' },
          { id: 'suspended', label: t('ui.status.suspended'), value: 1, tone: 'warning' },
        ]} />
        <Meter title={t('gallery.chart.capacity')} items={[
          { id: 'seats', label: t('gallery.chart.seats'), used: 42, limit: 50, alertPct: 80 },
          { id: 'ai', label: t('gallery.chart.aiTasks'), note: t('gallery.chart.perMonth'), used: 1800, limit: 2000, alertPct: 90, hard: true },
          { id: 'storage', label: t('gallery.chart.accounts'), used: 4, limit: 20, alertPct: 80 },
          { id: 'api', label: t('gallery.chart.apiCalls'), used: 5200, limit: null },
        ]} />
        <Heatmap title={t('gallery.chart.heatmap')} columns={WEEK}
          rows={[{ key: 'radio', label: t('gallery.chart.radio') }, { key: 'press', label: t('gallery.chart.press') }, { key: 'social', label: t('gallery.chart.social') }]}
          values={[[3, 5, 2, 0, 7, 9, 4], [1, 2, 2, 3, 1, 0, null], [12, 18, 9, 14, 22, 30, 16]]} />
        <CalendarMonth className="gallery-wide" title={t('gallery.chart.calendar')} month={month} onMonthChange={setMonth} today="2027-03-01" events={[
          { id: 'c1', at: '2027-03-01T09:00:00Z', title: t('gallery.chart.ev1'), statusLabel: t('ui.status.queued') },
          { id: 'c2', at: '2027-03-01T15:30:00Z', title: t('gallery.chart.ev2'), statusLabel: t('ui.status.queued') },
          { id: 'c3', at: '2027-03-04T08:00:00Z', title: t('gallery.chart.ev3'), statusLabel: t('ui.status.queued') },
          { id: 'c4', at: '2027-03-12T12:00:00Z', title: t('gallery.chart.ev1'), statusLabel: t('ui.status.failed'), tone: 'danger' },
          { id: 'c5', at: '2027-03-12T13:00:00Z', title: t('gallery.chart.ev2'), statusLabel: t('ui.status.queued') },
          { id: 'c6', at: '2027-03-12T14:00:00Z', title: t('gallery.chart.ev3'), statusLabel: t('ui.status.queued') },
          { id: 'c7', at: '2027-03-12T16:00:00Z', title: t('gallery.chart.ev1'), statusLabel: t('ui.status.queued') },
        ]} />
        <WorldMap className="gallery-wide" title={t('gallery.chart.map')} valueLabel={t('gallery.chart.environments')} pointLabel={t('gallery.chart.deployments')} data={mapData}
          regions={[{ code: 'GH', value: 2, statusLabel: t('ui.status.supported') }, { code: 'KE', value: 1, statusLabel: t('ui.status.supported') }, { code: 'SN', value: 1, statusLabel: t('ui.status.pending') }, { code: 'FR', value: 0, statusLabel: t('ui.status.pending') }]}
          points={[{ id: 'd1', code: 'GH', label: 'shared-01', tone: 'success' }, { id: 'd2', code: 'GH', label: 'dedicated-02', tone: 'warning' }, { id: 'd3', code: 'KE', label: 'private-03', tone: 'success' }]} />
        <LineChart title={t('gallery.chart.loading')} loading categories={[]} series={[]} />
        <LineChart title={t('gallery.chart.emptyTitle')} categories={[]} series={[]} />
        <BarChart title={t('gallery.chart.errorTitle')} error={new ApiError({ code: 'server.error', status: 500, title: 'Server error', requestId: 'req-7c1d' })} onRetry={() => undefined} categories={[]} series={[]} />
      </div>
    </main>
  );
}
