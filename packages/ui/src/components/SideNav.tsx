import { ChevronsUpDown, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useId, type ChangeEvent, type ReactNode, type RefObject } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { ShellIcon, type ShellIconName } from './shellIcons.js';
import { cx } from './util.js';

export interface NavItem {
  href: string;
  label: ReactNode;
  current?: boolean;
  /** The module icon (see SHELL_ICONS). */
  icon?: ShellIconName;
  /** The letter of the "g then letter" shortcut, e.g. `d` for g d. */
  shortcut?: string;
  /** More words the command palette matches (synonyms, the plain-language name). */
  keywords?: readonly string[];
}

/** A group of navigation items with an optional heading (for applications with many items). */
export interface NavSection {
  id: string;
  label?: ReactNode;
  items: readonly NavItem[];
}

/** Text of a label for matching and tooltips; elements give their text when it is plain. */
export function labelText(label: ReactNode): string {
  if (typeof label === 'string' || typeof label === 'number') return String(label);
  if (Array.isArray(label)) return label.map(labelText).join('');
  if (label && typeof label === 'object' && 'props' in label) return labelText((label as { props: { children?: ReactNode } }).props.children);
  return '';
}

export interface SideNavProps {
  id: string;
  sections: readonly NavSection[];
  label: string;
  brand: ReactNode;
  brandHref: string;
  workspace?: ReactNode;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** On phones the navigation is an off-canvas drawer. */
  drawerOpen: boolean;
  onCloseDrawer: () => void;
  panelRef: RefObject<HTMLDivElement | null>;
}

/**
 * The side navigation: the brand, the workspace switcher, the module links
 * (grouped when there are many) and the collapse button. Collapsed, only
 * the icons show; each link keeps its full accessible name. On a phone (and
 * at 400 % zoom) it is a drawer that the top bar's menu button opens.
 */
export function SideNav({ id, sections, label, brand, brandHref, workspace, collapsed, onToggleCollapsed, drawerOpen, onCloseDrawer, panelRef }: SideNavProps) {
  const { t } = useI18n();
  const base = useId();
  return (
    <div
      ref={panelRef}
      id={id}
      className={cx('thy-sidenav', drawerOpen && 'thy-sidenav--open')}
      role={drawerOpen ? 'dialog' : undefined}
      aria-modal={drawerOpen || undefined}
      aria-label={drawerOpen ? label : undefined}
      tabIndex={drawerOpen ? -1 : undefined}
    >
      <div className="thy-sidenav__head">
        <a className="thy-shell__brand" href={brandHref}>{brand}</a>
        <button type="button" className="thy-icon-button thy-sidenav__close" onClick={onCloseDrawer} aria-label={t('ui.shell.closeMenu')}>
          <X aria-hidden="true" focusable="false" size={20} />
        </button>
      </div>
      {workspace && <div className="thy-sidenav__workspace">{workspace}</div>}
      <nav className="thy-sidenav__nav thy-shell__nav" aria-label={label}>
        {sections.map((s) => (
          <div key={s.id} className="thy-sidenav__section">
            {s.label && <p id={`${base}-${s.id}`} className="thy-sidenav__section-label">{s.label}</p>}
            <ul className="thy-sidenav__list" aria-labelledby={s.label ? `${base}-${s.id}` : undefined}>
              {s.items.map((item) => (
                <li key={item.href}>
                  <a
                    href={item.href}
                    className={cx('thy-sidenav__link', item.current && 'thy-sidenav__link--current')}
                    aria-current={item.current ? 'page' : undefined}
                    title={collapsed ? labelText(item.label) || undefined : undefined}
                  >
                    {item.icon ? <ShellIcon name={item.icon} className="thy-sidenav__icon" /> : <span className="thy-sidenav__icon thy-sidenav__icon--letter" aria-hidden="true">{labelText(item.label).slice(0, 1)}</span>}
                    <span className="thy-sidenav__label">{item.label}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="thy-sidenav__foot">
        <button type="button" className="thy-icon-button thy-sidenav__collapse" aria-pressed={collapsed} onClick={onToggleCollapsed}>
          {collapsed
            ? <PanelLeftOpen aria-hidden="true" focusable="false" size={20} className="thy-icon--directional" />
            : <PanelLeftClose aria-hidden="true" focusable="false" size={20} className="thy-icon--directional" />}
          <span className="thy-sidenav__label">{t('ui.shell.collapse')}</span>
        </button>
      </div>
    </div>
  );
}

export interface WorkspaceOption { value: string; label: string; description?: string; disabled?: boolean }

/**
 * The workspace switcher at the top of the side navigation: a native
 * select (every keyboard and screen reader knows it) drawn as a card with
 * the workspace's name and what it is.
 */
export function WorkspaceSwitcher({ label, value, options, onChange, description, id }: {
  label: string; value: string; options: readonly WorkspaceOption[]; onChange: (value: string) => void; description?: ReactNode; id?: string;
}) {
  const auto = useId();
  const selectId = id ?? auto;
  const current = options.find((o) => o.value === value);
  return (
    <div className="thy-workspace">
      <label className="thy-workspace__label thy-visually-hidden" htmlFor={selectId}>{label}</label>
      <div className="thy-workspace__card">
        <span className="thy-workspace__icon" aria-hidden="true"><ShellIcon name="tenants" className="thy-shell-icon" /></span>
        <span className="thy-workspace__text" aria-hidden="true">
          <span className="thy-workspace__name">{current?.label ?? ''}</span>
          {(current?.description ?? description) && <span className="thy-workspace__description">{current?.description ?? description}</span>}
        </span>
        <ChevronsUpDown aria-hidden="true" focusable="false" size={18} className="thy-workspace__chevron" />
        <select id={selectId} className="thy-workspace__select" value={value} onChange={(e: ChangeEvent<HTMLSelectElement>) => onChange(e.target.value)}>
          {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
        </select>
      </div>
    </div>
  );
}
