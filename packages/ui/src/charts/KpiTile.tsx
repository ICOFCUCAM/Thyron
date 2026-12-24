import { useId, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { Skeleton } from '../components/Spinner.js';
import { cx } from '../components/util.js';
import { ChartTable, seriesClass, type ChartTone } from './ChartFrame.js';
import { categoryFormat, kindOf } from './format.js';
import { linePath, linearScale, pointPositions } from './scale.js';

export interface SparklineProps {
  values: readonly (number | null)[];
  slot?: number;
  tone?: ChartTone;
  width?: number;
  height?: number;
}

/** A small trend line with no axes; decorative (the tile states the figures in words and in its table). */
export function Sparkline({ values, slot, tone, width = 120, height = 32 }: SparklineProps) {
  const { locale } = useI18n();
  const rtl = locale.direction === 'rtl';
  const finite = values.filter((v): v is number => v !== null);
  if (finite.length < 2) return null;
  const y = linearScale(finite, [height - 3, 3], { fromZero: false, ticks: 2 });
  const xs = pointPositions(values.length, rtl ? width - 2 : 2, rtl ? 2 : width - 2);
  const li = values.length - 1 - [...values].reverse().findIndex((v) => v !== null);
  return (
    <svg className="thy-sparkline" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
      <path className={cx('thy-chart__line', seriesClass({ slot, tone }, 0))} d={linePath(xs, values.map((v) => (v === null ? null : y(v))))} />
      <circle className={cx('thy-chart__dot', seriesClass({ slot, tone }, 0))} cx={xs[li]} cy={y(values[li]!)} r="2.5" />
    </svg>
  );
}

export interface KpiTileProps {
  label: ReactNode;
  /** The figure; null when it is not known (shown as a dash, with `unavailable` saying why). */
  value: number | null;
  formatValue?: (v: number) => string;
  /** The same figure for the previous period, for the change. */
  previous?: number | null;
  /** Which way is good: an increase in open alerts is not. `none` shows the change without judging it. */
  goodDirection?: 'up' | 'down' | 'none';
  /** The period the change compares against, in words ("against the previous 7 days"). */
  comparison?: string;
  /** A short line under the figure ("1 at severity 2"). */
  detail?: ReactNode;
  /** The trend for the sparkline, oldest first, with its categories (days) for the table. */
  trend?: { categories: readonly string[]; values: readonly (number | null)[] };
  slot?: number;
  tone?: ChartTone;
  /** A link to the records behind the figure. */
  action?: ReactNode;
  loading?: boolean;
  error?: unknown;
  unavailable?: ReactNode;
  className?: string;
}

/** A key figure with its change against the previous period and a sparkline; a list item of a KpiRow. */
export function KpiTile(p: KpiTileProps) {
  const { t, fmt } = useI18n();
  const id = useId();
  const fv = p.formatValue ?? ((v: number) => fmt.number(v));
  const delta = p.value !== null && p.previous !== null && p.previous !== undefined ? p.value - p.previous : null;
  const dir = delta === null ? null : delta > 0 ? 'up' : delta < 0 ? 'down' : 'same';
  const judgement = dir === null || dir === 'same' || !p.goodDirection || p.goodDirection === 'none' ? 'neutral' : dir === p.goodDirection ? 'good' : 'bad';
  const deltaText = delta === null ? null : dir === 'same'
    ? t('ui.chart.kpi.same', { comparison: p.comparison ?? '' })
    : t(dir === 'up' ? 'ui.chart.kpi.up' : 'ui.chart.kpi.down', { change: fv(Math.abs(delta)), comparison: p.comparison ?? '' });
  const kind = p.trend ? kindOf(p.trend.categories) : 'label';
  const cf = categoryFormat(fmt, kind);
  const known = p.trend ? p.trend.values.map((v, i) => ({ v, i })).filter((x): x is { v: number; i: number } => x.v !== null) : [];
  const peak = known.length ? known.reduce((a, b) => (b.v > a.v ? b : a)) : null;
  const trendSummary = p.trend && known.length >= 2 && peak ? t('ui.chart.kpi.trendSummary', {
    first: cf.long(p.trend.categories[known[0]!.i]!), last: cf.long(p.trend.categories[known[known.length - 1]!.i]!),
    from: fv(known[0]!.v), to: fv(known[known.length - 1]!.v), max: fv(peak.v), maxAt: cf.long(p.trend.categories[peak.i]!),
  }) : null;
  return (
    <li className={cx('thy-kpi', p.className)} aria-labelledby={id} aria-busy={p.loading || undefined}>
      <p className="thy-kpi__label" id={id}>{p.label}</p>
      {p.loading ? <Skeleton shape="heading" /> : (
        <p className="thy-kpi__value">{p.value === null ? <span aria-label={t('ui.chart.noData')}>—</span> : fv(p.value)}</p>
      )}
      <div className="thy-kpi__foot">
        <div className="thy-kpi__text">
          {p.error ? <p className="thy-kpi__detail thy-kpi__detail--error">{t('ui.chart.error')}</p> : null}
          {!p.error && p.value === null && p.unavailable ? <p className="thy-kpi__detail">{p.unavailable}</p> : null}
          {deltaText && (
            <p className={cx('thy-kpi__delta', `thy-kpi__delta--${judgement}`)}>
              <span className="thy-kpi__arrow" aria-hidden="true">{dir === 'up' ? '▲' : dir === 'down' ? '▼' : '■'}</span> {deltaText}
            </p>
          )}
          {p.detail && <p className="thy-kpi__detail">{p.detail}</p>}
          {p.action && <p className="thy-kpi__action">{p.action}</p>}
        </div>
        {p.trend && !p.loading && <Sparkline values={p.trend.values} slot={p.slot} tone={p.tone} />}
      </div>
      {p.trend && !p.loading && trendSummary && <p className="thy-visually-hidden">{trendSummary}</p>}
      {p.trend && !p.loading && p.trend.values.length > 0 && (
        <ChartTable
          shown={false}
          caption={t('ui.chart.kpi.trendCaption', { label: typeof p.label === 'string' ? p.label : '' })}
          columns={[{ key: 'c', header: t('ui.chart.table.category'), rowHeader: true, cell: (r: { c: string; v: number | null }) => cf.long(r.c) }, { key: 'v', header: t('ui.chart.table.value'), align: 'end', cell: (r) => (r.v === null ? t('ui.chart.noData') : fv(r.v)) }]}
          rows={p.trend.categories.map((c, i) => ({ c, v: p.trend!.values[i] ?? null }))}
          rowKey={(r) => r.c}
        />
      )}
    </li>
  );
}

/** A row of KPI tiles: a list, named for assistive technology. */
export function KpiRow({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return <ul className={cx('thy-kpis', className)} aria-label={label}>{children}</ul>;
}
