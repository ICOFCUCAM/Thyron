import { useEffect, useId, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import type { HeadingLevel } from '../components/Card.js';
import type { Column } from '../components/Table.js';
import { cx } from '../components/util.js';
import { ChartFrame, useActive, usePlotWidth, useSvgLabel, type ChartState, type ChartTone } from './ChartFrame.js';
import { quantile } from './scale.js';

/** The bundled boundaries: Natural Earth 1:110m, public domain, Equal Earth projection (scripts/make-world-map.py). */
export interface WorldMapData {
  width: number;
  height: number;
  regions: { code: string | null; d: string; x: number; y: number; b: [number, number, number, number] }[];
}

let cache: Promise<WorldMapData> | null = null;
/** Loads the boundaries once, as a separate chunk: only pages with a map pay for them. */
export function loadWorldMap(): Promise<WorldMapData> {
  cache ??= import('./map/world-110m.json').then((m) => m.default as unknown as WorldMapData);
  return cache;
}

export interface MapRegion {
  /** ISO 3166-1 alpha-2 code. */
  code: string;
  /** The magnitude shaded on the map (a choropleth on one hue). */
  value: number;
  /** The status of the place in words ("Supported"), shown with the value. */
  statusLabel?: string;
}

export interface MapPoint {
  id: string;
  /** The country (ISO 3166-1 alpha-2) the point is placed in; points of one country are clustered. */
  code: string;
  label: string;
  detail?: string;
  tone?: ChartTone;
}

export interface WorldMapProps extends ChartState {
  title: ReactNode;
  description?: ReactNode;
  headingLevel?: HeadingLevel;
  action?: ReactNode;
  className?: string;
  emptyTitle?: ReactNode;
  emptyDescription?: ReactNode;
  regions?: readonly MapRegion[];
  points?: readonly MapPoint[];
  /** What a region's value counts ("national environments"). */
  valueLabel: string;
  /** What the points are ("deployments"). */
  pointLabel?: string;
  formatValue?: (v: number) => string;
  /** `data` (default) frames the places with data; `world` shows the whole world. */
  fit?: 'data' | 'world';
  onActivate?: (code: string) => void;
  tableCaption?: string;
  /** For tests and previews: the boundaries, instead of loading the bundled file. */
  data?: WorldMapData;
}

const SHAPES: Record<ChartTone, string> = {
  success: 'M0 -6A6 6 0 1 1 0 6A6 6 0 1 1 0 -6Z',
  info: 'M0 -6A6 6 0 1 1 0 6A6 6 0 1 1 0 -6Z',
  warning: 'M0 -7L6.5 5H-6.5Z',
  danger: 'M-5.5 -5.5H5.5V5.5H-5.5Z',
  neutral: 'M0 -7L7 0L0 7L-7 0Z',
};
const WORST: ChartTone[] = ['danger', 'warning', 'neutral', 'info', 'success'];

/**
 * Country boundaries with a choropleth and clustered points, drawn from bundled
 * public-domain data: no tile server, no third-party map service. Geography is
 * never mirrored; the legend, readout and table follow the reading direction.
 */
export function WorldMap(p: WorldMapProps) {
  const { t, fmt, locale } = useI18n();
  const rtl = locale.direction === 'rtl';
  const [ref, width] = usePlotWidth();
  const uid = useId().replace(/:/g, '');
  const summaryId = `${uid}-summary`;
  const svgLabel = useSvgLabel(p.title);
  const [data, setData] = useState<WorldMapData | null>(p.data ?? null);
  const [loadError, setLoadError] = useState<unknown>(null);
  useEffect(() => {
    if (p.data) { setData(p.data); return; }
    let live = true;
    loadWorldMap().then((d) => { if (live) setData(d); }, (e: unknown) => { if (live) setLoadError(e); });
    return () => { live = false; };
  }, [p.data]);

  const fv = p.formatValue ?? ((v: number) => fmt.number(v));
  const name = (code: string) => fmt.displayName(code, 'region');
  const regions = [...(p.regions ?? [])].sort((a, b) => name(a.code).localeCompare(name(b.code), locale.language));
  const byCode = new Map(regions.map((r) => [r.code, r]));
  const clusters = new Map<string, MapPoint[]>();
  for (const pt of p.points ?? []) clusters.set(pt.code, [...(clusters.get(pt.code) ?? []), pt]);
  const codes = [...new Set([...regions.map((r) => r.code), ...clusters.keys()])].sort((a, b) => name(a).localeCompare(name(b), locale.language));
  const empty = codes.length === 0;
  const max = Math.max(0, ...regions.map((r) => r.value));
  const shapes = new Map((data?.regions ?? []).filter((r) => r.code).map((r) => [r.code!, r]));
  const missing = codes.filter((c) => data && !shapes.has(c));
  const onActivate = p.onActivate;
  const active = useActive(codes.length, 1, rtl, onActivate ? (i) => onActivate(codes[i]!) : undefined);

  // The view: the places with data, with room around them and never closer than a region of a continent.
  const W = data?.width ?? 1000, H = data?.height ?? 440;
  const height = Math.max(200, Math.min(420, Math.round(width * 0.5)));
  let vb: [number, number, number, number] = [0, 0, W, H];
  if (data && p.fit !== 'world') {
    const boxes = codes.map((c) => shapes.get(c)?.b).filter((b): b is [number, number, number, number] => !!b);
    if (boxes.length) {
      let [x0, y0, x1, y1] = [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
      const aspect = width / height;
      let w = Math.max(x1 - x0, 220) * 1.5, h = Math.max(y1 - y0, 110) * 1.5;
      if (w / h > aspect) h = w / aspect; else w = h * aspect;
      w = Math.min(w, W); h = Math.min(h, H);
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      x0 = Math.max(0, Math.min(W - w, cx - w / 2)); y0 = Math.max(0, Math.min(H - h, cy - h / 2));
      vb = [x0, y0, w, h];
      void x1; void y1;
    }
  }
  const k = vb[2] / width; // map units per pixel, so markers and strokes keep their size

  const ai = active.index;
  const activeCode = ai === null ? null : codes[ai]!;
  const describe = (code: string) => {
    const r = byCode.get(code);
    const pts = clusters.get(code) ?? [];
    const parts = [r ? `${p.valueLabel}: ${fv(r.value)}${r.statusLabel ? ` (${r.statusLabel})` : ''}` : null, pts.length ? `${p.pointLabel ?? ''}${p.pointLabel ? ': ' : ''}${fmt.list(pts.map((x) => (x.detail ? `${x.label} (${x.detail})` : x.label)))}` : null];
    return parts.filter(Boolean).join(' · ');
  };
  const readout = activeCode === null ? null : <><strong>{name(activeCode)}</strong><span className="thy-chart__readout-item">{describe(activeCode)}</span></>;
  const summary = empty ? '' : [
    t('ui.chart.summary.map', { title: typeof p.title === 'string' ? p.title : '', count: fmt.number(codes.length) }),
    ...codes.map((c) => `${name(c)}: ${describe(c)}.`),
    missing.length ? t('ui.chart.map.notDrawn', { places: fmt.list(missing.map(name)) }) : '',
  ].filter(Boolean).join(' ');

  type Row = { code: string };
  const columns: Column<Row>[] = [
    { key: 'name', header: t('ui.chart.table.place'), rowHeader: true, cell: (r) => name(r.code) },
    { key: 'value', header: p.valueLabel, align: 'end', cell: (r) => (byCode.has(r.code) ? fv(byCode.get(r.code)!.value) : '—') },
    ...(regions.some((r) => r.statusLabel) ? [{ key: 'status', header: t('ui.chart.table.state'), cell: (r: Row) => byCode.get(r.code)?.statusLabel ?? '' }] : []),
    ...(clusters.size ? [{ key: 'points', header: p.pointLabel ?? t('ui.chart.table.points'), cell: (r: Row) => fmt.list((clusters.get(r.code) ?? []).map((x) => (x.detail ? `${x.label} (${x.detail})` : x.label))) }] : []),
  ];

  return (
    <ChartFrame
      title={p.title} description={p.description} headingLevel={p.headingLevel} action={p.action} className={cx('thy-chart--map', p.className)}
      loading={p.loading || (!data && !loadError)} error={p.error ?? loadError} onRetry={p.onRetry} empty={empty} emptyTitle={p.emptyTitle} emptyDescription={p.emptyDescription}
      summary={summary} summaryId={summaryId} readout={readout}
      legend={(
        <div className="thy-map__legend">
          {regions.length > 0 && (
            <div className="thy-heatmap__scale" aria-hidden="true">
              <span>{p.valueLabel}</span><span>{fv(0)}</span>
              {Array.from({ length: 5 }, (_, i) => <svg key={i} width="18" height="10" viewBox="0 0 18 10"><rect width="18" height="10" rx="2" className={`thy-heatmap__cell thy-heatmap__q${i + 1}`} /></svg>)}
              <span>{fv(max)}</span>
            </div>
          )}
          {missing.length > 0 && <p className="thy-chart__muted">{t('ui.chart.map.notDrawn', { places: fmt.list(missing.map(name)) })}</p>}
          <p className="thy-chart__muted thy-map__source">{t('ui.chart.map.source')}</p>
        </div>
      )}
      table={{ caption: p.tableCaption ?? (typeof p.title === 'string' ? p.title : t('ui.chart.table.caption')), columns, rows: codes.map((code) => ({ code })), rowKey: (r) => r.code }}
    >
      <div ref={ref} className="thy-chart__measure">
        {data && (
          <svg className="thy-chart__svg thy-map" width={width} height={height} viewBox={vb.map((v) => Math.round(v * 10) / 10).join(' ')} preserveAspectRatio="xMidYMid meet" direction="ltr"
            role="img" aria-label={svgLabel} aria-describedby={summaryId} tabIndex={0} onKeyDown={active.onKeyDown} onBlur={() => active.setIndex(null)}
            onClick={() => { if (activeCode && onActivate) onActivate(activeCode); }} data-clickable={onActivate ? 'true' : undefined}>
            <g aria-hidden="true">
              <rect className="thy-map__sea" x={vb[0]} y={vb[1]} width={vb[2]} height={vb[3]} />
              {data.regions.map((r, i) => {
                const reg = r.code ? byCode.get(r.code) : undefined;
                const q = reg ? quantile(reg.value, max) : -1;
                return (
                  <path key={r.code ?? `x${i}`} d={r.d} strokeWidth={0.75 * k}
                    className={cx('thy-map__region', reg && reg.value > 0 && `thy-heatmap__q${Math.max(1, q)}`, reg && 'thy-map__region--data', r.code !== null && r.code === activeCode && 'thy-map__region--active')}
                    onPointerEnter={r.code && codes.includes(r.code) ? () => active.setIndex(codes.indexOf(r.code!)) : undefined}
                    onPointerLeave={r.code && codes.includes(r.code) ? () => active.setIndex(null) : undefined} />
                );
              })}
              {[...clusters.entries()].map(([code, pts]) => {
                const s = shapes.get(code);
                if (!s) return null;
                const tone = WORST.find((tn) => pts.some((x) => (x.tone ?? 'info') === tn)) ?? 'info';
                return (
                  <g key={code} transform={`translate(${s.x} ${s.y}) scale(${k})`} className={cx('thy-map__point', `thy-chart-tone-${tone}`, code === activeCode && 'thy-map__point--active')}
                    onPointerEnter={() => active.setIndex(codes.indexOf(code))} onPointerLeave={() => active.setIndex(null)}>
                    <path d={SHAPES[tone]} transform={pts.length > 1 ? 'scale(1.5)' : undefined} />
                    {pts.length > 1 && <text className="thy-map__count" y="0" dy="0.35em" textAnchor="middle">{fmt.number(pts.length)}</text>}
                  </g>
                );
              })}
            </g>
          </svg>
        )}
      </div>
    </ChartFrame>
  );
}
