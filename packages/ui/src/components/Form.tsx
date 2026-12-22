import { isApiError, type ApiError } from '@thyron/web-core';
import { useEffect, useId, useMemo, useRef, type FormEvent, type FormHTMLAttributes, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { cx } from './util.js';

export interface SummaryItem {
  /** Id of the control to move to; omitted for an error that belongs to no field. */
  fieldId?: string;
  message: string;
}

export interface FormErrors {
  /** The message for a field, by its name in the request body (`reason`) or JSON Pointer (`/reason`). */
  fieldError(name: string): string | undefined;
  /** Everything to show in the error summary, in field order. */
  summary: SummaryItem[];
  /** The problem itself, when it is not about fields. */
  general: ApiError | null;
}

/**
 * Binds the field errors of a problem (RFC 9457 `errors`, JSON Pointers) to
 * the form's controls. `fields` maps each body field to the id of its
 * control, in display order; client-side errors can be added with `extra`.
 * A field error with a `code` uses the catalogue message `ui.fieldError.<code>`
 * when there is one, so the text is in the user's language.
 */
export function useFormErrors(error: unknown, fields: Record<string, string>, extra: Record<string, string | undefined> = {}): FormErrors {
  const { t, translator } = useI18n();
  return useMemo(() => {
    const byField = new Map<string, string>();
    const api = isApiError(error) ? error : null;
    for (const fe of api?.fieldErrors ?? []) {
      const name = fe.field.replace(/^\//, '').split('/')[0]!;
      const key = fe.code ? `ui.fieldError.${fe.code}` : '';
      byField.set(name, key && translator.has(key) ? t(key) : fe.message);
    }
    for (const [name, msg] of Object.entries(extra)) if (msg) byField.set(name, msg);
    const summary: SummaryItem[] = [];
    for (const [name, fieldId] of Object.entries(fields)) {
      const msg = byField.get(name);
      if (msg) summary.push({ fieldId, message: msg });
    }
    for (const [name, msg] of byField) if (!(name in fields)) summary.push({ message: msg });
    const general = api && api.fieldErrors.length === 0 ? api : null;
    return { fieldError: (n) => byField.get(n.replace(/^\//, '')), summary, general };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error, JSON.stringify(fields), JSON.stringify(extra), translator]);
}

/** The localised message of a problem: `ui.problem.<code>` if the catalogue has it, else a general message. */
export function useProblemMessage(): (e: unknown) => string {
  const { t, translator } = useI18n();
  return (e) => {
    const code = e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : null;
    if (code && translator.has(`ui.problem.${code}`)) return t(`ui.problem.${code}`);
    return t('ui.problem.generic');
  };
}

/** The code and request id of a problem, for support ("Reference: ..."). */
export function ProblemReference({ error }: { error: unknown }) {
  const { t } = useI18n();
  const e = (error ?? {}) as { code?: unknown; requestId?: unknown };
  if (typeof e.code !== 'string' && typeof e.requestId !== 'string') return null;
  return (
    <p className="thy-problem-ref">
      {typeof e.code === 'string' && <span>{t('ui.problem.code')} <code dir="ltr">{e.code}</code></span>}
      {typeof e.requestId === 'string' && <span>{t('ui.problem.requestId')} <code dir="ltr">{e.requestId}</code></span>}
    </p>
  );
}

export interface ErrorSummaryProps {
  items: SummaryItem[];
  /** A problem that is not about fields, shown above the list. */
  general?: ApiError | null;
  title?: string;
}

/**
 * Lists the errors of a form at its top, takes focus when it appears, and
 * links each error to its control.
 */
export function ErrorSummary({ items, general, title }: ErrorSummaryProps) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const message = useProblemMessage();
  const visible = items.length > 0 || !!general;
  const signature = items.map((i) => `${i.fieldId}:${i.message}`).join('|') + (general?.requestId ?? '');
  useEffect(() => { if (visible) ref.current?.focus(); }, [visible, signature]);
  if (!visible) return null;
  return (
    <div ref={ref} className="thy-error-summary" role="alert" tabIndex={-1} aria-labelledby={headingId}>
      <h2 id={headingId} className="thy-error-summary__title">{title ?? t('ui.form.errorSummaryTitle')}</h2>
      {general && <p>{message(general)}</p>}
      {general && <ProblemReference error={general} />}
      {items.length > 0 && (
        <ul className="thy-error-summary__list">
          {items.map((item, i) => (
            <li key={i}>
              {item.fieldId ? (
                <a
                  className="thy-link"
                  href={`#${item.fieldId}`}
                  onClick={(e) => {
                    const el = document.getElementById(item.fieldId!);
                    if (!el) return;
                    e.preventDefault();
                    const target = el.matches('fieldset') ? el.querySelector<HTMLElement>('input, select, textarea, button') ?? el : el;
                    target.focus();
                    target.scrollIntoView?.({ block: 'center' });
                  }}
                >
                  {item.message}
                </a>
              ) : item.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface FormProps extends Omit<FormHTMLAttributes<HTMLFormElement>, 'onSubmit'> {
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  /** The errors to summarise (from useFormErrors). */
  errors?: FormErrors;
  children: ReactNode;
}

/**
 * A form that summarises its errors at the top. Validation that matters is
 * the API's: the browser's own validation bubbles are turned off so that
 * every message is in the user's language.
 */
export function Form({ onSubmit, errors, children, className, ...rest }: FormProps) {
  return (
    <form
      {...rest}
      noValidate
      className={cx('thy-form', className)}
      onSubmit={(e) => { e.preventDefault(); onSubmit(e); }}
    >
      {errors && <ErrorSummary items={errors.summary} general={errors.general} />}
      {children}
    </form>
  );
}
