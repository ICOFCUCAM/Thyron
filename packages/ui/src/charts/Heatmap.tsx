import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import type { HeadingLevel } from '../components/Card.js';
import type { Column } from '../components/Table.js';
import { cx } from '../components/util.js';
import { ChartFrame, usePlotWidth, useSvgLabel, type ChartState } from './ChartFrame.js';
import { categoryFormat, kindOf, textWidth } from './format.js';
import { quantile } from './scale.js';

export interface HeatmapProps extends ChartState {
  title: ReactNode;
  description?: ReactNode;
  headingLevel?: HeadingLevel;
  action?: ReactNode;
  className?: string;
  emptyTitle?: ReactNode;
  emptyDescription?: ReactNode;
  /** Row names (sources, days of the week). */
  rows: readonly { key: string; label: string }[];
  /** Column categories (days `YYYY-MM-DD`, hours, or labels). */
  columns: readonly string[];
  formatColumn?: (c: string) => string;
  /** values[row][column]; null where there is no data. */
  values: readonly (readonly (number | null)[])[];
  formatValue?: (v: number) => string;
  onActivate?: (rowKey: string, column: string) => void;
  tableCaption?: string;
}

const STEPS = 5;

/** A grid of magnitudes (source × day, day × hour) on one sequential hue, with the value of the focused cell in words. */
export function Heatmap(p: HeatmapProps) {
  const { t, fmt, locale } = useI18n();
  const rtl = locale.direction === 'rtl';
  const [ref, width] = usePlotWidth();
  const uid = useId().replace(/:/g, '');
  const summaryId = `${uid}-summary`;
  const svgLabel = useSvgLabel(p.title);
  const cf = categoryFormat(fmt, kindOf(p.columns));
  const shortCol = p.formatColumn ?? cf.short;
  const longCol = p.formatColumn ?? cf.long;
  const fv = p.formatValue ?? ((v: number) => fmt.number(v));
  const flat = p.values.flatMap((r) => r.filter((v): v is number => v !== null));
  const max = flat.length ? Math.max(...flat) : 0;
  const empty = p.rows.length === 0 || p.columns.length === 0 || max <= 0;
  const [cell, setCell] = useState<[number, number] | null>(null);

  const labelW = Math.min(160, Math.max(0, ...p.rows.map((r) => textWidth(r.label))) + 10);
  const cols = p.columns.length;
  const cellW = Math.max(6, Math.floor((width - labelW - 4) / Math.max(1, cols)));
  const cellH = 22;
  const top = 4, axisH = 22;
  const height = top + p.rows.length * cellH + axisH;
  const colX = (c: number) => (rtl ? width - labelW - (c + 1) * cellW : labelW + c * cellW);
  const every = Math.max(1, Math.ceil((textWidth(shortCol(p.columns[0] ?? '')) + 8) / cellW));

  const onKeyDown = (e: KeyboardEvent) => {
    if (empty) return;
    const [r, c] = cell ?? [0, -1];
    const fwd = rtl ? 'ArrowLeft' : 'ArrowRight', back = rtl ? 'ArrowRight' : 'ArrowLeft';
    let next: [number, number] | null = [r, c];
    if (e.key === fwd) next = [r, Math.min(cols - 1, c + 1)];
    else if (e.key === back) next = [r, Math.max(0, c < 0 ? 0 : c - 1)];
    else if (e.key === 'ArrowDown') next = [Math.min(p.rows.length - 1, r + 1), Math.max(0, c)];
    else if (e.key === 'ArrowUp') next = [Math.max(0, r - 1), Math.max(0, c)];
    else if (e.key === 'Home') next = [r, 0];
    else if (e.key === 'End') next = [r, cols - 1];
    else if (e.key === 'Escape') next = null;
    else if ((e.key === 'Enter' || e.key === ' ') && cell && p.onActivate) { p.onActivate(p.rows[cell[0]]!.key, p.columns[cell[1]]!); e.preventDefault(); return; }
    else return;
    e.preventDefault();
    setCell(next);
  };

  const at = (r: number, c: number) => p.values[r]?.[c] ?? null;
  const readout = cell === null ? null : (
    <><strong>{p.rows[cell[0]]!.label}</strong><span className="thy-chart__readout-item">{longCol(p.columns[cell[1]]!)}: {at(cell[0], cell[1]) === null ? t('ui.chart.noData') : fv(at(cell[0], cell[1])!)}</span></>
  );
  let peak: [number, number] = [0, 0];
  p.values.forEach((row, r) => row.forEach((v, c) => { if (v !== null && v > (at(peak[0], peak[1]) ?? -Infinity)) peak = [r, c]; }));
  const summary = empty ? '' : [
    t('ui.chart.summary.heatmap', { title: typeof p.title === 'string' ? p.title : '', rows: fmt.number(p.rows.length), columns: fmt.number(cols), first: longCol(p.columns[0]!), last: longCol(p.columns[cols - 1]!) }),
    t('ui.chart.summary.heatmapPeak', { row: p.rows[peak[0]]!.label, column: longCol(p.columns[peak[1]]!), value: fv(at(peak[0], peak[1]) ?? 0) }),
    ...p.rows.map((row, r) => t('ui.chart.summary.heatmapRow', { label: row.label, total: fv((p.values[r] ?? []).reduce<number>((s, v) => s + (v ?? 0), 0)) })),
  ].join(' ');

  type Row = { key: string; label: string; r: number };
  const columns: Column<Row>[] = [
    { key: 'label', header: t('ui.chart.table.category'), rowHeader: true, cell: (x) => x.label },
    ...p.columns.map((c, ci): Column<Row> => ({ key: c, header: longCol(c), align: 'end', cell: (x) => (at(x.r, ci) === null ? '—' : fv(at(x.r, ci)!)) })),
  ];

  return (
    <ChartFrame
      title={p.title} description={p.description} headingLevel={p.headingLevel} action={p.action} className={cx('thy-chart--heatmap', p.className)}
      loading={p.loading} error={p.error} onRetry={p.onRetry} empty={empty} emptyTitle={p.emptyTitle} emptyDescription={p.emptyDescription}
      summary={summary} summaryId={summaryId} readout={readout}
      legend={(
        <div className="thy-heatmap__scale" aria-hidden="true">
          <span>{fv(0)}</span>
          {Array.from({ length: STEPS }, (_, i) => <svg key={i} width="18" height="10" viewBox="0 0 18 10"><rect width="18" height="10" rx="2" className={`thy-heatmap__cell thy-heatmap__q${i + 1}`} /></svg>)}
          <span>{fv(max)}</span>
        </div>
      )}
      table={{ caption: p.tableCaption ?? (typeof p.title === 'string' ? p.title : t('ui.chart.table.caption')), columns, rows: p.rows.map((r, i) => ({ ...r, r: i })), rowKey: (x) => x.key }}
    >
      <div ref={ref} className="thy-chart__measure">
        <svg className="thy-chart__svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} direction="ltr"
          role="img" aria-label={svgLabel} aria-describedby={summaryId} tabIndex={0} onKeyDown={onKeyDown} onBlur={() => setCell(null)} onPointerLeave={() => setCell(null)}
          onClick={() => { if (cell && p.onActivate) p.onActivate(p.rows[cell[0]]!.key, p.columns[cell[1]]!); }} data-clickable={p.onActivate ? 'true' : undefined}>
          <g aria-hidden="true">
            {p.rows.map((row, r) => (
              <g key={row.key}>
                <text className="thy-chart__axis-text thy-chart__axis-text--strong" x={rtl ? width - labelW + 6 : labelW - 6} y={top + r * cellH + cellH / 2} dy="0.32em" textAnchor={rtl ? 'start' : 'end'}>{row.label}</text>
                {p.columns.map((c, ci) => {
                  const v = at(r, ci);
                  return (
                    <rect key={c} x={colX(ci) + 1} y={top + r * cellH + 1} width={cellW - 2} height={cellH - 2} rx="2"
                      className={cx('thy-heatmap__cell', v === null ? 'thy-heatmap__none' : `thy-heatmap__q${quantile(v, max, STEPS)}`, cell && cell[0] === r && cell[1] === ci && 'thy-heatmap__cell--active')}
                      onPointerEnter={() => setCell([r, ci])} />
                  );
                })}
              </g>
            ))}
            {p.columns.map((c, ci) => (ci % every === 0 ? <text key={c} className="thy-chart__axis-text" x={colX(ci) + cellW / 2} y={height - 6} textAnchor="middle">{shortCol(c)}</text> : null))}
          </g>
        </svg>
      </div>
    </ChartFrame>
  );
}
