import { useId, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import type { HeadingLevel } from '../components/Card.js';
import type { Column } from '../components/Table.js';
import { cx } from '../components/util.js';
import { ChartFrame, seriesClass, TexturePattern, useActive, useSvgLabel, type ChartState, type ChartTone } from './ChartFrame.js';
import { arcPath } from './scale.js';

interface Common extends ChartState {
  title: ReactNode;
  description?: ReactNode;
  headingLevel?: HeadingLevel;
  action?: ReactNode;
  className?: string;
  emptyTitle?: ReactNode;
  emptyDescription?: ReactNode;
  tableCaption?: string;
}

export interface DonutItem { id: string; label: string; value: number; slot?: number; tone?: ChartTone }

export interface DonutProps extends Common {
  items: readonly DonutItem[];
  /** The word under the total in the centre ("customers"). */
  totalLabel?: string;
  formatValue?: (v: number) => string;
  onActivate?: (id: string) => void;
}

/** Parts of a whole (at most eight; fold the rest into "Other"), with the total in the centre and a labelled list beside it. */
export function Donut(p: DonutProps) {
  const { t, fmt, locale } = useI18n();
  const rtl = locale.direction === 'rtl';
  const uid = useId().replace(/:/g, '');
  const summaryId = `${uid}-summary`;
  const svgLabel = useSvgLabel(p.title);
  const fv = p.formatValue ?? ((v: number) => fmt.number(v));
  const items = p.items.filter((i) => i.value > 0);
  const total = items.reduce((s, i) => s + i.value, 0);
  const empty = total === 0;
  const onActivate = p.onActivate;
  const active = useActive(items.length, 1, rtl, onActivate ? (i) => onActivate(items[i]!.id) : undefined);
  const size = 168, c = size / 2, outer = 80, inner = 56;
  const gap = items.length > 1 ? 0.025 : 0;
  let a = 0;
  const arcs = items.map((it, i) => {
    const span = (it.value / Math.max(1, total)) * Math.PI * 2;
    // Clockwise from 12 o'clock, mirrored (anticlockwise) right to left.
    const [s0, s1] = [a + gap / 2, a + span - gap / 2];
    a += span;
    const d = rtl ? arcPath(c, c, outer, inner, Math.PI * 2 - s1, Math.PI * 2 - s0) : arcPath(c, c, outer, inner, s0, s1);
    return { it, i, d, cls: seriesClass(it, i) };
  });
  const pct = (v: number) => fmt.percent(v / Math.max(1, total));
  const ai = active.index;
  const readout = ai === null ? null : <><strong>{items[ai]!.label}</strong><span className="thy-chart__readout-item">{fv(items[ai]!.value)} · {pct(items[ai]!.value)}</span></>;
  const summary = empty ? '' : `${t('ui.chart.summary.donut', { title: typeof p.title === 'string' ? p.title : '', total: fv(total) })} ${fmt.list(items.map((i) => `${i.label} ${fv(i.value)} (${pct(i.value)})`))}.`;
  const columns: Column<DonutItem>[] = [
    { key: 'label', header: t('ui.chart.table.category'), rowHeader: true, cell: (r) => r.label },
    { key: 'value', header: t('ui.chart.table.value'), align: 'end', cell: (r) => fv(r.value) },
    { key: 'share', header: t('ui.chart.table.share'), align: 'end', cell: (r) => pct(r.value) },
  ];
  return (
    <ChartFrame
      title={p.title} description={p.description} headingLevel={p.headingLevel} action={p.action} className={cx('thy-chart--donut', p.className)}
      loading={p.loading} error={p.error} onRetry={p.onRetry} empty={empty} emptyTitle={p.emptyTitle} emptyDescription={p.emptyDescription}
      summary={summary} summaryId={summaryId} readout={readout}
      table={{ caption: p.tableCaption ?? (typeof p.title === 'string' ? p.title : t('ui.chart.table.caption')), columns, rows: items, rowKey: (r) => r.id }}
    >
      <div className="thy-donut">
        <svg className="thy-chart__svg thy-donut__svg" width={size} height={size} viewBox={`0 0 ${size} ${size}`} direction="ltr"
          role="img" aria-label={svgLabel} aria-describedby={summaryId} tabIndex={0} onKeyDown={active.onKeyDown} onBlur={() => active.setIndex(null)}
          onClick={() => { if (ai !== null && onActivate) onActivate(items[ai]!.id); }} data-clickable={onActivate ? 'true' : undefined}>
          <TexturePattern id={`${uid}-tex`} />
          <g aria-hidden="true">
            {arcs.map((x) => (
              <g key={x.it.id} className={cx(ai !== null && ai !== x.i && 'thy-chart__dim')} onPointerEnter={() => active.setIndex(x.i)} onPointerLeave={() => active.setIndex(null)}>
                <path className={cx('thy-chart__bar', x.cls, ai === x.i && 'thy-chart__bar--active')} d={x.d} />
                {x.i % 2 === 1 && <path className="thy-chart__texture" fill={`url(#${uid}-tex)`} d={x.d} />}
              </g>
            ))}
            <text className="thy-donut__total" x={c} y={c} dy={p.totalLabel ? '-0.1em' : '0.35em'} textAnchor="middle">{fv(total)}</text>
            {p.totalLabel && <text className="thy-donut__total-label" x={c} y={c} dy="1.4em" textAnchor="middle">{p.totalLabel}</text>}
          </g>
        </svg>
        {/* Direct labels: every part named with its value and share, so colour is never the only key. */}
        <ul className="thy-donut__labels">
          {arcs.map((x) => (
            <li key={x.it.id} className={cx('thy-chart__legend-item', ai === x.i && 'thy-chart__legend-item--active')}>
              <svg className="thy-chart__swatch" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
                <rect x="1" y="1" width="10" height="10" rx="2" className={cx('thy-chart__block', x.cls)} />
                {x.i % 2 === 1 && <rect x="1" y="1" width="10" height="10" rx="2" className="thy-chart__texture" fill={`url(#${uid}-tex)`} />}
              </svg>
              <span>{x.it.label}</span> <span className="thy-donut__value">{fv(x.it.value)}</span> <span className="thy-chart__muted">{pct(x.it.value)}</span>
            </li>
          ))}
        </ul>
      </div>
    </ChartFrame>
  );
}

export interface MeterItem {
  id: string;
  label: string;
  used: number;
  /** The licensed limit; null when there is none (shown as "no limit"). */
  limit: number | null;
  /** The alert threshold, in per cent of the limit. */
  alertPct?: number | null;
  /** A hard limit stops use when reached. */
  hard?: boolean;
  /** A period or other note shown after the label ("per month"). */
  note?: string;
}

export interface MeterProps extends Common {
  items: readonly MeterItem[];
  formatValue?: (v: number) => string;
}

/** Use against licence limits: one bar per metric with the alert threshold marked, and the state in words. */
export function Meter(p: MeterProps) {
  const { t, fmt } = useI18n();
  const fv = p.formatValue ?? ((v: number) => fmt.number(v));
  const empty = p.items.length === 0;
  const W = 100;
  const state = (m: MeterItem) => (m.limit !== null && m.used >= m.limit ? 'reached'
    : m.limit !== null && m.alertPct !== null && m.alertPct !== undefined && m.used >= (m.limit * m.alertPct) / 100 ? 'alert' : 'ok');
  const stateWord = (m: MeterItem) => t(`ui.chart.meter.${state(m)}`);
  const share = (m: MeterItem) => (m.limit ? m.used / m.limit : 0);
  const summary = empty ? '' : `${typeof p.title === 'string' ? `${p.title}. ` : ''}${p.items.map((m) => (m.limit === null
    ? t('ui.chart.summary.meterNoLimit', { label: m.label, used: fv(m.used) })
    : t('ui.chart.summary.meter', { label: m.label, used: fv(m.used), limit: fv(m.limit), share: fmt.percent(share(m)), state: stateWord(m) }))).join(' ')}`;
  const columns: Column<MeterItem>[] = [
    { key: 'label', header: t('ui.chart.table.metric'), rowHeader: true, cell: (r) => (r.note ? `${r.label} (${r.note})` : r.label) },
    { key: 'used', header: t('ui.chart.table.used'), align: 'end', cell: (r) => fv(r.used) },
    { key: 'limit', header: t('ui.chart.table.limit'), align: 'end', cell: (r) => (r.limit === null ? t('ui.chart.meter.noLimit') : fv(r.limit)) },
    { key: 'share', header: t('ui.chart.table.share'), align: 'end', cell: (r) => (r.limit === null ? '—' : fmt.percent(share(r))) },
    { key: 'state', header: t('ui.chart.table.state'), cell: (r) => (r.limit === null ? t('ui.chart.meter.noLimit') : stateWord(r)) },
  ];
  return (
    <ChartFrame
      title={p.title} description={p.description} headingLevel={p.headingLevel} action={p.action} className={cx('thy-chart--meter', p.className)}
      loading={p.loading} error={p.error} onRetry={p.onRetry} empty={empty} emptyTitle={p.emptyTitle} emptyDescription={p.emptyDescription}
      summary={summary} interactive={false} hideTableToggle={false}
      table={{ caption: p.tableCaption ?? (typeof p.title === 'string' ? p.title : t('ui.chart.table.caption')), columns, rows: [...p.items], rowKey: (r) => r.id }}
    >
      <ul className="thy-meters">
        {p.items.map((m) => {
          const st = state(m);
          const fill = m.limit ? Math.min(1, share(m)) * W : 0;
          const valueText = m.limit === null ? t('ui.chart.meter.usedNoLimit', { used: fv(m.used) }) : t('ui.chart.meter.usedOf', { used: fv(m.used), limit: fv(m.limit), share: fmt.percent(share(m)) });
          return (
            <li key={m.id} className={cx('thy-meter', `thy-meter--${st}`)}>
              <div className="thy-meter__head">
                <span className="thy-meter__label">{m.label}{m.note && <span className="thy-chart__muted"> · {m.note}</span>}</span>
                <span className="thy-meter__value">{valueText}</span>
              </div>
              <div className="thy-meter__track" role="meter" aria-label={m.label} aria-valuemin={0} aria-valuemax={m.limit ?? Math.max(1, m.used)} aria-valuenow={m.used} aria-valuetext={`${valueText}${m.limit !== null ? `, ${stateWord(m)}` : ''}`}>
                <svg className="thy-meter__svg" viewBox={`0 0 ${W} 8`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
                  <rect className="thy-meter__rail" x="0" y="0" width={W} height="8" rx="4" />
                  {fill > 0 && <rect className="thy-meter__fill" x="0" y="0" width={Math.max(2, fill)} height="8" rx="4" />}
                  {m.limit !== null && m.alertPct ? <line className="thy-meter__threshold" x1={m.alertPct} x2={m.alertPct} y1="0" y2="8" /> : null}
                </svg>
              </div>
              {m.limit !== null && st !== 'ok' && <p className="thy-meter__state"><span className="thy-meter__mark" aria-hidden="true">{st === 'reached' ? '■' : '▲'}</span> {stateWord(m)}{st === 'reached' && m.hard ? ` · ${t('ui.chart.meter.hard')}` : ''}</p>}
            </li>
          );
        })}
      </ul>
    </ChartFrame>
  );
}
