import { useId, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { Button, type ButtonVariant } from './Button.js';
import { Dialog } from './Dialog.js';
import { TextArea } from './fields.js';
import { Form, useFormErrors } from './Form.js';

/** The contract's limits for a `reason` (CountryUpdate and the other changes that need one). */
export const REASON_MIN_LENGTH = 5;
export const REASON_MAX_LENGTH = 500;

export interface ConfirmActionProps {
  /** The label of the button that opens the confirmation. */
  triggerLabel: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: ReactNode;
  /** Danger for actions that withdraw, revoke, suspend or delete. */
  tone?: 'primary' | 'danger';
  triggerVariant?: ButtonVariant;
  reasonLabel?: ReactNode;
  reasonHint?: ReactNode;
  minLength?: number;
  maxLength?: number;
  /** Runs the change with the reason given. A rejection with an ApiError is shown in the dialog. */
  onConfirm: (reason: string) => Promise<void>;
  disabled?: boolean;
}

/**
 * A change that needs a reason, as many API changes do (at least five
 * characters, recorded with the change): a button that opens a dialog
 * asking for the reason, and runs the change only with one.
 */
export function ConfirmAction({
  triggerLabel, title, description, confirmLabel, tone = 'primary', triggerVariant, reasonLabel, reasonHint,
  minLength = REASON_MIN_LENGTH, maxLength = REASON_MAX_LENGTH, onConfirm, disabled,
}: ConfirmActionProps) {
  const { t, fmt } = useI18n();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [tooShort, setTooShort] = useState(false);
  const fieldId = `thy-reason${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const errors = useFormErrors(error, { reason: fieldId }, { reason: tooShort ? t('ui.confirm.reasonTooShort', { min: fmt.number(minLength) }) : undefined });

  function close() {
    if (busy) return;
    setOpen(false); setReason(''); setError(null); setTooShort(false);
  }

  async function submit() {
    const trimmed = reason.trim();
    if (trimmed.length < minLength) { setTooShort(true); return; }
    setTooShort(false); setError(null); setBusy(true);
    try {
      await onConfirm(trimmed);
      setBusy(false);
      setOpen(false); setReason('');
    } catch (e) {
      setBusy(false);
      setError(e);
    }
  }

  return (
    <>
      <Button variant={triggerVariant ?? (tone === 'danger' ? 'danger' : 'secondary')} onClick={() => setOpen(true)} disabled={disabled}>
        {triggerLabel}
      </Button>
      <Dialog
        open={open}
        onClose={close}
        title={title}
        description={description}
        role="alertdialog"
        initialFocus={reasonRef}
        dismissOnBackdrop={false}
        footer={
          <>
            <Button variant="secondary" onClick={close} disabled={busy}>{t('ui.common.cancel')}</Button>
            <Button variant={tone === 'danger' ? 'danger' : 'primary'} type="submit" form={`${fieldId}-form`} loading={busy}>{confirmLabel}</Button>
          </>
        }
      >
        <Form id={`${fieldId}-form`} onSubmit={() => void submit()} errors={errors}>
          <TextArea
            ref={reasonRef}
            id={fieldId}
            label={reasonLabel ?? t('ui.confirm.reasonLabel')}
            hint={reasonHint ?? t('ui.confirm.reasonHint', { min: fmt.number(minLength) })}
            error={errors.fieldError('reason')}
            required
            minLength={minLength}
            maxLength={maxLength}
            showCount
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Form>
      </Dialog>
    </>
  );
}
