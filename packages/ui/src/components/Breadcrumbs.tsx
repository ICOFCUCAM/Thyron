import type { ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';

export interface Crumb { label: ReactNode; href?: string }

/** Where the page sits; the last item is the current page. The separator mirrors in right-to-left languages. */
export function Breadcrumbs({ items, label }: { items: readonly Crumb[]; label?: string }) {
  const { t } = useI18n();
  return (
    <nav className="thy-breadcrumbs" aria-label={label ?? t('ui.breadcrumbs.label')}>
      <ol className="thy-breadcrumbs__list">
        {items.map((c, i) => {
          const last = i === items.length - 1;
          return (
            <li key={i} className="thy-breadcrumbs__item">
              {last || !c.href ? <span aria-current={last ? 'page' : undefined}>{c.label}</span> : <a className="thy-link" href={c.href}>{c.label}</a>}
              {!last && <span className="thy-breadcrumbs__sep thy-icon--directional" aria-hidden="true">›</span>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
