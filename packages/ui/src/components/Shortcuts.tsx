import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { Dialog } from './Dialog.js';
import { labelText, type NavItem } from './SideNav.js';

/** Whether a key press happens while typing (a field, a select, an editable region): shortcuts never fire then. */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  if (el.isContentEditable) return true;
  return !!el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="combobox"], [role="textbox"]');
}

/** Whether the platform names the command key ⌘ (Apple devices) rather than Ctrl. */
export function usesCommandKey(): boolean {
  if (typeof navigator === 'undefined') return false;
  const p = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? '';
  return /mac|iphone|ipad|ipod/i.test(p);
}

export interface ShortcutHandlers {
  items: readonly NavItem[];
  onNavigate: (href: string) => void;
  openPalette: () => void;
  openSheet: () => void;
}

/** How long the second key of "g then letter" is awaited. */
export const CHORD_MS = 1500;

/**
 * The shell's keyboard shortcuts, on the document:
 * Ctrl+K or ⌘K opens the command palette (also while typing: it is a
 * chord with a modifier); `/` opens it too (search); `?` opens the
 * shortcuts sheet; `g` then a letter goes to a page. The single keys never
 * fire while typing, with another modifier held, or while a dialog is open.
 */
export function useShellShortcuts(handlers: ShortcutHandlers): void {
  const h = useRef(handlers);
  h.current = handlers;
  useEffect(() => {
    let chordUntil = 0;
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented) return;
      const key = e.key;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key.toLowerCase() === 'k') {
        e.preventDefault();
        h.current.openPalette();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) { chordUntil = 0; return; }
      if (document.querySelector('[aria-modal="true"]')) return;
      const now = Date.now();
      if (chordUntil > now) {
        chordUntil = 0;
        const item = h.current.items.find((i) => i.shortcut && i.shortcut.toLowerCase() === key.toLowerCase());
        if (item) { e.preventDefault(); h.current.onNavigate(item.href); }
        return;
      }
      if (key === 'g' || key === 'G') { chordUntil = now + CHORD_MS; return; }
      if (key === '?') { e.preventDefault(); h.current.openSheet(); return; }
      if (key === '/') { e.preventDefault(); h.current.openPalette(); }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}

/** The keyboard shortcuts sheet (`?`): the global keys, then the "g then letter" pages. */
export function ShortcutsSheet({ open, onClose, items }: { open: boolean; onClose: () => void; items: readonly NavItem[] }) {
  const { t } = useI18n();
  const mod = usesCommandKey() ? '⌘' : t('ui.shortcuts.ctrl');
  const rows: [string[], string][] = [
    [[mod, 'K'], t('ui.shortcuts.palette')],
    [['/'], t('ui.shortcuts.search')],
    [['?'], t('ui.shortcuts.sheet')],
    [[t('ui.shortcuts.escape')], t('ui.shortcuts.close')],
    ...items.filter((i) => i.shortcut).map((i): [string[], string] => [['g', i.shortcut!], t('ui.shortcuts.goTo', { page: labelText(i.label) })]),
  ];
  return (
    <Dialog open={open} onClose={onClose} title={t('ui.shortcuts.title')} description={t('ui.shortcuts.intro')}>
      <table className="thy-shortcuts">
        <caption className="thy-visually-hidden">{t('ui.shortcuts.title')}</caption>
        <thead className="thy-visually-hidden"><tr><th scope="col">{t('ui.shortcuts.keys')}</th><th scope="col">{t('ui.shortcuts.does')}</th></tr></thead>
        <tbody>
          {rows.map(([keys, what]) => (
            <tr key={keys.join('+') + what}>
              <td className="thy-shortcuts__keys">
                {keys.map((k, i) => <span key={i}>{i > 0 && <span className="thy-shortcuts__then">{keys[0] === 'g' ? t('ui.shortcuts.then') : '+'}</span>}<kbd className="thy-kbd">{k}</kbd></span>)}
              </td>
              <td>{what}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}
