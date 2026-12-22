import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n/ThyronProvider.js';
import { cx, focusables } from './util.js';

export interface DialogProps {
  open: boolean;
  /** Called on Escape, on the close button and on the backdrop. */
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Buttons, laid out at the end of the dialog (follows the text direction). */
  footer?: ReactNode;
  /** The control to focus when the dialog opens; else the first focusable control. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** `alertdialog` for confirmations that interrupt. */
  role?: 'dialog' | 'alertdialog';
  /** Whether a click on the backdrop closes the dialog (default true). */
  dismissOnBackdrop?: boolean;
}

/**
 * A modal dialog: focus moves in and is trapped, Escape closes it, focus
 * returns to the control that opened it, and the rest of the page is inert.
 */
export function Dialog({ open, onClose, title, description, children, footer, initialFocus, role = 'dialog', dismissOnBackdrop = true }: DialogProps) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const node = ref.current!;
    const host = node.closest('.thy-dialog-layer') as HTMLElement | null;
    // Make everything else inert while the dialog is open.
    const others = [...document.body.children].filter((el) => el !== host && !el.hasAttribute('inert') && !el.classList.contains('thy-toast-layer')) as HTMLElement[];
    others.forEach((el) => el.setAttribute('inert', ''));
    (initialFocus?.current ?? focusables(node)[0] ?? node).focus();

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.stopPropagation(); onCloseRef.current(); return; }
      if (e.key !== 'Tab') return;
      const items = focusables(node);
      if (items.length === 0) { e.preventDefault(); node.focus(); return; }
      const first = items[0]!, last = items[items.length - 1]!;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === node)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    }
    node.addEventListener('keydown', onKey);
    return () => {
      node.removeEventListener('keydown', onKey);
      others.forEach((el) => el.removeAttribute('inert'));
      if (opener && document.contains(opener)) opener.focus();
    };
  }, [open, initialFocus]);

  if (!open || typeof document === 'undefined') return null;
  return createPortal(
    <div className="thy-dialog-layer">
      <div className="thy-dialog-backdrop" aria-hidden="true" onClick={dismissOnBackdrop ? () => onCloseRef.current() : undefined} />
      <div
        ref={ref}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={cx('thy-dialog')}
      >
        <div className="thy-dialog__header">
          <h2 id={titleId} className="thy-dialog__title">{title}</h2>
          <button type="button" className="thy-button thy-button--ghost thy-button--small thy-dialog__close" onClick={() => onCloseRef.current()} aria-label={t('ui.dialog.close')}>
            <span aria-hidden="true">×</span>
          </button>
        </div>
        {description && <p id={descId} className="thy-dialog__description">{description}</p>}
        {children && <div className="thy-dialog__body">{children}</div>}
        {footer && <div className="thy-dialog__footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
