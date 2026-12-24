import { useId, type PointerEvent, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import type { HeadingLevel } from '../components/Card.js';
import type { Column } from '../components/Table.js';
import { cx } from '../components/util.js';
import { ChartFrame, dashClass, Legend, seriesClass, useActive, usePlotWidth, useSvgLabel, type ChartState, type ChartTone, type LegendItem } from './ChartFrame.js';
import { axisNumber, categoryFormat, kindOf, textWidth, type CategoryKind } from './format.js';
import { areaPath, linearScale, linePath, nearestIndex, pointPositions, stack } from './scale.js';

export interface ChartSeries {
  id: string;
  label: string;
  /** One value per category; null where there is no data (drawn as a gap, never as zero). */
  values: readonly (number | null)[];
  /** Palette slot 0–7 (defaults to the series' position); keep it stable for an entity across charts. */
  slot?: number;
  /** A status tone instead of a palette slot (reserved for status series). */
  tone?: ChartTone;
}

/** A note on the time axis ("statement issued"). */
export interface ChartAnnotation { at: string; label: string }

export interface XYChartProps extends ChartState {
  title: ReactNode;
  description?: ReactNode;
  headingLevel?: HeadingLevel;
  action?: ReactNode;
  className?: string;
  emptyTitle?: ReactNode;
  emptyDescription?: ReactNode;
  categories: readonly string[];
  /** Detected from the categories when not given. */
  categoryKind?: CategoryKind;
  /** Labels for `label` categories (defaults to the category itself). */
  formatCategory?: (category: string) => string;
  series: readonly ChartSeries[];
  annotations?: readonly ChartAnnotation[];
  /** Height of the drawing in pixels (default 240). */
  height?: number;
  /** Values are counts: integer ticks. */
  integer?: boolean;
  formatValue?: (v: number) => string;
  /** Opens the records behind a point (Enter on the focused point, or a click). */
  onActivate?: (category: string, seriesId: string) => void;
  tableCaption?: string;
}

interface Props extends XYChartProps { variant: 'line' | 'area'; stacked?: boolean }

function XYChart(p: Props) {
  const { t, fmt, locale } = useI18n();
  const rtl = locale.direction === 'rtl';
  const [ref, width] = usePlotWidth();
  const clip = useId().replace(/:/g, '');
  const summaryId = `${clip}-summary`;
  const svgLabel = useSvgLabel(p.title);
  const kind = p.categoryKind ?? kindOf(p.categories);
  const cf = categoryFormat(fmt, kind);
  const shortCat = p.formatCategory ?? cf.short;
  const longCat = p.formatCategory ?? cf.long;
  const fv = p.formatValue ?? ((v: number) => fmt.number(v));
  const n = p.categories.length;
  const empty = n === 0 || p.series.length === 0 || p.series.every((s) => s.values.every((v) => v === null));
  const onActivate = p.onActivate;
  const active = useActive(n, p.series.length, rtl, onActivate ? (i, s) => onActivate(p.categories[i]!, p.series[s]!.id) : undefined);

  const height = p.height ?? 240;
  const stacks = p.stacked ? stack(p.series.map((s) => s.values)) : null;
  const all = stacks ? stacks.flatMap((s) => s.map((v) => v[1])) : p.series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const top = 16, bottom = 28;
  const y = linearScale(all, [height - bottom, top], { integer: p.integer ?? false });
  const yLabels = y.ticks.map((v) => axisNumber(fmt, v));
  const axisW = Math.max(...yLabels.map((l) => textWidth(l))) + 10;
  // Direct labels at the end of each line where there is room; the legend is there in any case.
  const labelW = Math.min(140, Math.max(...p.series.map((s) => textWidth(s.label))) + 12);
  const direct = p.variant === 'line' && p.series.length <= 4 && width >= 480;
  const startPad = axisW, endPad = (direct ? labelW : 12);
  // Time runs along the reading direction: right to left in Arabic, Hebrew and the other RTL languages.
  const x0 = rtl ? width - startPad : startPad;
  const x1 = rtl ? endPad : width - endPad;
  const xs = pointPositions(n, x0, x1);
  const plotMin = Math.min(x0, x1), plotMax = Math.max(x0, x1);

  const tickEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((plotMax - plotMin) / 72))));
  const xTicks = p.categories.map((c, i) => ({ c, i })).filter(({ i }) => i % tickEvery === 0 || i === n - 1)
    .filter(({ i }, k, arr) => k === arr.length - 1 || arr[arr.length - 1]!.i - i >= tickEvery * 0.6 || i === 0);

  const last = (vals: readonly (number | null)[]) => { for (let i = vals.length - 1; i >= 0; i--) if (vals[i] !== null) return i; return -1; };
  // End labels, pushed apart so they never overlap.
  const ends = p.series.map((s, si) => {
    const li = last(s.values);
    const v = stacks ? stacks[si]![li]?.[1] ?? 0 : (s.values[li] ?? 0);
    return { si, y: y(v), li };
  }).filter((e) => e.li >= 0).sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) if (ends[k]!.y - ends[k - 1]!.y < 14) ends[k]!.y = ends[k - 1]!.y + 14;

  const onPointer = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    active.setIndex(nearestIndex(xs, ((e.clientX - rect.left) / rect.width) * width));
  };

  const ai = active.index;
  const readout = ai === null ? null : (
    <>
      <strong>{longCat(p.categories[ai]!)}</strong>
      {p.series.map((s, si) => (
        <span key={s.id} className={cx('thy-chart__readout-item', si === active.series && 'thy-chart__readout-item--active')}>
          {s.label}: {s.values[ai] === null || s.values[ai] === undefined ? t('ui.chart.noData') : fv(s.values[ai]!)}
        </span>
      ))}
      {p.annotations?.filter((a) => a.at === p.categories[ai]).map((a) => <span key={a.label} className="thy-chart__readout-item">{a.label}</span>)}
    </>
  );

  const summary = empty ? '' : [
    t('ui.chart.summary.xy', { title: typeof p.title === 'string' ? p.title : '', series: fmt.number(p.series.length), points: fmt.number(n), first: longCat(p.categories[0]!), last: longCat(p.categories[n - 1]!) }),
    ...p.series.map((s) => {
      const vals = s.values.map((v, i) => ({ v, i })).filter((x): x is { v: number; i: number } => x.v !== null);
      if (!vals.length) return t('ui.chart.summary.seriesNoData', { label: s.label });
      const max = vals.reduce((a, b) => (b.v > a.v ? b : a));
      const min = vals.reduce((a, b) => (b.v < a.v ? b : a));
      return t('ui.chart.summary.series', { label: s.label, latest: fv(vals[vals.length - 1]!.v), max: fv(max.v), maxAt: longCat(p.categories[max.i]!), min: fv(min.v), minAt: longCat(p.categories[min.i]!) });
    }),
    ...(p.annotations ?? []).map((a) => t('ui.chart.summary.annotation', { at: longCat(a.at), label: a.label })),
  ].join(' ');

  type Row = { c: string; i: number };
  const columns: Column<Row>[] = [
    { key: 'c', header: t('ui.chart.table.category'), rowHeader: true, cell: (r) => longCat(r.c) },
    ...p.series.map((s): Column<Row> => ({ key: s.id, header: s.label, align: 'end', cell: (r) => (s.values[r.i] === null || s.values[r.i] === undefined ? t('ui.chart.noData') : fv(s.values[r.i]!)) })),
    ...(p.annotations?.length ? [{ key: '__note', header: t('ui.chart.table.note'), cell: (r: Row) => p.annotations!.filter((a) => a.at === r.c).map((a) => a.label).join('; ') }] : []),
  ];

  const legend: LegendItem[] = p.series.length > 1 ? p.series.map((s, i) => ({
    key: s.id, label: s.label, className: seriesClass(s, i), kind: p.variant === 'area' ? 'block' : 'line', dash: p.variant === 'line' ? dashClass(i) : undefined, texture: p.variant === 'area' && i % 2 === 1,
  })) : [];

  return (
    <ChartFrame
      title={p.title} description={p.description} headingLevel={p.headingLevel} action={p.action} className={cx('thy-chart--xy', p.className)}
      loading={p.loading} error={p.error} onRetry={p.onRetry} empty={empty} emptyTitle={p.emptyTitle} emptyDescription={p.emptyDescription}
      summary={summary} summaryId={summaryId} readout={readout}
      legend={<Legend items={legend} label={t('ui.chart.legend')} />}
      table={{ caption: p.tableCaption ?? (typeof p.title === 'string' ? p.title : t('ui.chart.table.caption')), columns, rows: p.categories.map((c, i) => ({ c, i })), rowKey: (r) => r.c }}
    >
      <div ref={ref} className="thy-chart__measure">
        <svg
          className="thy-chart__svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} direction="ltr"
          role="img" aria-label={svgLabel} aria-describedby={summaryId} tabIndex={0}
          onKeyDown={active.onKeyDown} onPointerMove={onPointer} onPointerLeave={() => active.setIndex(null)} onBlur={() => active.setIndex(null)}
          onClick={() => { if (ai !== null && onActivate) onActivate(p.categories[ai]!, p.series[active.series]!.id); }}
          data-clickable={onActivate ? 'true' : undefined}
        >
          <defs><clipPath id={clip}><rect x={plotMin - 4} y={0} width={plotMax - plotMin + 8} height={height} /></clipPath></defs>
          <g aria-hidden="true">
            {y.ticks.map((v, k) => (
              <g key={v}>
                <line className={cx('thy-chart__grid', v === 0 && 'thy-chart__grid--zero')} x1={plotMin} x2={plotMax} y1={y(v)} y2={y(v)} />
                <text className="thy-chart__axis-text" x={rtl ? plotMax + 6 : plotMin - 6} y={y(v)} dy="0.32em" textAnchor={rtl ? 'start' : 'end'}>{yLabels[k]}</text>
              </g>
            ))}
            {xTicks.map(({ c, i }) => (
              <text key={c} className="thy-chart__axis-text" x={xs[i]} y={height - 8} textAnchor={i === 0 ? (rtl ? 'end' : 'start') : i === n - 1 ? (rtl ? 'start' : 'end') : 'middle'}>{shortCat(c)}</text>
            ))}
            <g clipPath={`url(#${clip})`}>
              {p.series.map((s, si) => {
                const cls = seriesClass(s, si);
                if (p.variant === 'area') {
                  const topY = stacks ? stacks[si]!.map((v) => y(v[1])) : s.values.map((v) => (v === null ? null : y(v)));
                  const baseY = stacks ? stacks[si]!.map((v) => y(v[0])) : xs.map(() => y(Math.max(0, y.domain[0])));
                  return (
                    <g key={s.id}>
                      <path className={cx('thy-chart__area', cls)} d={areaPath(xs, topY, baseY)} />
                      {si % 2 === 1 && <path className="thy-chart__texture" fill={`url(#${clip}-tex)`} d={areaPath(xs, topY, baseY)} />}
                      <path className={cx('thy-chart__line', cls)} d={linePath(xs, topY)} />
                    </g>
                  );
                }
                return <path key={s.id} className={cx('thy-chart__line', cls, dashClass(si))} d={linePath(xs, s.values.map((v) => (v === null ? null : y(v))))} />;
              })}
            </g>
            {p.variant === 'area' && <defs><pattern id={`${clip}-tex`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" className="thy-chart__hatch" /></pattern></defs>}
            {(() => {
              // Labels that would overlap go on the next row down, so every note stays readable.
              const rows: [number, number][][] = [];
              return p.annotations?.map((a) => {
                const i = p.categories.indexOf(a.at);
                if (i < 0) return null;
                const ax = xs[i]!;
                const w = textWidth(a.label);
                const room = rtl ? ax - plotMin : plotMax - ax;
                const after = room > w + 8;
                const forward = after === !rtl; // the label extends to the right of the line
                const tx = after ? (rtl ? ax - 6 : ax + 6) : (rtl ? ax + 6 : ax - 6);
                const span: [number, number] = forward ? [tx - 2, tx + w + 2] : [tx - w - 2, tx + 2];
                let row = rows.findIndex((r) => r.every(([s0, s1]) => span[1] < s0 || span[0] > s1));
                if (row < 0) { rows.push([]); row = rows.length - 1; }
                rows[row]!.push(span);
                return (
                  <g key={`${a.at}-${a.label}`} className="thy-chart__annotation">
                    <line x1={ax} x2={ax} y1={top - 4} y2={height - bottom} />
                    <text x={tx} y={top + 6 + row * 14} textAnchor={forward ? 'start' : 'end'}>{a.label}</text>
                  </g>
                );
              });
            })()}
            {direct && ends.map((e) => {
              const s = p.series[e.si]!;
              return <text key={s.id} className="thy-chart__direct-label" x={rtl ? x1 - 6 : x1 + 6} y={e.y} dy="0.32em" textAnchor={rtl ? 'end' : 'start'}>{s.label}</text>;
            })}
            {ai !== null && (
              <g className="thy-chart__cursor">
                <line x1={xs[ai]} x2={xs[ai]} y1={top} y2={height - bottom} />
                {p.series.map((s, si) => {
                  const v = stacks ? stacks[si]![ai]![1] : s.values[ai];
                  if (v === null || v === undefined || s.values[ai] === null) return null;
                  return <circle key={s.id} className={cx('thy-chart__dot', seriesClass(s, si), si === active.series && 'thy-chart__dot--active')} cx={xs[ai]} cy={y(v)} r={si === active.series ? 5 : 4} />;
                })}
              </g>
            )}
          </g>
        </svg>
      </div>
    </ChartFrame>
  );
}

/** A line chart: one or more series over time or categories, with annotations, direct labels and a legend. */
export function LineChart(props: XYChartProps) {
  return <XYChart {...props} variant="line" />;
}

/** An area chart; `stacked` stacks the series (parts of a whole over time). */
export function AreaChart({ stacked = false, ...props }: XYChartProps & { stacked?: boolean }) {
  return <XYChart {...props} variant="area" stacked={stacked} />;
}
