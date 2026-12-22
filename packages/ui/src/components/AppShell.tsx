import type { ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { cx } from './util.js';

export interface NavItem {
  href: string;
  label: ReactNode;
  current?: boolean;
}

export interface AppShellProps {
  /** The application's mark at the start of the header; defaults to the THYRON wordmark. */
  brand?: ReactNode;
  /** Home address of the brand link. */
  brandHref?: string;
  navigation?: readonly NavItem[];
  /** Accessible name of the main navigation. */
  navigationLabel?: string;
  /** Controls at the end of the header (user menu, language, workspace). */
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}

/** The THYRON wordmark, in capitals. */
export function Wordmark() {
  const { t } = useI18n();
  return <span className="thy-wordmark" dir="ltr">{t('ui.brand.wordmark')}</span>;
}

/**
 * The frame of every application: a skip link, the banner with the brand,
 * the main navigation and the header actions, the main landmark, and an
 * optional footer. Everything follows the text direction.
 */
export function AppShell({ brand, brandHref = '/', navigation = [], navigationLabel, actions, footer, children }: AppShellProps) {
  const { t } = useI18n();
  return (
    <div className="thy-shell">
      <a
        className="thy-skip-link"
        href="#thy-main"
        onClick={(e) => { const main = document.getElementById('thy-main'); if (main) { e.preventDefault(); main.focus(); } }}
      >
        {t('ui.shell.skipToContent')}
      </a>
      <header className="thy-shell__header">
        <div className="thy-shell__bar">
          <a className="thy-shell__brand" href={brandHref}>{brand ?? <Wordmark />}</a>
          {navigation.length > 0 && (
            <nav className="thy-shell__nav" aria-label={navigationLabel ?? t('ui.shell.navigation')}>
              <ul className="thy-shell__nav-list">
                {navigation.map((item) => (
                  <li key={item.href}>
                    <a href={item.href} className={cx('thy-shell__nav-link', item.current && 'thy-shell__nav-link--current')} aria-current={item.current ? 'page' : undefined}>
                      {item.label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          )}
          {actions && <div className="thy-shell__actions">{actions}</div>}
        </div>
      </header>
      <main id="thy-main" className="thy-shell__main" tabIndex={-1}>{children}</main>
      {footer && <footer className="thy-shell__footer">{footer}</footer>}
    </div>
  );
}
