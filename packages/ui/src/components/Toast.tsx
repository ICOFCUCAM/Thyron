import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n/ThyronProvider.js';
import type { Tone } from './Badge.js';
import { cx } from './util.js';

export interface ToastOptions {
  message: ReactNode;
  tone?: Tone;
  /** Milliseconds before it goes; errors (danger) stay until dismissed. Default 8 s. */
  timeoutMs?: number;
}

interface ToastItem extends Required<Pick<ToastOptions, 'tone'>> { id: number; message: ReactNode; timeoutMs: number | null }

interface ToastApi {
  show(options: ToastOptions): number;
  dismiss(id: number): void;
}

const ToastContext = createContext<ToastApi | null>(null);

/**
 * Brief messages in a live region: polite for information, assertive for
 * errors. The regions exist before any message, so screen readers announce
 * every one. Errors do not time out (WCAG 2.2.1).
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    setItems((list) => list.filter((i) => i.id !== id));
    const tm = timers.current.get(id);
    if (tm) { clearTimeout(tm); timers.current.delete(id); }
  }, []);

  const show = useCallback((o: ToastOptions) => {
    const id = next.current++;
    const tone = o.tone ?? 'info';
    const timeoutMs = tone === 'danger' ? null : (o.timeoutMs ?? 8000);
    setItems((list) => [...list, { id, tone, message: o.message, timeoutMs }]);
    if (timeoutMs !== null) timers.current.set(id, setTimeout(() => dismiss(id), timeoutMs));
    return id;
  }, [dismiss]);

  useEffect(() => () => { for (const tm of timers.current.values()) clearTimeout(tm); }, []);
  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);

  const render = (assertive: boolean) => items.filter((i) => (i.tone === 'danger') === assertive).map((i) => (
    <div key={i.id} className={cx('thy-toast', `thy-toast--${i.tone}`)}>
      <div className="thy-toast__message">{i.message}</div>
      <button type="button" className="thy-button thy-button--ghost thy-button--small" onClick={() => dismiss(i.id)} aria-label={t('ui.toast.dismiss')}>
        <span aria-hidden="true">×</span>
      </button>
    </div>
  ));

  return (
    <ToastContext.Provider value={api}>
      {children}
      {typeof document !== 'undefined' && createPortal(
        <div className="thy-toast-layer">
          <div role="status" aria-live="polite" className="thy-toast-region">{render(false)}</div>
          <div role="alert" aria-live="assertive" className="thy-toast-region">{render(true)}</div>
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const v = useContext(ToastContext);
  if (!v) throw new Error('useToast needs a <ToastProvider> above it');
  return v;
}
