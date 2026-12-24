import { useId, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import type { HeadingLevel } from '../components/Card.js';
import type { Column } from '../components/Table.js';
import { cx } from '../components/util.js';
import { ChartFrame, Legend, seriesClass, TexturePattern, useActive, usePlotWidth, useSvgLabel, type ChartState, type LegendItem } from './ChartFrame.js';
import { axisNumber, categoryFormat, kindOf, textWidth, type CategoryKind } from './format.js';
import type { ChartSeries } from './LineChart.js';
import { bands, linearScale, nearestIndex, stack } from './scale.js';

export interface BarChartProps extends ChartState {
  title: ReactNode;
  description?: ReactNode;
  headingLevel?: HeadingLevel;
  action?: ReactNode;
  className?: string;
  emptyTitle?: ReactNode;
  emptyDescription?: ReactNode;
  categories: readonly string[];
  categoryKind?: CategoryKind;
  formatCategory?: (category: string) => string;
  series: readonly ChartSeries[];
  /** Stack the series (parts of a whole) instead of grouping them side by side. */
  stacked?: boolean;
  /** `horizontal`: one row per category (long names, such as workspaces); `vertical`: columns. */
  orientation?: 'vertical' | 'horizontal';
  height?: number;
  integer?: boolean;
  formatValue?: (v: number) => string;
  onActivate?: (category: string, seriesId: string) => void;
  tableCaption?: string;
}

/** A rectangle with 4 px rounded corners at its data end only (the end away from the baseline). */
function barPath(x: number, y: number, w: number, h: number, end: 'top' | 'start' | 'end' | null, rtl: boolean): string {
  const r = Math.max(0, Math.min(4, w / 2, h / 2));
  const R = (v: number) => Math.round(v * 10) / 10;
  if (!end || r === 0) return `M${R(x)} ${R(y)}h${R(w)}v${R(h)}h${R(-w)}Z`;
  if (end === 'top') return `M${R(x)} ${R(y + h)}V${R(y + r)}Q${R(x)} ${R(y)} ${R(x + r)} ${R(y)}H${R(x + w - r)}Q${R(x + w)} ${R(y)} ${R(x + w)} ${R(y + r)}V${R(y + h)}Z`;
  // Horizontal bars grow from the start edge; their rounded end is the right edge in LTR, the left edge in RTL.
  const roundRight = (end === 'end') !== rtl;
  if (roundRight) return `M${R(x)} ${R(y)}H${R(x + w - r)}Q${R(x + w)} ${R(y)} ${R(x + w)} ${R(y + r)}V${R(y + h - r)}Q${R(x + w)} ${R(y + h)} ${R(x + w - r)} ${R(y + h)}H${R(x)}Z`;
  return `M${R(x + w)} ${R(y)}H${R(x + r)}Q${R(x)} ${R(y)} ${R(x)} ${R(y + r)}V${R(y + h - r)}Q${R(x)} ${R(y + h)} ${R(x + r)} ${R(y + h)}H${R(x + w)}Z`;
}

/** A bar chart, grouped or stacked, vertical or horizontal; bars grow from the start edge right to left. */
export function BarChart(p: BarChartProps) {
  const { t, fmt, locale } = useI18n();
  const rtl = locale.direction === 'rtl';
  const [ref, width] = usePlotWidth();
  const uid = useId().replace(/:/g, '');
  const summaryId = `${uid}-summary`;
  const svgLabel = useSvgLabel(p.title);
  const horizontal = p.orientation === 'horizontal';
  const kind = p.categoryKind ?? kindOf(p.categories);
  const cf = categoryFormat(fmt, kind);
  const shortCat = p.formatCategory ?? cf.short;
  const longCat = p.formatCategory ?? cf.long;
  const fv = p.formatValue ?? ((v: number) => fmt.number(v));
  const n = p.categories.length;
  const empty = n === 0 || p.series.length === 0 || p.series.every((s) => s.values.every((v) => v === null || v === 0));
  const onActivate = p.onActivate;
  const active = useActive(n, p.series.length, rtl, onActivate ? (i, s) => onActivate(p.categories[i]!, p.series[s]!.id) : undefined);

  const stacks = p.stacked ? stack(p.series.map((s) => s.values)) : null;
  const values = stacks ? stacks.flatMap((s) => s.map((v) => v[1])) : p.series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const rowH = 28;
  const height = horizontal ? Math.max(80, n * (rowH + (p.stacked ? 10 : rowH * (p.series.length - 1) * 0.6 + 10)) + 32) : (p.height ?? 240);

  const catLabels = p.categories.map(shortCat);
  let geo: { cat: { start: number; size: number; center: number }[]; v: (x: number) => number; ticks: number[]; base: number; plot: [number, number, number, number] };
  if (horizontal) {
    const labelW = Math.min(180, Math.max(...catLabels.map((l) => textWidth(l))) + 12);
    const top = 8, bottom = 24;
    const vStart = rtl ? width - labelW : labelW;
    const vEnd = rtl ? 16 : width - 16;
    const v = linearScale(values, [vStart, vEnd], { integer: p.integer ?? false });
    geo = { cat: bands(n, top, height - bottom, p.stacked ? 0.35 : 0.2), v, ticks: v.ticks, base: v(0), plot: [Math.min(vStart, vEnd), top, Math.max(vStart, vEnd), height - bottom] };
  } else {
    const top = 12, bottom = 28;
    const v = linearScale(values, [height - bottom, top], { integer: p.integer ?? false });
    const axisW = Math.max(...v.ticks.map((x) => textWidth(axisNumber(fmt, x)))) + 10;
    const c0 = rtl ? width - axisW : axisW, c1 = rtl ? 8 : width - 8;
    geo = { cat: bands(n, c0, c1, 0.3), v, ticks: v.ticks, base: v(0), plot: [Math.min(c0, c1), top, Math.max(c0, c1), height - bottom] };
  }
  const [px0, py0, px1, py1] = geo.plot;
  const segs = p.series.length;

  // Horizontal charts move between rows with Up and Down, and between series with the arrows along the bar.
  const onKeyDown = (e: KeyboardEvent) => {
    if (!horizontal) return active.onKeyDown(e);
    const map: Record<string, string> = { ArrowDown: rtl ? 'ArrowLeft' : 'ArrowRight', ArrowUp: rtl ? 'ArrowRight' : 'ArrowLeft', ArrowRight: rtl ? 'ArrowUp' : 'ArrowDown', ArrowLeft: rtl ? 'ArrowDown' : 'ArrowUp' };
    const key = map[e.key] ?? e.key;
    active.onKeyDown({ key, preventDefault: () => e.preventDefault() } as KeyboardEvent);
  };
  const onPointer = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    const pos = horizontal ? ((e.clientY - rect.top) / rect.height) * height : ((e.clientX - rect.left) / rect.width) * width;
    active.setIndex(nearestIndex(geo.cat.map((b) => b.center), pos));
  };

  const rects = p.categories.flatMap((c, ci) => p.series.map((s, si) => {
    const raw = s.values[ci] ?? null;
    if (raw === null || raw === 0) return null;
    const band = geo.cat[ci]!;
    let lo: number, hi: number, cs: number, csize: number;
    if (stacks) { [lo, hi] = stacks[si]![ci]!; cs = band.start; csize = band.size; }
    else { lo = 0; hi = raw; csize = band.size / segs; cs = band.start + csize * si; }
    const isEnd = stacks ? !p.series.slice(si + 1).some((o) => (o.values[ci] ?? 0) > 0) : true;
    const a = geo.v(lo), b = geo.v(hi);
    let d: string, lx: number, ly: number, room: number;
    if (horizontal) {
      const x = Math.min(a, b), w = Math.abs(b - a);
      d = barPath(x, cs + 1, w, Math.max(1, csize - 2), isEnd ? 'end' : null, rtl);
      lx = x + w / 2; ly = cs + csize / 2; room = w;
    } else {
      const y = Math.min(a, b), h = Math.abs(b - a);
      const x = rtl ? cs + 1 : cs + 1;
      d = barPath(x, y, Math.max(1, csize - 2), h, isEnd ? 'top' : null, rtl);
      lx = cs + csize / 2; ly = y + h / 2; room = csize;
    }
    return { key: `${c}-${s.id}`, ci, si, d, cls: seriesClass(s, si), lx, ly, room, label: fv(raw) };
  }).filter((x) => x !== null));

  const ai = active.index;
  const total = (ci: number) => p.series.reduce((sum, s) => sum + (s.values[ci] ?? 0), 0);
  const readout = ai === null ? null : (
    <>
      <strong>{longCat(p.categories[ai]!)}</strong>
      {p.series.map((s, si) => (
        <span key={s.id} className={cx('thy-chart__readout-item', si === active.series && 'thy-chart__readout-item--active')}>
          {s.label}: {s.values[ai] === null || s.values[ai] === undefined ? t('ui.chart.noData') : fv(s.values[ai]!)}
        </span>
      ))}
      {p.stacked && <span className="thy-chart__readout-item">{t('ui.chart.total')}: {fv(total(ai))}</span>}
    </>
  );

  const summary = empty ? '' : [
    t('ui.chart.summary.bars', { title: typeof p.title === 'string' ? p.title : '', categories: fmt.number(n), series: fmt.number(p.series.length) }),
    ...p.categories.map((c, ci) => t('ui.chart.summary.barCategory', {
      label: longCat(c),
      values: fmt.list(p.series.filter((s) => (s.values[ci] ?? 0) !== 0).map((s) => `${s.label} ${fv(s.values[ci]!)}`)) || t('ui.chart.noData'),
    })),
  ].join(' ');

  type Row = { c: string; i: number };
  const columns: Column<Row>[] = [
    { key: 'c', header: t('ui.chart.table.category'), rowHeader: true, cell: (r) => longCat(r.c) },
    ...p.series.map((s): Column<Row> => ({ key: s.id, header: s.label, align: 'end', cell: (r) => (s.values[r.i] === null || s.values[r.i] === undefined ? t('ui.chart.noData') : fv(s.values[r.i]!)) })),
    ...(p.stacked ? [{ key: '__total', header: t('ui.chart.total'), align: 'end' as const, cell: (r: Row) => fv(total(r.i)) }] : []),
  ];
  const legend: LegendItem[] = segs > 1 ? p.series.map((s, i) => ({ key: s.id, label: s.label, className: seriesClass(s, i), kind: 'block', texture: i % 2 === 1 })) : [];

  return (
    <ChartFrame
      title={p.title} description={p.description} headingLevel={p.headingLevel} action={p.action} className={cx('thy-chart--bar', p.className)}
      loading={p.loading} error={p.error} onRetry={p.onRetry} empty={empty} emptyTitle={p.emptyTitle} emptyDescription={p.emptyDescription}
      summary={summary} summaryId={summaryId} readout={readout}
      legend={<Legend items={legend} label={t('ui.chart.legend')} />}
      table={{ caption: p.tableCaption ?? (typeof p.title === 'string' ? p.title : t('ui.chart.table.caption')), columns, rows: p.categories.map((c, i) => ({ c, i })), rowKey: (r) => r.c }}
    >
      <div ref={ref} className="thy-chart__measure">
        <svg
          className="thy-chart__svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} direction="ltr"
          role="img" aria-label={svgLabel} aria-describedby={summaryId} tabIndex={0}
          onKeyDown={onKeyDown} onPointerMove={onPointer} onPointerLeave={() => active.setIndex(null)} onBlur={() => active.setIndex(null)}
          onClick={() => { if (ai !== null && onActivate) onActivate(p.categories[ai]!, p.series[active.series]!.id); }}
          data-clickable={onActivate ? 'true' : undefined}
        >
          <TexturePattern id={`${uid}-tex`} />
          <g aria-hidden="true">
            {ai !== null && (horizontal
              ? <rect className="thy-chart__band" x={px0} y={geo.cat[ai]!.start - 4} width={px1 - px0} height={geo.cat[ai]!.size + 8} rx="4" />
              : <rect className="thy-chart__band" x={geo.cat[ai]!.start - 4} y={py0} width={geo.cat[ai]!.size + 8} height={py1 - py0} rx="4" />)}
            {geo.ticks.map((v) => (horizontal ? (
              <g key={v}>
                <line className={cx('thy-chart__grid', v === 0 && 'thy-chart__grid--zero')} x1={geo.v(v)} x2={geo.v(v)} y1={py0} y2={py1} />
                <text className="thy-chart__axis-text" x={geo.v(v)} y={height - 6} textAnchor="middle">{axisNumber(fmt, v)}</text>
              </g>
            ) : (
              <g key={v}>
                <line className={cx('thy-chart__grid', v === 0 && 'thy-chart__grid--zero')} x1={px0} x2={px1} y1={geo.v(v)} y2={geo.v(v)} />
                <text className="thy-chart__axis-text" x={rtl ? px1 + 6 : px0 - 6} y={geo.v(v)} dy="0.32em" textAnchor={rtl ? 'start' : 'end'}>{axisNumber(fmt, v)}</text>
              </g>
            )))}
            {geo.cat.map((b, ci) => (horizontal
              ? <text key={p.categories[ci]} className="thy-chart__axis-text thy-chart__axis-text--strong" x={rtl ? px1 + 8 : px0 - 8} y={b.center} dy="0.32em" textAnchor={rtl ? 'start' : 'end'}>{catLabels[ci]}</text>
              : <text key={p.categories[ci]} className="thy-chart__axis-text" x={b.center} y={height - 8} textAnchor="middle">{catLabels[ci]}</text>))}
            {rects.map((r) => (
              <g key={r.key} className={cx(ai !== null && ai !== r.ci && 'thy-chart__dim')}>
                <path className={cx('thy-chart__bar', r.cls, ai === r.ci && r.si === active.series && 'thy-chart__bar--active')} d={r.d} />
                {r.si % 2 === 1 && <path className="thy-chart__texture" fill={`url(#${uid}-tex)`} d={r.d} />}
                {horizontal && r.room > textWidth(r.label, 11) + 10 && <text className="thy-chart__bar-label" x={r.lx} y={r.ly} dy="0.32em" textAnchor="middle">{r.label}</text>}
              </g>
            ))}
          </g>
        </svg>
      </div>
    </ChartFrame>
  );
}
