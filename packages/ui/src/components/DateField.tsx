import { dateFieldOrder, normaliseDigits } from '@thyron/web-core';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { useFieldIds } from './fields.js';
import { cx, VisuallyHidden } from './util.js';

type Part = 'day' | 'month' | 'year';
type Parts = Record<Part, string>;

export interface DateFieldProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  id?: string;
  /** A calendar date `YYYY-MM-DD`, or '' when empty or incomplete. */
  value: string;
  /** Called with `YYYY-MM-DD` when the parts make a real date, else with ''. */
  onChange: (value: string) => void;
  disabled?: boolean;
}

function split(value: string): Parts {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return m ? { year: m[1]!, month: String(Number(m[2])), day: String(Number(m[3])) } : { year: '', month: '', day: '' };
}

/** `YYYY-MM-DD` when the parts are a real Gregorian date, else null. */
export function joinDate(p: Parts): string | null {
  const y = Number(p.year), m = Number(p.month), d = Number(p.day);
  if (!/^\d{4}$/.test(p.year) || !/^\d{1,2}$/.test(p.month) || !/^\d{1,2}$/.test(p.day)) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${p.year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * A calendar date as day, month and year fields in the order of the
 * session's locale (day-month-year, month-day-year or year-month-day), with
 * digits of any script accepted. Gregorian calendar; the value is ISO 8601.
 */
export function DateField({ label, hint, error, required, id, value, onChange, disabled }: DateFieldProps) {
  const { t, locale, fmt } = useI18n();
  const ids = useFieldIds(id);
  const order = useMemo(() => dateFieldOrder(locale.language), [locale.language]);
  const [parts, setParts] = useState<Parts>(() => split(value));

  useEffect(() => {
    // Follow a value set from outside, without clobbering an incomplete entry.
    if (value && value !== joinDate(parts)) setParts(split(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  function update(part: Part, raw: string) {
    const next = { ...parts, [part]: normaliseDigits(raw).replace(/\D/g, '').slice(0, part === 'year' ? 4 : 2) };
    setParts(next);
    onChange(joinDate(next) ?? '');
  }

  const example = fmt.calendarDate('2027-11-22', 'short');
  const describedBy = [ids.hint, error ? ids.error : null].filter(Boolean).join(' ');

  return (
    <fieldset className={cx('thy-field', 'thy-fieldset', 'thy-date', error ? 'thy-field--invalid' : null)} id={ids.id} aria-describedby={describedBy}>
      <legend className="thy-field__label">
        {label}
        {required && <><span className="thy-field__required" aria-hidden="true">*</span><VisuallyHidden>{t('ui.field.required')}</VisuallyHidden></>}
      </legend>
      <p id={ids.hint} className="thy-field__hint">{hint ?? t('ui.date.hint', { example })}</p>
      {error && <p id={ids.error} className="thy-field__error"><VisuallyHidden>{t('ui.field.errorPrefix')}</VisuallyHidden>{error}</p>}
      <div className="thy-date__parts">
        {order.map((part) => (
          <div key={part} className={cx('thy-date__part', `thy-date__part--${part}`)}>
            <label className="thy-field__sublabel" htmlFor={`${ids.id}-${part}`}>{t(`ui.date.${part}`)}</label>
            <input
              id={`${ids.id}-${part}`}
              className="thy-input"
              inputMode="numeric"
              autoComplete="off"
              dir="ltr"
              size={part === 'year' ? 4 : 2}
              maxLength={part === 'year' ? 4 : 2}
              value={parts[part]}
              required={required}
              disabled={disabled}
              aria-invalid={error ? true : undefined}
              onChange={(e) => update(part, e.target.value)}
            />
          </div>
        ))}
      </div>
    </fieldset>
  );
}
