import type { Card, Diagram } from '../i18n';
import { DIAGRAM_ICON, Icon, type IconName } from './icons';

/**
 * "How a decision is made": the steps as an ordered list, joined by a line
 * along which a signal travels once as the list scrolls into view. Without
 * scroll-driven animation support, or when the reader asks for reduced motion,
 * the diagram is static and complete (styles/pages.css).
 */
export function DecisionFlow({ steps, icons }: { steps: Card[]; icons: readonly IconName[] }) {
  return (
    <ol className="flow">
      {steps.map((s, i) => (
        <li key={s.title} className="flow-step">
          <span className="flow-node"><Icon name={icons[i] ?? 'Workflow'} size={22} /></span>
          <span className="flow-number" aria-hidden="true">{String(i + 1).padStart(2, '0')}</span>
          <h3 className="flow-title">{s.title}</h3>
          <p>{s.body}</p>
        </li>
      ))}
    </ol>
  );
}

/**
 * The platform diagram: the global control plane above the planes that hold
 * customer data. Each part is a disclosure (details/summary): it opens with a
 * click, a tap, Enter or Space, needs no script, and is announced as expanded
 * or collapsed. The connecting lines are decoration; each connection's label
 * is text.
 */
export function PlatformDiagram({ d }: { d: Diagram }) {
  const [control, ...planes] = d.nodes;
  const node = (n: Diagram['nodes'][number], open: boolean) => (
    <details className={`arch-node arch-${n.id}`} open={open}>
      <summary>
        <span className="arch-icon"><Icon name={DIAGRAM_ICON[n.id]} size={22} /></span>
        <span className="arch-heading">
          <span className="arch-kicker">{n.kicker}</span>
          <span className="arch-title">{n.title}</span>
        </span>
        <span className="arch-toggle" aria-hidden="true" />
      </summary>
      <div className="arch-body">
        <p>{n.body}</p>
        <ul className="ticks">{n.items.map((it) => <li key={it}>{it}</li>)}</ul>
      </div>
    </details>
  );
  return (
    <div className="arch">
      <p className="arch-hint"><Icon name="Info" size={16} />{d.hint}</p>
      {control && node(control, true)}
      <ul className="arch-planes">
        {planes.map((n) => (
          <li key={n.id} className={`arch-plane arch-plane-${n.id}`}>
            <p className="arch-flow">{d.flows[n.id as keyof Diagram['flows']]}</p>
            {node(n, false)}
          </li>
        ))}
      </ul>
    </div>
  );
}
