import { ChevronDown, Keyboard, LogOut, Monitor, Moon, Rows3, Rows4, Sun, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, type FocusEvent, type ReactNode } from 'react';
import { useOptionalAuth } from '../i18n/auth.js';
import { useI18n } from '../i18n/ThyronProvider.js';
import { DENSITY_CHOICES, THEME_CHOICES, type DensityChoice, type ShellPreferences, type ThemeChoice } from './shellPreferences.js';
import { cx } from './util.js';

export interface ShellUser {
  name: string;
  /** The role (or kind of organisation), shown as a badge. */
  role?: ReactNode;
  /** A second line under the name, e.g. the workspace. */
  detail?: ReactNode;
}

export interface LanguageOption { value: string; label: string; lang?: string; dir?: 'ltr' | 'rtl' }

/** The language choice of the application: the shell only shows it; the application decides what is offered. */
export interface ShellLanguages {
  value: string;
  options: readonly LanguageOption[];
  onChange: (code: string) => void;
  /** The control's label; default "Language". */
  label?: string;
}

/** Initials of a display name, for the avatar (decorative). */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/u).filter(Boolean);
  const chars = parts.length > 1 ? [parts[0]!, parts[parts.length - 1]!] : parts;
  return chars.map((p) => [...p][0] ?? '').join('').toLocaleUpperCase();
}

const THEME_ICON: Record<ThemeChoice, LucideIcon> = { system: Monitor, light: Sun, dark: Moon };
const DENSITY_ICON: Record<DensityChoice, LucideIcon> = { comfortable: Rows3, compact: Rows4 };

function Segmented<T extends string>({ legend, name, choices, value, onChange, icon, label }: {
  legend: string; name: string; choices: readonly T[]; value: T; onChange: (v: T) => void; icon: Record<T, LucideIcon>; label: (v: T) => string;
}) {
  return (
    <fieldset className="thy-segmented">
      <legend className="thy-segmented__legend">{legend}</legend>
      <div className="thy-segmented__options">
        {choices.map((c) => {
          const Icon: LucideIcon = icon[c];
          return (
            <label key={c} className={cx('thy-segmented__option', value === c && 'thy-segmented__option--on')}>
              <input type="radio" className="thy-segmented__input" name={name} value={c} checked={value === c} onChange={() => onChange(c)} />
              <Icon aria-hidden="true" focusable="false" size={16} />
              <span>{label(c)}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * The user menu of the top bar (a disclosure): the person's name and role,
 * then the language, the theme (system, light, dark), the density
 * (comfortable, compact), the keyboard shortcuts and sign-out. Escape and
 * leaving the menu close it; Escape returns focus to the button.
 */
export function UserMenu({ user, languages, prefs, onShortcuts, open, onOpenChange }: {
  user?: ShellUser; languages?: ShellLanguages; prefs: ShellPreferences; onShortcuts: () => void; open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const auth = useOptionalAuth();
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const langId = `${id}-language`;

  useEffect(() => {
    if (!open) return;
    function onDown(e: PointerEvent) { if (root.current && !root.current.contains(e.target as Node)) onOpenChange(false); }
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open, onOpenChange]);

  function onBlur(e: FocusEvent<HTMLDivElement>) {
    const next = e.relatedTarget as Node | null;
    if (open && next && root.current && !root.current.contains(next)) onOpenChange(false);
  }

  const name = user?.name ?? '';
  return (
    <div
      ref={root}
      className="thy-usermenu"
      onBlur={onBlur}
      onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); onOpenChange(false); button.current?.focus(); } }}
    >
      <button
        ref={button}
        type="button"
        className="thy-usermenu__button"
        aria-expanded={open}
        aria-controls={`${id}-panel`}
        onClick={() => onOpenChange(!open)}
      >
        <span className="thy-avatar" aria-hidden="true">{initials(name) || '·'}</span>
        <span className="thy-usermenu__who">
          <span className="thy-usermenu__name">{name || t('ui.userMenu.title')}</span>
          {user?.role && <span className="thy-usermenu__role">{user.role}</span>}
        </span>
        <span className="thy-visually-hidden">{t('ui.userMenu.open')}</span>
        <ChevronDown aria-hidden="true" focusable="false" size={16} className="thy-usermenu__chevron" />
      </button>
      {open && (
        <div id={`${id}-panel`} className="thy-usermenu__panel" role="group" aria-label={t('ui.userMenu.title')}>
          <div className="thy-usermenu__identity">
            <span className="thy-usermenu__name">{name}</span>
            {user?.role && <span className="thy-badge thy-badge--info">{user.role}</span>}
            {user?.detail && <span className="thy-usermenu__detail">{user.detail}</span>}
          </div>
          {languages && languages.options.length > 1 && (
            <div className="thy-field thy-usermenu__language">
              <label className="thy-field__label" htmlFor={langId}>{languages.label ?? t('ui.shell.language')}</label>
              <select id={langId} className="thy-input thy-select" value={languages.value} onChange={(e) => languages.onChange(e.target.value)}>
                {languages.options.map((l) => <option key={l.value} value={l.value} lang={l.lang} dir={l.dir}>{l.label}</option>)}
              </select>
            </div>
          )}
          <Segmented legend={t('ui.shell.theme')} name={`${id}-theme`} choices={THEME_CHOICES} value={prefs.theme} onChange={prefs.setTheme} icon={THEME_ICON} label={(v) => t(`ui.shell.theme.${v}`)} />
          <Segmented legend={t('ui.shell.density')} name={`${id}-density`} choices={DENSITY_CHOICES} value={prefs.density} onChange={prefs.setDensity} icon={DENSITY_ICON} label={(v) => t(`ui.shell.density.${v}`)} />
          <div className="thy-usermenu__actions">
            <button type="button" className="thy-button thy-button--ghost thy-button--small" onClick={() => { onOpenChange(false); onShortcuts(); }}>
              <Keyboard aria-hidden="true" focusable="false" size={16} />
              <span className="thy-button__label">{t('ui.shortcuts.title')}</span>
            </button>
            {auth && (
              <button type="button" className="thy-button thy-button--secondary thy-button--small" onClick={() => void auth.signOut()}>
                <LogOut aria-hidden="true" focusable="false" size={16} className="thy-icon--directional" />
                <span className="thy-button__label">{t('ui.auth.signOut')}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
