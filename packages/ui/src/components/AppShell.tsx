import type { PreferenceStore } from '@thyron/web-core';
import { Menu, Search } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useOptionalAuth } from '../i18n/auth.js';
import { useI18n } from '../i18n/ThyronProvider.js';
import { LogoLockup } from './Logo.js';
import { CommandPalette, type PaletteCommand, type PaletteRecords } from './CommandPalette.js';
import { ShellBrand } from './ShellBrand.js';
import { useShellPreferences, type ShellPreferences } from './shellPreferences.js';
import { ShortcutsSheet, useShellShortcuts, usesCommandKey } from './Shortcuts.js';
import { labelText, SideNav, type NavItem, type NavSection } from './SideNav.js';
import { useFocusTrap } from './useFocusTrap.js';
import { UserMenu, type ShellLanguages, type ShellUser } from './UserMenu.js';
import { cx } from './util.js';

export type { NavItem, NavSection } from './SideNav.js';

export interface AppShellProps {
  /** The mark at the top of the side navigation; defaults to the THYRON brand slot (`ShellBrand`). */
  brand?: ReactNode;
  /** The application's name under the mark, e.g. "Staff console". */
  product?: ReactNode;
  /** Home address of the brand link. */
  brandHref?: string;
  /** The navigation as one list (simple applications). */
  navigation?: readonly NavItem[];
  /** The navigation in groups with headings (applications with many items); used instead of `navigation`. */
  sections?: readonly NavSection[];
  /** Accessible name of the main navigation. */
  navigationLabel?: string;
  /** The workspace switcher, at the top of the side navigation. */
  workspace?: ReactNode;
  /** The notification bell (`NotificationCenter`). */
  notifications?: ReactNode;
  /** The signed-in person, for the user menu. */
  user?: ShellUser;
  /** The language choice, in the user menu. */
  languages?: ShellLanguages;
  /** Where display choices are kept (`createPreferenceStore` of @thyron/web-core, per person); default: for the page only. */
  preferences?: PreferenceStore;
  /** More entries for the command palette: pages below the navigation's and actions, already checked against what the person may do. */
  commands?: readonly PaletteCommand[];
  /** Looks up records for the palette's "Records" group on the server (M21): only what the person may open. */
  records?: PaletteRecords;
  /** Follows an address inside the application (its router); default: the browser. */
  onNavigate?: (href: string) => void;
  /** Other controls at the end of the top bar. */
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}

/** The THYRON logo (the lockup of the mark and the wordmark, M20), named "THYRON"; it follows the theme. */
export function Wordmark() {
  return <LogoLockup className="thy-wordmark" />;
}

interface ShellContextValue { prefs: ShellPreferences; navigate: (href: string) => void }
const ShellContext = createContext<ShellContextValue | null>(null);
/** The shell's display preferences and navigation, for components inside it (first-run checklists); null outside a shell. */
export function useShell(): ShellContextValue | null { return useContext(ShellContext); }

const PHONE = '(max-width: 47.99rem)';

/**
 * The command-centre frame of every application (M20): a skip link; the
 * side navigation with the brand, the workspace switcher and the module
 * links (collapsible to icons, remembered per person; a drawer on phones);
 * a compact top bar (banner) with the search field that opens the command
 * palette, the notification bell and the user menu; the main landmark; and
 * an optional footer. Keyboard: Ctrl+K or ⌘K and `/` open the palette, `?`
 * the shortcuts sheet, `g` then a letter goes to a page. Everything follows
 * the text direction: right to left, the navigation is on the right.
 */
export function AppShell({
  brand, product, brandHref = '/', navigation = [], sections, navigationLabel, workspace, notifications, user, languages, preferences,
  commands = [], records, onNavigate, actions, footer, children,
}: AppShellProps) {
  const { t } = useI18n();
  const auth = useOptionalAuth();
  const prefs = useShellPreferences(preferences);
  const drawerId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const skip = useRef<HTMLAnchorElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const groups: readonly NavSection[] = sections ?? (navigation.length ? [{ id: 'main', items: navigation }] : []);
  const items = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const current = items.find((n) => n.current)?.href;
  const label = navigationLabel ?? t('ui.shell.navigation');

  const navigate = useCallback((href: string) => {
    if (onNavigate) onNavigate(href);
    else if (typeof window !== 'undefined') window.location.assign(href);
  }, [onNavigate]);

  // A new current page (navigation by any means) closes the drawer and the user menu.
  useEffect(() => { setDrawerOpen(false); setMenuOpen(false); }, [current]);
  // Growing past the phone width closes the drawer (the navigation is in line again).
  useEffect(() => {
    if (!drawerOpen || typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia(PHONE);
    const onChange = () => { if (!mq.matches) setDrawerOpen(false); };
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [drawerOpen]);

  useFocusTrap(drawer, drawerOpen, {
    onEscape: () => setDrawerOpen(false),
    inert: () => [column.current, skip.current].filter((x): x is HTMLDivElement | HTMLAnchorElement => !!x),
  });

  const openPalette = useCallback(() => { setMenuOpen(false); setDrawerOpen(false); setPaletteOpen(true); }, []);
  const openSheet = useCallback(() => { setMenuOpen(false); setSheetOpen(true); }, []);
  useShellShortcuts({ items, onNavigate: navigate, openPalette, openSheet });

  const allCommands = useMemo<PaletteCommand[]>(() => {
    const pages: PaletteCommand[] = groups.flatMap((g) => g.items.map((i): PaletteCommand => ({
      id: `page:${i.href}`, group: 'page', label: labelText(i.label), href: i.href,
      ...(g.label ? { hint: labelText(g.label) } : {}),
      ...(i.icon ? { icon: i.icon } : {}),
      ...(i.shortcut ? { shortcut: `g ${i.shortcut}` } : {}),
      ...(i.keywords ? { keywords: i.keywords } : {}),
    })));
    const seen = new Set(pages.map((p) => p.href));
    const extraPages = commands.filter((c) => c.group === 'page' && !(c.href && seen.has(c.href)));
    const actionsList: PaletteCommand[] = [
      ...commands.filter((c) => c.group === 'action'),
      ...(['light', 'dark', 'system'] as const).filter((v) => v !== prefs.theme).map((v): PaletteCommand => ({
        id: `theme:${v}`, group: 'action', label: t(`ui.palette.theme.${v}`), keywords: [t('ui.shell.theme')], run: () => prefs.setTheme(v),
      })),
      prefs.density === 'compact'
        ? { id: 'density:comfortable', group: 'action', label: t('ui.palette.density.comfortable'), keywords: [t('ui.shell.density')], run: () => prefs.setDensity('comfortable') }
        : { id: 'density:compact', group: 'action', label: t('ui.palette.density.compact'), keywords: [t('ui.shell.density')], run: () => prefs.setDensity('compact') },
      ...(languages && languages.options.length > 1 ? languages.options.filter((o) => o.value !== languages.value).map((o): PaletteCommand => ({
        id: `language:${o.value}`, group: 'action', label: t('ui.palette.language', { name: o.label }), keywords: [t('ui.shell.language')], run: () => languages.onChange(o.value),
      })) : []),
      { id: 'shortcuts', group: 'action', label: t('ui.shortcuts.title'), shortcut: '?', run: () => setSheetOpen(true) },
      ...(auth ? [{ id: 'sign-out', group: 'action' as const, label: t('ui.auth.signOut'), run: () => void auth.signOut() }] : []),
    ];
    return [...pages, ...extraPages, ...actionsList];
  }, [groups, commands, prefs, languages, auth, t]);

  function onNavClick(e: MouseEvent<HTMLDivElement>) {
    if ((e.target as Element).closest?.('a')) setDrawerOpen(false);
  }

  const context = useMemo(() => ({ prefs, navigate }), [prefs, navigate]);
  const mod = usesCommandKey() ? '⌘' : t('ui.shortcuts.ctrl');
  const foldable = groups.length > 0 || !!workspace;

  return (
    <ShellContext.Provider value={context}>
      <div className={cx('thy-shell', prefs.navCollapsed && 'thy-shell--collapsed', !foldable && 'thy-shell--bare')} data-nav={prefs.navCollapsed ? 'collapsed' : 'expanded'}>
        <a
          ref={skip}
          className="thy-skip-link"
          href="#thy-main"
          onClick={(e) => { const main = document.getElementById('thy-main'); if (main) { e.preventDefault(); main.focus(); } }}
        >
          {t('ui.shell.skipToContent')}
        </a>
        {foldable && (
          <div className="thy-shell__side" onClick={onNavClick}>
            <SideNav
              id={drawerId}
              panelRef={drawer}
              sections={groups}
              label={label}
              brand={brand ?? <ShellBrand product={product} />}
              brandHref={brandHref}
              workspace={workspace}
              collapsed={prefs.navCollapsed}
              onToggleCollapsed={() => prefs.setNavCollapsed(!prefs.navCollapsed)}
              drawerOpen={drawerOpen}
              onCloseDrawer={() => setDrawerOpen(false)}
            />
            {drawerOpen && <div className="thy-shell__scrim" aria-hidden="true" onClick={() => setDrawerOpen(false)} />}
          </div>
        )}
        <div ref={column} className="thy-shell__column">
          <header className="thy-shell__header thy-topbar">
            {foldable && (
              <button
                ref={menuButton}
                type="button"
                className="thy-icon-button thy-shell__menu-toggle"
                aria-expanded={drawerOpen}
                aria-controls={drawerId}
                onClick={() => setDrawerOpen(true)}
              >
                <Menu aria-hidden="true" focusable="false" size={20} />
                <span className="thy-shell__menu-label">{t('ui.shell.menu')}</span>
              </button>
            )}
            {foldable && <span className="thy-topbar__brand" aria-hidden="true">{brand ?? <ShellBrand compact />}</span>}
            {!foldable && <a className="thy-shell__brand thy-topbar__home" href={brandHref}>{brand ?? <ShellBrand product={product} />}</a>}
            {foldable && (
              <button type="button" className="thy-topbar__search" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K /" onClick={openPalette}>
                <Search aria-hidden="true" focusable="false" size={18} />
                <span className="thy-topbar__search-text">{t('ui.shell.search')}</span>
                <kbd className="thy-kbd thy-topbar__search-key" aria-hidden="true">{`${mod} K`}</kbd>
              </button>
            )}
            <div className="thy-topbar__end">
              {actions && <div className="thy-shell__actions">{actions}</div>}
              {notifications}
              {(user || languages) && (
                <UserMenu user={user} languages={languages} prefs={prefs} onShortcuts={openSheet} open={menuOpen} onOpenChange={setMenuOpen} />
              )}
            </div>
          </header>
          <main id="thy-main" className="thy-shell__main" tabIndex={-1}>{children}</main>
          {footer && <footer className="thy-shell__footer">{footer}</footer>}
        </div>
        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={allCommands} onNavigate={navigate} {...(records ? { records } : {})} />
        <ShortcutsSheet open={sheetOpen} onClose={() => setSheetOpen(false)} items={items} />
      </div>
    </ShellContext.Provider>
  );
}
