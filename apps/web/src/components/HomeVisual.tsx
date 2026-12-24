import type { Visual } from '../i18n';
import { Icon, type IconName } from './icons';

/**
 * The home page's product visual: the THYRON workspace drawn in HTML and SVG on
 * example data (after docs/brand/product-preview-dark.png). It is an
 * illustration, labelled as such in its caption; the drawing itself is hidden
 * from assistive technology, which reads the caption instead. It is not a
 * screenshot and shows no real customer. Its lines draw in once, unless the
 * reader asks for reduced motion (styles/pages.css).
 */
const NAV_ICONS: IconName[] = ['LayoutDashboard', 'Radar', 'Siren', 'FolderSearch', 'FileCheck2', 'Megaphone', 'ShieldCheck'];

// Example series, drawn in a 300 × 120 box. Values are invented for the illustration.
const SERIES = [
  'M0 88 C30 70 50 52 80 50 S130 66 160 78 S210 62 230 40 S270 18 300 30',
  'M0 70 C25 66 45 64 70 72 S120 98 150 100 S200 84 230 52 S270 62 300 74',
  'M0 62 C30 68 50 80 80 92 S130 96 160 82 S200 50 230 52 S270 84 300 76',
];
const SPARKS = [
  'M0 22 L10 18 L20 24 L30 16 L40 14 L50 18 L60 10 L70 12 L80 4',
  'M0 24 L12 24 L22 14 L32 14 L42 4 L52 16 L62 16 L72 6 L80 18',
  'M0 6 L10 12 L20 12 L30 18 L40 14 L50 22 L60 18 L70 22 L80 16',
  'M0 22 L10 18 L20 18 L30 12 L40 8 L50 14 L60 8 L70 4 L80 4',
];

export function HomeVisual({ v }: { v: Visual }) {
  return (
    <figure className="hv">
      <div className="hv-frame" aria-hidden="true">
        <div className="hv-side">
          <p className="hv-brand" translate="no"><span className="hv-mark" />THYRON</p>
          <p className="hv-switch"><strong>{v.workspace}</strong><span>{v.workspaceKind}</span></p>
          <ul className="hv-nav">
            {v.nav.map((n, i) => (
              <li key={n} className={i === 0 ? 'is-active' : undefined}><Icon name={NAV_ICONS[i] ?? 'LayoutDashboard'} size={14} />{n}</li>
            ))}
          </ul>
        </div>
        <div className="hv-main">
          <p className="hv-search"><Icon name="Search" size={12} /><span>{v.search}</span><kbd dir="ltr">Ctrl K</kbd></p>
          <p className="hv-title">{v.title}</p>
          <p className="hv-subtitle">{v.subtitle}</p>
          <ul className="hv-kpis">
            {v.kpis.map((k, i) => (
              <li key={k.label} className="hv-kpi">
                <span className="hv-kpi-label">{k.label}</span>
                <span className="hv-kpi-value">{k.value}</span>
                <span className="hv-kpi-note">{k.note}</span>
                <svg className={`hv-spark hv-c${i + 1}`} viewBox="0 0 80 28" preserveAspectRatio="none">
                  <path d={SPARKS[i]} pathLength={1} />
                </svg>
              </li>
            ))}
          </ul>
          <div className="hv-panels">
            <div className="hv-panel hv-chart">
              <p className="hv-panel-title">{v.chartTitle}</p>
              <p className="hv-panel-note">{v.chartNote}</p>
              <svg viewBox="0 0 300 120" preserveAspectRatio="none">
                <g className="hv-grid"><path d="M0 30 H300 M0 60 H300 M0 90 H300" /></g>
                {SERIES.map((d, i) => <path key={i} className={`hv-line hv-c${i + 1}`} d={d} pathLength={1} />)}
                <path className="hv-mark-line" d="M200 8 V118" />
              </svg>
              <p className="hv-annotation">{v.annotation}</p>
              <ul className="hv-legend">
                {v.series.map((s, i) => <li key={s} className={`hv-c${i + 1}`}>{s}</li>)}
              </ul>
            </div>
            <div className="hv-panel hv-timeline">
              <p className="hv-panel-title">{v.timelineTitle}</p>
              <p className="hv-panel-note">{v.timelineRef}</p>
              <ol>
                {v.events.map((e, i) => (
                  <li key={e.title} className={`hv-event hv-e${i + 1}`}>
                    <span className="hv-event-title">{e.title}</span>
                    <span className="hv-event-time" dir="ltr">{e.time}</span>
                    <span className="hv-event-note">{e.note}</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      </div>
      <figcaption className="hv-caption"><Icon name="Info" size={14} />{v.caption}</figcaption>
    </figure>
  );
}
