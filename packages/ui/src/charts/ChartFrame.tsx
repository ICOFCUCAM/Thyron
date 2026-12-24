import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { Button } from '../components/Button.js';
import { Heading, type HeadingLevel } from '../components/Card.js';
import { EmptyState } from '../components/EmptyState.js';
import { ProblemReference, useProblemMessage } from '../components/Form.js';
import { Skeleton, Spinner } from '../components/Spinner.js';
import type { Column } from '../components/Table.js';
import { cx } from '../components/util.js';

/** The tones a series may take instead of a palette slot; they are reserved for status and always come with a word. */
export type ChartTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

/** A drawn series' identity: a palette slot (0–7, fixed order, never cycled) or a status tone. */
export interface SeriesStyle { slot?: number; tone?: ChartTone }

/** The class that gives a mark its colour, from `--thy-chart-1..8` or a status tone. */
export function seriesClass(style: SeriesStyle, index: number): string {
  if (style.tone) return `thy-chart-tone-${style.tone}`;
  const slot = style.slot ?? index;
  if (slot > 7 && typeof console !== 'undefined') console.warn('[chart] more than eight series: fold the rest into "Other" or use small multiples');
  return `thy-chart-c${Math.min(7, Math.max(0, slot)) + 1}`;
}

/** Lines after the first get a dash pattern, so a series is told apart without colour. */
export function dashClass(index: number): string {
  return index === 0 ? '' : `thy-chart-dash-${((index - 1) % 3) + 1}`;
}

export interface LegendItem { key: string; label: ReactNode; className: string; kind: 'line' | 'block'; dash?: string; texture?: boolean }

/** A legend with a swatch of the mark itself (line with its dash, or block with its texture). */
export function Legend({ items, label }: { items: readonly LegendItem[]; label: string }) {
  const tex = useId().replace(/:/g, '');
  if (items.length === 0) return null;
  return (
    <ul className="thy-chart__legend" aria-label={label}>
      {items.map((it) => (
        <li key={it.key} className="thy-chart__legend-item">
          <svg className="thy-chart__swatch" width="20" height="12" viewBox="0 0 20 12" aria-hidden="true" focusable="false">
            {it.kind === 'line'
              ? <line x1="1" y1="6" x2="19" y2="6" className={cx('thy-chart__line', it.className, it.dash)} />
              : <>
                <rect x="2" y="1" width="16" height="10" rx="2" className={cx('thy-chart__block', it.className)} />
                {it.texture && <><TexturePattern id={`${tex}-${it.key}`} /><rect x="2" y="1" width="16" height="10" rx="2" className="thy-chart__texture" fill={`url(#${tex}-${it.key})`} /></>}
              </>}
          </svg>
          <span>{it.label}</span>
        </li>
      ))}
    </ul>
  );
}

/** A diagonal hatch in the surface colour, laid over every second block series (identity without colour; print; forced colours). */
export function TexturePattern({ id }: { id: string }) {
  return (
    <defs>
      <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="6" className="thy-chart__hatch" />
      </pattern>
    </defs>
  );
}

/**
 * The measured width of an element (ResizeObserver), through a callback ref so
 * that an element mounted later (after loading) is measured too; `fallback`
 * until measured or where layout is unavailable (tests).
 */
export function useWidth(fallback = 640): [(el: HTMLElement | null) => void, number] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, width];
}

export interface ActiveState {
  index: number | null;
  series: number;
  setIndex: (i: number | null) => void;
  setSeries: (s: number) => void;
  onKeyDown: (e: KeyboardEvent) => void;
}

/**
 * Keyboard access to a chart's items: arrow keys along the reading direction
 * (mirrored right to left), Up and Down between series, Home and End, Enter
 * to open the records behind the item, Escape to leave.
 */
export function useActive(count: number, seriesCount: number, rtl: boolean, onActivate?: (index: number, series: number) => void): ActiveState {
  const [index, setIndex] = useState<number | null>(null);
  const [series, setSeries] = useState(0);
  const onKeyDown = (e: KeyboardEvent) => {
    if (count === 0) return;
    const cur = index ?? -1;
    const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
    const back = rtl ? 'ArrowRight' : 'ArrowLeft';
    let next: number | null = cur;
    switch (e.key) {
      case forward: next = Math.min(count - 1, cur + 1); break;
      case back: next = cur < 0 ? count - 1 : Math.max(0, cur - 1); break;
      case 'Home': next = 0; break;
      case 'End': next = count - 1; break;
      case 'ArrowUp': if (seriesCount > 1) { setSeries((s) => (s - 1 + seriesCount) % seriesCount); if (index === null) setIndex(0); e.preventDefault(); } return;
      case 'ArrowDown': if (seriesCount > 1) { setSeries((s) => (s + 1) % seriesCount); if (index === null) setIndex(0); e.preventDefault(); } return;
      case 'Escape': setIndex(null); return;
      case 'Enter': case ' ': if (index !== null && onActivate) { onActivate(index, series); e.preventDefault(); } return;
      default: return;
    }
    e.preventDefault();
    setIndex(next);
  };
  return { index, series, setIndex, setSeries, onKeyDown };
}

export interface ChartState {
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
}

export interface ChartFrameProps<R> extends ChartState {
  title: ReactNode;
  description?: ReactNode;
  headingLevel?: HeadingLevel;
  /** A link to the records behind the chart (the list page with the same filters). */
  action?: ReactNode;
  className?: string;
  /** No data to draw. */
  empty: boolean;
  emptyTitle?: ReactNode;
  emptyDescription?: ReactNode;
  /** The text summary for screen readers, generated by the chart. */
  summary: string;
  /** The id of the summary paragraph (so the drawing can be described by it). */
  summaryId?: string;
  /** The data table equivalent. */
  table: { caption: string; columns: Column<R>[]; rows: R[]; rowKey: (r: R) => string };
  legend?: ReactNode;
  /** What the focused or hovered item says (the tooltip), announced politely. */
  readout?: ReactNode;
  /** The drawing takes keyboard focus and has a readout (false for lists such as the timeline). */
  interactive?: boolean;
  /** Hide the "View as table" button (the table stays for assistive technology). */
  hideTableToggle?: boolean;
  children: ReactNode;
}

/**
 * The frame every chart shares: title, the drawing, the readout of the active
 * item, the legend, a text summary and the table equivalent ("View as
 * table"), and the loading, empty and error states.
 */
export function ChartFrame<R>(p: ChartFrameProps<R>) {
  const { t } = useI18n();
  const problem = useProblemMessage();
  const titleId = useId();
  const ownSummaryId = useId();
  const summaryId = p.summaryId ?? ownSummaryId;
  const [showTable, setShowTable] = useState(false);
  const state = p.loading ? 'loading' : p.error ? 'error' : p.empty ? 'empty' : 'ready';
  return (
    <section className={cx('thy-card thy-chart', p.className)} aria-labelledby={titleId} aria-busy={state === 'loading' || undefined} data-state={state}>
      <div className="thy-card__header">
        <Heading level={p.headingLevel ?? 2} id={titleId} className="thy-card__title">{p.title}</Heading>
        {(p.action || (state === 'ready' && !p.hideTableToggle)) && (
          <div className="thy-card__actions">
            {state === 'ready' && !p.hideTableToggle && (
              <Button variant="ghost" size="small" aria-expanded={showTable} onClick={() => setShowTable((v) => !v)}>
                {t(showTable ? 'ui.chart.hideTable' : 'ui.chart.viewTable')}
              </Button>
            )}
            {p.action}
          </div>
        )}
      </div>
      <div className="thy-card__body">
        {p.description && <p className="thy-chart__description">{p.description}</p>}
        {state === 'loading' && (
          <div className="thy-chart__loading">
            <Skeleton shape="block" />
            <Spinner />
          </div>
        )}
        {state === 'error' && (
          <div className="thy-chart__error" role="alert">
            <p className="thy-chart__error-title">{t('ui.chart.error')}</p>
            <p>{problem(p.error)}</p>
            <ProblemReference error={p.error} />
            {p.onRetry && <Button variant="secondary" size="small" onClick={p.onRetry}>{t('ui.error.retry')}</Button>}
          </div>
        )}
        {state === 'empty' && <EmptyState title={p.emptyTitle ?? t('ui.chart.empty')} description={p.emptyDescription} headingLevel={(Math.min(4, (p.headingLevel ?? 2) + 1)) as HeadingLevel} />}
        {state === 'ready' && (
          <>
            <p id={summaryId} className="thy-visually-hidden">{p.summary}</p>
            <div className="thy-chart__plot">{p.children}</div>
            {p.interactive !== false && <p className="thy-chart__readout" aria-live="polite">{p.readout ?? <span className="thy-chart__hint">{t('ui.chart.keyboardHint')}</span>}</p>}
            {p.legend}
            <ChartTable {...p.table} shown={showTable} />
          </>
        )}
      </div>
    </section>
  );
}

/**
 * The table equivalent of a chart. Hidden, it stays in the accessibility tree
 * (not in the tab order); shown, it scrolls sideways in a keyboard-scrollable
 * region like the design system's Table.
 */
export function ChartTable<R>({ caption, columns, rows, rowKey, shown }: ChartFrameProps<R>['table'] & { shown: boolean }) {
  const captionId = useId();
  const table = (
    <table className="thy-table" aria-labelledby={captionId}>
      <caption id={captionId} className="thy-table__caption">{caption}</caption>
      <thead>
        <tr>{columns.map((c) => <th key={c.key} scope="col" className={cx('thy-table__head', c.align === 'end' && 'thy-table__cell--end')}>{c.header}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={rowKey(row)}>
            {columns.map((c) => {
              const value = c.cell ? c.cell(row) : String((row as Record<string, unknown>)[c.key] ?? '');
              const cls = cx('thy-table__cell', c.align === 'end' && 'thy-table__cell--end');
              return c.rowHeader ? <th key={c.key} scope="row" className={cls}>{value}</th> : <td key={c.key} className={cls}>{value}</td>;
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
  if (!shown) return <div className="thy-visually-hidden">{table}</div>;
  return <div className="thy-table-wrap thy-chart__table"><div className="thy-table-scroll" role="region" aria-labelledby={captionId} tabIndex={0}>{table}</div></div>;
}

/** The accessible name of a chart's drawing: its title, and how to read it with the keyboard. */
export function useSvgLabel(title: ReactNode): string {
  const { t } = useI18n();
  return t('ui.chart.svgLabel', { title: typeof title === 'string' ? title : '' });
}

/** The measured plot wrapper: a callback ref and its width. */
export function usePlotWidth(fallback?: number): [(el: HTMLElement | null) => void, number] {
  return useWidth(fallback);
}
