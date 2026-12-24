import type { HTMLAttributes, ReactNode, Ref } from 'react';
import { Breadcrumbs, type Crumb } from './Breadcrumbs.js';
import { cx } from './util.js';

/** Attributes of the h1, data attributes included. */
export type TitleAttributes = HTMLAttributes<HTMLHeadingElement> & { [data: `data-${string}`]: string | undefined };

export interface PageHeaderProps {
  title: ReactNode;
  /** One or two sentences under the title. */
  description?: ReactNode;
  /** Where the page sits; the last crumb is the page itself. Shown only with two or more. */
  crumbs?: readonly Crumb[];
  /** The page's main action (one), at the end of the header. */
  primaryAction?: ReactNode;
  /** Other actions, before the main one. */
  actions?: ReactNode;
  /** The h1 (applications move focus to it after a route change). */
  titleRef?: Ref<HTMLHeadingElement>;
  /** More attributes of the h1 (data attributes the application looks for). */
  titleProps?: TitleAttributes;
  className?: string;
}

/**
 * The header of every page: breadcrumbs, the page's one h1 (focusable, so
 * the application can move focus to it), a short description, and the
 * actions at the end (secondary ones, then the primary one). It wraps below
 * the title on narrow screens and follows the text direction.
 */
export function PageHeader({ title, description, crumbs, primaryAction, actions, titleRef, titleProps, className }: PageHeaderProps) {
  return (
    <div className={cx('thy-page-header', className)}>
      {crumbs && crumbs.length > 1 && <Breadcrumbs items={crumbs} />}
      <div className="thy-page-header__row">
        <div className="thy-page-header__text">
          <h1 ref={titleRef} tabIndex={-1} {...titleProps} className={cx('thy-page-header__title', titleProps?.className)}>{title}</h1>
          {description && <p className="thy-page-header__description">{description}</p>}
        </div>
        {(actions || primaryAction) && (
          <div className="thy-page-header__actions">
            {actions}
            {primaryAction}
          </div>
        )}
      </div>
    </div>
  );
}
