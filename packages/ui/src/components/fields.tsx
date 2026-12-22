import { useId, useState, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { cx, VisuallyHidden } from './util.js';

export interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  /** The error message; marks the control invalid and is announced with it. */
  error?: ReactNode;
  required?: boolean;
  id?: string;
}

export function useFieldIds(id?: string) {
  const auto = useId();
  const base = id ?? `thy${auto.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return { id: base, hint: `${base}-hint`, error: `${base}-error` };
}

function describedBy(ids: ReturnType<typeof useFieldIds>, hint: unknown, error: unknown, extra?: string): string | undefined {
  return [hint ? ids.hint : null, error ? ids.error : null, extra].filter(Boolean).join(' ') || undefined;
}

function Required() {
  const { t } = useI18n();
  return (
    <>
      <span className="thy-field__required" aria-hidden="true">*</span>
      <VisuallyHidden>{t('ui.field.required')}</VisuallyHidden>
    </>
  );
}

function HintAndError({ ids, hint, error }: { ids: ReturnType<typeof useFieldIds>; hint?: ReactNode; error?: ReactNode }) {
  const { t } = useI18n();
  return (
    <>
      {hint && <p id={ids.hint} className="thy-field__hint">{hint}</p>}
      {error && (
        <p id={ids.error} className="thy-field__error">
          <VisuallyHidden>{t('ui.field.errorPrefix')}</VisuallyHidden>
          {error}
        </p>
      )}
    </>
  );
}

export interface TextFieldProps extends FieldProps, Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'required'> {
  ref?: Ref<HTMLInputElement>;
}

export function TextField({ label, hint, error, required, id, className, ref, ...input }: TextFieldProps) {
  const ids = useFieldIds(id);
  return (
    <div className={cx('thy-field', error ? 'thy-field--invalid' : null, className)}>
      <label className="thy-field__label" htmlFor={ids.id}>{label}{required && <Required />}</label>
      <HintAndError ids={ids} hint={hint} error={error} />
      <input
        type="text"
        {...input}
        ref={ref}
        id={ids.id}
        className="thy-input"
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(ids, hint, error, input['aria-describedby'])}
      />
    </div>
  );
}

export interface TextAreaProps extends FieldProps, Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id' | 'required'> {
  /** Shows "n of max characters" under the field when maxLength is set. */
  showCount?: boolean;
  ref?: Ref<HTMLTextAreaElement>;
}

export function TextArea({ label, hint, error, required, id, className, showCount, ref, onChange, ...area }: TextAreaProps) {
  const ids = useFieldIds(id);
  const { t, fmt } = useI18n();
  const [length, setLength] = useState(String(area.value ?? area.defaultValue ?? '').length);
  const count = showCount && area.maxLength ? `${ids.id}-count` : undefined;
  return (
    <div className={cx('thy-field', error ? 'thy-field--invalid' : null, className)}>
      <label className="thy-field__label" htmlFor={ids.id}>{label}{required && <Required />}</label>
      <HintAndError ids={ids} hint={hint} error={error} />
      <textarea
        rows={4}
        {...area}
        ref={ref}
        id={ids.id}
        className="thy-input thy-textarea"
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(ids, hint, error, count)}
        onChange={(e) => { setLength(e.target.value.length); onChange?.(e); }}
      />
      {count && (
        <p id={count} className="thy-field__hint thy-field__count">
          {t('ui.field.characterCount', { count: fmt.number(area.value !== undefined ? String(area.value).length : length), max: fmt.number(area.maxLength!) })}
        </p>
      )}
    </div>
  );
}

export interface SelectOption { value: string; label: string; disabled?: boolean }

export interface SelectProps extends FieldProps, Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id' | 'required'> {
  options: readonly SelectOption[];
  /** A first, empty choice ("Choose ..."), as a label. */
  placeholder?: string;
  ref?: Ref<HTMLSelectElement>;
}

export function Select({ label, hint, error, required, id, className, options, placeholder, ref, ...select }: SelectProps) {
  const ids = useFieldIds(id);
  return (
    <div className={cx('thy-field', error ? 'thy-field--invalid' : null, className)}>
      <label className="thy-field__label" htmlFor={ids.id}>{label}{required && <Required />}</label>
      <HintAndError ids={ids} hint={hint} error={error} />
      <select
        {...select}
        ref={ref}
        id={ids.id}
        className="thy-input thy-select"
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(ids, hint, error)}
      >
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      </select>
    </div>
  );
}

export interface CheckboxProps extends Omit<FieldProps, 'required'>, Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'type'> {
  ref?: Ref<HTMLInputElement>;
}

export function Checkbox({ label, hint, error, id, className, ref, ...input }: CheckboxProps) {
  const ids = useFieldIds(id);
  return (
    <div className={cx('thy-field', 'thy-check', error ? 'thy-field--invalid' : null, className)}>
      <div className="thy-check__row">
        <input
          {...input}
          ref={ref}
          type="checkbox"
          id={ids.id}
          className="thy-check__input"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(ids, hint, error)}
        />
        <label className="thy-check__label" htmlFor={ids.id}>{label}</label>
      </div>
      <HintAndError ids={ids} hint={hint} error={error} />
    </div>
  );
}

export interface RadioGroupProps extends FieldProps {
  name?: string;
  options: readonly SelectOption[];
  value: string | null;
  onChange: (value: string) => void;
  /** Lays the options side by side (they wrap, and follow the text direction). */
  inline?: boolean;
}

/** Radio buttons in a fieldset; arrow keys move between them (native behaviour). */
export function RadioGroup({ label, hint, error, required, id, name, options, value, onChange, inline }: RadioGroupProps) {
  const ids = useFieldIds(id);
  const groupName = name ?? ids.id;
  return (
    <fieldset
      className={cx('thy-field', 'thy-fieldset', error ? 'thy-field--invalid' : null)}
      id={ids.id}
      aria-describedby={describedBy(ids, hint, error)}
      aria-invalid={error ? true : undefined}
    >
      <legend className="thy-field__label">{label}{required && <Required />}</legend>
      <HintAndError ids={ids} hint={hint} error={error} />
      <div className={cx('thy-radio-group', inline && 'thy-radio-group--inline')}>
        {options.map((o) => {
          const optionId = `${ids.id}-${o.value.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
          return (
            <div key={o.value} className="thy-check__row">
              <input
                type="radio"
                className="thy-check__input"
                id={optionId}
                name={groupName}
                value={o.value}
                checked={value === o.value}
                disabled={o.disabled}
                required={required}
                onChange={() => onChange(o.value)}
              />
              <label className="thy-check__label" htmlFor={optionId}>{o.label}</label>
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

export interface SwitchProps {
  label: ReactNode;
  hint?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
}

/** An on/off switch (role switch); Space and Enter toggle it. */
export function Switch({ label, hint, checked, onChange, disabled, id }: SwitchProps) {
  const ids = useFieldIds(id);
  return (
    <div className="thy-field thy-switch">
      <div className="thy-check__row">
        <button
          type="button"
          role="switch"
          id={ids.id}
          className="thy-switch__control"
          aria-checked={checked}
          aria-describedby={hint ? ids.hint : undefined}
          disabled={disabled}
          onClick={() => onChange(!checked)}
        >
          <span className="thy-switch__thumb" aria-hidden="true" />
        </button>
        <label htmlFor={ids.id} className="thy-check__label">{label}</label>
      </div>
      {hint && <p id={ids.hint} className="thy-field__hint">{hint}</p>}
    </div>
  );
}
