import type { ButtonHTMLAttributes, Ref } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { cx, VisuallyHidden } from './util.js';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'medium' | 'small';
  /** Shows a busy state; the button stays focusable but does nothing. */
  loading?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({ variant = 'secondary', size = 'medium', loading = false, type = 'button', className, children, onClick, disabled, ref, ...rest }: ButtonProps) {
  const { t } = useI18n();
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      className={cx('thy-button', `thy-button--${variant}`, size === 'small' && 'thy-button--small', loading && 'thy-button--loading', className)}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={loading ? (e) => e.preventDefault() : onClick}
    >
      {loading && <span className="thy-spinner thy-spinner--inline" aria-hidden="true" />}
      <span className="thy-button__label">{children}</span>
      {loading && <VisuallyHidden>{t('ui.common.working')}</VisuallyHidden>}
    </button>
  );
}
