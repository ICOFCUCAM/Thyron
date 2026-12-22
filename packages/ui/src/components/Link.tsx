import type { AnchorHTMLAttributes, Ref } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { cx, VisuallyHidden } from './util.js';

export interface LinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  /** Opens in a new tab, says so to assistive technology, and drops the opener. */
  external?: boolean;
  ref?: Ref<HTMLAnchorElement>;
}

export function Link({ external = false, className, children, ref, ...rest }: LinkProps) {
  const { t } = useI18n();
  const ext = external ? { target: '_blank', rel: 'noopener noreferrer' } : {};
  return (
    <a {...rest} {...ext} ref={ref} className={cx('thy-link', className)}>
      {children}
      {external && <VisuallyHidden>{t('ui.link.opensInNewTab')}</VisuallyHidden>}
    </a>
  );
}
