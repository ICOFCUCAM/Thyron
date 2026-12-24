import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { LogoLockup } from './Logo.js';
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

/** The THYRON logo (the lockup of the mark and the wordmark, M20), named "THYRON"; it follows the theme. */
export function Wordmark() {
  return <LogoLockup className="thy-wordmark" />;
}

/**
 * The frame of every application: a skip link, the banner with the brand,
 * the main navigation and the header actions, the main landmark, and an
 * optional footer. Everything follows the text direction.
 *
 * On a narrow screen (a phone, or a desktop window zoomed to 400 %), the
 * navigation and the actions fold behind a "Menu" button (a disclosure:
 * `aria-expanded`, `aria-controls`). The style sheet decides when: the
 * button is hidden and the panel shown in line on wider screens. Escape
 * closes the open menu and returns focus to the button; following a link
 * closes it.
 */
export function AppShell({ brand, brandHref = '/', navigation = [], navigationLabel, actions, footer, children }: AppShellProps) {
  const { t } = useI18n();
  const panelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const foldable = navigation.length > 0 || !!actions;
  const current = navigation.find((n) => n.current)?.href;

  // A new current page (navigation by any means) closes the menu.
  useEffect(() => { setOpen(false); }, [current]);

  function onHeaderKey(e: KeyboardEvent<HTMLElement>) {
    if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); toggle.current?.focus(); }
  }
  function onPanelClick(e: MouseEvent<HTMLDivElement>) {
    if ((e.target as Element).closest?.('a')) setOpen(false);
  }

  return (
    <div className="thy-shell">
      <a
        className="thy-skip-link"
        href="#thy-main"
        onClick={(e) => { const main = document.getElementById('thy-main'); if (main) { e.preventDefault(); main.focus(); } }}
      >
        {t('ui.shell.skipToContent')}
      </a>
      <header className="thy-shell__header" onKeyDown={foldable ? onHeaderKey : undefined}>
        <div className="thy-shell__bar">
          <a className="thy-shell__brand" href={brandHref}>{brand ?? <Wordmark />}</a>
          {foldable && (
            <button
              ref={toggle}
              type="button"
              className="thy-shell__menu-toggle"
              aria-expanded={open}
              aria-controls={panelId}
              onClick={() => setOpen((o) => !o)}
            >
              <span className={cx('thy-shell__menu-icon', open && 'thy-shell__menu-icon--open')} aria-hidden="true"><span /></span>
              <span className="thy-shell__menu-label">{t('ui.shell.menu')}</span>
            </button>
          )}
          {foldable && (
            <div id={panelId} className={cx('thy-shell__panel', open && 'thy-shell__panel--open')} onClick={onPanelClick}>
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
          )}
        </div>
      </header>
      <main id="thy-main" className="thy-shell__main" tabIndex={-1}>{children}</main>
      {footer && <footer className="thy-shell__footer">{footer}</footer>}
    </div>
  );
}
