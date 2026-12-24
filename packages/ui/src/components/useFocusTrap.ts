import { useEffect, useRef, type RefObject } from 'react';
import { focusables } from './util.js';

export interface FocusTrapOptions {
  /** Escape (and only Escape) calls this. */
  onEscape: () => void;
  /** What to focus first; default the first focusable element inside. */
  initial?: () => HTMLElement | null | undefined;
  /** The elements made inert while the trap is active (default: every other child of the body). */
  inert?: () => readonly Element[];
}

/**
 * Keeps keyboard focus inside `ref` while `active`: focus moves in, Tab and
 * Shift+Tab wrap, Escape closes, the rest of the page is inert, and focus
 * returns to where it was when the trap ends. Used by the command palette
 * and the navigation drawer (the Dialog component has its own copy).
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean, options: FocusTrapOptions): void {
  const opts = useRef(options);
  opts.current = options;
  useEffect(() => {
    if (!active) return;
    const node = ref.current;
    if (!node) return;
    const opener = document.activeElement as HTMLElement | null;
    const host = node.closest('.thy-layer') ?? node;
    const others = (opts.current.inert?.() ?? [...document.body.children].filter((el) => el !== host && !el.contains(host)))
      .filter((el) => !el.hasAttribute('inert') && !el.classList.contains('thy-toast-layer'));
    others.forEach((el) => el.setAttribute('inert', ''));
    (opts.current.initial?.() ?? focusables(node)[0] ?? node).focus();

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); opts.current.onEscape(); return; }
      if (e.key !== 'Tab') return;
      const items = focusables(node!);
      if (items.length === 0) { e.preventDefault(); node!.focus(); return; }
      const first = items[0]!, last = items[items.length - 1]!;
      const at = document.activeElement;
      if (e.shiftKey && (at === first || at === node)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
    }
    node.addEventListener('keydown', onKey);
    return () => {
      node.removeEventListener('keydown', onKey);
      others.forEach((el) => el.removeAttribute('inert'));
      if (opener && document.contains(opener)) opener.focus();
    };
  }, [active, ref]);
}
