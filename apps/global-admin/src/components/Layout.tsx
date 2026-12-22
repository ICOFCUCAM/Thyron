import { Breadcrumbs, Skeleton, type Crumb } from '@thyron/ui';
import type { ReactNode } from 'react';

/** The page's one h1; the shell moves focus to it after each route change. */
export function PageHeader({ title, intro, crumbs, actions }: { title: ReactNode; intro?: ReactNode; crumbs?: readonly Crumb[]; actions?: ReactNode }) {
  return (
    <div className="ga-page-header">
      {crumbs && crumbs.length > 0 && <Breadcrumbs items={crumbs} />}
      <h1 className="ga-page-title" tabIndex={-1} data-page-title="">{title}</h1>
      {intro && <p className="ga-page-intro">{intro}</p>}
      {actions && <div className="ga-actions">{actions}</div>}
    </div>
  );
}

export function Section({ title, id, actions, children }: { title: ReactNode; id?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="ga-section" aria-labelledby={id}>
      <div className="ga-section__head">
        <h2 id={id} className="ga-section__title">{title}</h2>
        {actions && <div className="ga-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export interface Fact { label: ReactNode; value: ReactNode }

/** Facts as a description list. Empty values show a dash. */
export function Facts({ items }: { items: readonly Fact[] }) {
  return (
    <dl className="ga-facts">
      {items.map((f, i) => (
        <div className="ga-facts__row" key={i}>
          <dt>{f.label}</dt>
          <dd>{f.value === null || f.value === undefined || f.value === '' ? '—' : f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Loading() {
  return <Skeleton shape="block" lines={3} />;
}

/** A code or identifier, always left to right. */
export function Code({ children }: { children: ReactNode }) {
  return <code className="ga-code" dir="ltr">{children}</code>;
}
