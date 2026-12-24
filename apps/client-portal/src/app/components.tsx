import { isApiError } from '@thyron/web-core';
import { Card, EmptyState, PageHeader, ProblemReference, Skeleton, Spinner, useI18n, useProblemMessage, type Crumb, type HeadingLevel } from '@thyron/ui';
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { Link as RouterLink, type LinkProps as RouterLinkProps } from 'react-router';
import type { Access } from '../lib/permissions.js';
import { WhyRefused } from './why-refused.js';

/** Counts route changes, so that a page takes focus only after the user moved to it (not on first load). */
export const NavigationCount = createContext<number>(0);

/**
 * A screen: sets the document title and the page's one h1, in the shared
 * page header of the design system (breadcrumbs, title, description,
 * actions at the end). After a route change the heading takes focus, so
 * screen-reader and keyboard users start at the new content (WCAG 2.4.3).
 */
export function Page({ title, intro, actions, crumbs, children, ready }: { title: string; intro?: ReactNode; actions?: ReactNode; crumbs?: readonly Crumb[]; children: ReactNode; ready?: boolean }) {
  const { t } = useI18n();
  const navigations = useContext(NavigationCount);
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => { document.title = t('app.documentTitle', { page: title }); }, [t, title]);
  useEffect(() => { if (navigations > 0) ref.current?.focus(); }, [navigations]);
  return (
    <div className="cp-page" data-ready={ready === undefined ? undefined : String(ready)}>
      <PageHeader title={title} description={intro} actions={actions} crumbs={crumbs} titleRef={ref} titleProps={{ className: 'cp-page__title' }} className="cp-page__header" />
      {children}
    </div>
  );
}

/** A refused or failed API call, in the user's language, with its code and request id for support. */
export function ProblemNotice({ error, title }: { error: unknown; title?: string }) {
  const { t } = useI18n();
  // ui.problem.<code>: the design system's messages, and this application's for domain codes (messages/*.json), so forms show them too.
  const text = useProblemMessage()(error);
  return (
    <div className="cp-problem" role="alert">
      <p className="cp-problem__title">{title ?? t('app.problem.title')}</p>
      <p>{text}</p>
      {isApiError(error) && error.detail && <p className="cp-problem__detail">{error.detail}</p>}
      <ProblemReference error={error} />
      <WhyRefused error={error} />
    </div>
  );
}

export function Loading({ label }: { label?: string }) {
  // The spinner announces the wait; the skeleton (hidden from assistive technology) holds the content's place.
  return <div className="cp-loading"><Spinner {...(label ? { label } : {})} /><Skeleton shape="heading" /><Skeleton lines={3} /></div>;
}

/** Why a part of a screen is not shown: the member's roles, or a module the tenant does not have. */
export function AccessNotice({ access }: { access: Access }) {
  const { t } = useI18n();
  if (access === 'allowed') return null;
  return <p className="cp-muted">{t(access === 'module_off' ? 'app.access.moduleOff' : 'app.access.roleMissing')}</p>;
}

/** A link inside the application (no page reload: the session lives in memory). */
export function AppLink({ className, ...rest }: RouterLinkProps) {
  return <RouterLink {...rest} className={className ? `thy-link ${className}` : 'thy-link'} />;
}

/** A titled section whose data comes from one API call: loading, problem, empty or content. */
export function DataCard<T>({ title, headingLevel = 2, query, empty, children, actions }: {
  title: ReactNode; headingLevel?: HeadingLevel; query: { data: T | undefined; error: unknown; loading: boolean };
  empty?: (d: T) => boolean; children: (d: T) => ReactNode; actions?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <Card title={title} headingLevel={headingLevel} actions={actions}>
      {query.error ? <ProblemNotice error={query.error} />
        : query.data === undefined ? <Loading />
          : empty?.(query.data) ? <EmptyState title={t('app.common.nothingYet')} headingLevel={(headingLevel + 1 > 4 ? 4 : headingLevel + 1) as HeadingLevel} />
            : children(query.data)}
    </Card>
  );
}

/** Term and description pairs. */
export function Facts({ items }: { items: readonly (readonly [ReactNode, ReactNode] | null | false)[] }) {
  return (
    <dl className="cp-facts">
      {items.filter((x): x is readonly [ReactNode, ReactNode] => !!x).map(([k, v], i) => (
        <div key={i} className="cp-facts__row"><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}

/** An identifier, shown left to right in any language, shortened. */
export function Id({ value }: { value: string | null | undefined }) {
  if (!value) return null;
  return <code dir="ltr" className="cp-id" title={value}>{value.slice(0, 8)}</code>;
}

/** A label from the catalogue for a value of the contract (`app.<group>.<value>`), else the value itself. */
export function useLabel(): (group: string, value: string | null | undefined) => string {
  const { t, translator } = useI18n();
  return (group, value) => {
    if (!value) return '';
    const key = `app.${group}.${value}`;
    return translator.has(key) ? t(key) : value;
  };
}
