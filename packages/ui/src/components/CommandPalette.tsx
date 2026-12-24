import { CornerDownLeft, Search } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n/ThyronProvider.js';
import { ShellIcon, type ShellIconName } from './shellIcons.js';
import { useFocusTrap } from './useFocusTrap.js';
import { cx } from './util.js';

/** One entry of the command palette: a page to open or a safe action to run. */
export interface PaletteCommand {
  id: string;
  label: string;
  /** `page` entries navigate; `action` entries run; `record` entries (from a records provider) open a record. */
  group: 'page' | 'action' | 'record';
  href?: string;
  run?: () => void;
  /** A second line (the section, or what the action does). */
  hint?: string;
  keywords?: readonly string[];
  icon?: ShellIconName;
  /** A shortcut shown next to the entry, e.g. "g d". */
  shortcut?: string;
}

/** Lower case, without accents or marks, for matching in any script. */
export function fold(text: string, language?: string): string {
  return text.normalize('NFD').replace(/\p{M}+/gu, '').toLocaleLowerCase(language);
}

/**
 * The entries matching a query: every word of the query must start a word
 * of the label or keywords, or occur in them; label matches come first.
 */
export function matchCommands(commands: readonly PaletteCommand[], query: string, language?: string): PaletteCommand[] {
  const words = fold(query, language).split(/\s+/u).filter(Boolean);
  if (words.length === 0) return [...commands];
  const scored: [PaletteCommand, number][] = [];
  for (const c of commands) {
    const label = fold(c.label, language);
    const extra = fold([c.hint ?? '', ...(c.keywords ?? [])].join(' '), language);
    let score = 0;
    let ok = true;
    for (const w of words) {
      if (label.startsWith(w)) score += 4;
      else if (new RegExp(`(^|[\\s/·,-])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(label)) score += 3;
      else if (label.includes(w)) score += 2;
      else if (extra.includes(w)) score += 1;
      else { ok = false; break; }
    }
    if (ok) scored.push([c, score]);
  }
  return scored.sort((a, b) => b[1] - a[1]).map(([c]) => c);
}

/**
 * Finds records (alerts, cases, content…) for a query on the server, for the
 * palette's "Records" group. Called once the query has two characters,
 * after a pause in typing; an earlier call is aborted. It returns entries
 * the person may open (the server checks their rights); a failure shows
 * no records and never blocks the pages and actions.
 */
export type PaletteRecords = (query: string, signal: AbortSignal) => Promise<readonly PaletteCommand[]>;

/** How long typing must pause before records are looked up. */
export const RECORDS_DELAY_MS = 250;

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  commands: readonly PaletteCommand[];
  /** Follows a page entry (the application's router). */
  onNavigate: (href: string) => void;
  /** Looks up records on the server (optional). */
  records?: PaletteRecords;
}

/**
 * The command palette (Ctrl+K or ⌘K, or the search field of the top bar):
 * the pages the person may open and a few safe actions. It follows the
 * ARIA combobox pattern: the text field owns a listbox, the arrow keys move
 * the active option (aria-activedescendant), Enter chooses it, Escape
 * closes; focus is trapped while it is open and returns where it was. The
 * number of results is announced.
 */
export function CommandPalette({ open, onClose, commands, onNavigate, records }: CommandPaletteProps) {
  if (!open || typeof document === 'undefined') return null;
  return createPortal(<PalettePanel onClose={onClose} commands={commands} onNavigate={onNavigate} {...(records ? { records } : {})} />, document.body);
}

/** The records for the query, looked up after a pause; `searching` while a lookup runs. */
function useRecords(records: PaletteRecords | undefined, query: string): { found: readonly PaletteCommand[]; searching: boolean } {
  const [found, setFound] = useState<readonly PaletteCommand[]>([]);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const q = query.trim();
    if (!records || q.length < 2) { setFound([]); setSearching(false); return; }
    const ctl = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      records(q, ctl.signal)
        .then((r) => { if (!ctl.signal.aborted) { setFound(r.map((c) => ({ ...c, group: 'record' as const }))); setSearching(false); } })
        .catch(() => { if (!ctl.signal.aborted) { setFound([]); setSearching(false); } });
    }, RECORDS_DELAY_MS);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [records, query]);
  return { found, searching };
}

function PalettePanel({ onClose, commands, onNavigate, records }: Omit<CommandPaletteProps, 'open'>) {
  const { t, locale } = useI18n();
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  useFocusTrap(panel, true, { onEscape: onClose, initial: () => input.current });

  const results = useMemo(() => matchCommands(commands, query, locale.language), [commands, query, locale.language]);
  const { found, searching } = useRecords(records, query);
  const groups = (['page', 'action', 'record'] as const).map((g) => ({ g, items: g === 'record' ? [...found] : results.filter((r) => r.group === g) }))
    .filter((x) => x.items.length > 0);
  const ordered = groups.flatMap((x) => x.items);
  const current = ordered[Math.min(active, ordered.length - 1)];
  const optionId = (c: PaletteCommand) => `${id}-opt-${c.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  useEffect(() => { setActive(0); }, [query]);
  // Records arriving later never move the person's choice among the pages and actions.
  useEffect(() => { setActive((a) => Math.min(a, Math.max(0, ordered.length - 1))); }, [found]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!current) return;
    const el = document.getElementById(optionId(current));
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [current]); // eslint-disable-line react-hooks/exhaustive-deps

  function choose(c: PaletteCommand | undefined) {
    if (!c) return;
    onClose();
    // After the palette closes and focus has returned, so a new page can take focus.
    setTimeout(() => { if (c.href) onNavigate(c.href); else c.run?.(); }, 0);
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    const n = ordered.length;
    if (e.key === 'ArrowDown') { e.preventDefault(); if (n) setActive((a) => (a + 1) % n); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (n) setActive((a) => (a - 1 + n) % n); }
    else if (e.key === 'Home' && e.ctrlKey) { e.preventDefault(); setActive(0); }
    else if (e.key === 'End' && e.ctrlKey) { e.preventDefault(); setActive(Math.max(0, n - 1)); }
    else if (e.key === 'PageDown') { e.preventDefault(); if (n) setActive((a) => Math.min(n - 1, a + 5)); }
    else if (e.key === 'PageUp') { e.preventDefault(); if (n) setActive((a) => Math.max(0, a - 5)); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(current); }
  }

  const heading = (g: PaletteCommand['group']) => t(g === 'page' ? 'ui.palette.pages' : g === 'action' ? 'ui.palette.actions' : 'ui.palette.records');
  return (
    <div className="thy-layer thy-palette-layer">
      <div className="thy-palette-backdrop" aria-hidden="true" onClick={onClose} />
      <div ref={panel} className="thy-palette" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} tabIndex={-1}>
        <h2 id={`${id}-title`} className="thy-visually-hidden">{t('ui.palette.title')}</h2>
        <div className="thy-palette__search">
          <Search aria-hidden="true" focusable="false" size={20} className="thy-palette__search-icon" />
          <input
            ref={input}
            type="text"
            className="thy-palette__input"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={current ? optionId(current) : undefined}
            aria-describedby={`${id}-help`}
            aria-label={t('ui.palette.label')}
            placeholder={t('ui.palette.placeholder')}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
          />
          <kbd className="thy-kbd" aria-hidden="true">{t('ui.palette.escKey')}</kbd>
        </div>
        <p id={`${id}-help`} className="thy-visually-hidden">{t('ui.palette.help')}</p>
        <ul ref={list} id={`${id}-list`} className="thy-palette__list" role="listbox" aria-label={t('ui.palette.results')}>
          {groups.map(({ g, items }) => (
            <li key={g} role="presentation" className="thy-palette__group">
              <span id={`${id}-group-${g}`} className="thy-palette__group-label" aria-hidden="true">{heading(g)}</span>
              <ul role="group" aria-labelledby={`${id}-group-${g}`} className="thy-palette__group-list">
                {items.map((c) => (
                  <PaletteOption key={c.id} id={optionId(c)} command={c} selected={c === current}
                    onPick={() => choose(c)} onHover={() => setActive(ordered.indexOf(c))} />
                ))}
              </ul>
            </li>
          ))}
        </ul>
        {ordered.length === 0 && !searching && <p className="thy-palette__empty">{t('ui.palette.none', { query })}</p>}
        {searching && <p className="thy-palette__empty" aria-hidden="true">{t('ui.palette.searching')}</p>}
        <div className="thy-palette__foot" aria-hidden="true">
          <span><kbd className="thy-kbd">↑</kbd><kbd className="thy-kbd">↓</kbd> {t('ui.palette.move')}</span>
          <span><kbd className="thy-kbd"><CornerDownLeft size={12} focusable="false" /></kbd> {t('ui.palette.choose')}</span>
        </div>
        <p className="thy-visually-hidden" role="status" aria-live="polite" aria-atomic="true">
          {searching ? t('ui.palette.searching') : t('ui.palette.count', { count: ordered.length })}
        </p>
      </div>
    </div>
  );
}

function PaletteOption({ id, command, selected, onPick, onHover }: { id: string; command: PaletteCommand; selected: boolean; onPick: () => void; onHover: () => void }): ReactNode {
  return (
    <li
      id={id}
      role="option"
      aria-selected={selected}
      className={cx('thy-palette__option', selected && 'thy-palette__option--active')}
      onClick={onPick}
      onMouseMove={selected ? undefined : onHover}
    >
      {command.icon ? <ShellIcon name={command.icon} className="thy-palette__icon" /> : <span className="thy-palette__icon" aria-hidden="true" />}
      <span className="thy-palette__text">
        <span className="thy-palette__label">{command.label}</span>
        {command.hint && <span className="thy-palette__hint">{command.hint}</span>}
      </span>
      {command.shortcut && <kbd className="thy-kbd thy-palette__shortcut" aria-hidden="true">{command.shortcut}</kbd>}
    </li>
  );
}
