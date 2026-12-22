import { Button, Dialog, Form, REASON_MAX_LENGTH, REASON_MIN_LENGTH, TextArea, useFormErrors, useI18n, type ButtonVariant, type FormErrors } from '@thyron/ui';
import { useId, useRef, useState, type ReactNode } from 'react';
import { ProblemDetail } from './Problem.js';

export interface ActionFormProps {
  triggerLabel: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  submitLabel: ReactNode;
  tone?: 'primary' | 'danger';
  triggerVariant?: ButtonVariant;
  /** Body field name -> control id, in display order (binds the API's field errors). */
  fields?: Record<string, string>;
  /** Client-side checks before sending; field name -> message. */
  validate?: () => Record<string, string | undefined>;
  /** Whether the API requires a reason (most staff changes do: at least 5 characters, recorded with the change). */
  reason?: 'required' | 'optional' | 'none';
  reasonHint?: ReactNode;
  disabled?: boolean;
  /** Sends the change; a rejection (ApiError) is shown in the dialog with its code and request id. */
  onSubmit: (reason: string) => Promise<void>;
  /** Called after a successful change, once the dialog has closed. */
  onDone?: () => void;
  /** Resets the form's own state when the dialog opens. */
  onOpen?: () => void;
  children?: (errors: FormErrors) => ReactNode;
}

/**
 * A staff change in a dialog: the change's own fields, the reason the API
 * records with it, and the API's answer (field errors bound to their
 * controls; any other refusal with its problem code and request id).
 */
export function ActionForm({
  triggerLabel, title, description, submitLabel, tone = 'primary', triggerVariant, fields = {}, validate, reason = 'required', reasonHint,
  disabled, onSubmit, onDone, onOpen, children,
}: ActionFormProps) {
  const { t, fmt } = useI18n();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [local, setLocal] = useState<Record<string, string | undefined>>({});
  const base = `act${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const reasonId = `${base}-reason`;
  const firstRef = useRef<HTMLTextAreaElement>(null);
  const errors = useFormErrors(error, reason === 'none' ? fields : { ...fields, reason: reasonId }, local);

  function close() {
    if (busy) return;
    setOpen(false); setWhy(''); setError(null); setLocal({});
  }

  async function submit() {
    const checks: Record<string, string | undefined> = { ...(validate?.() ?? {}) };
    const trimmed = why.trim();
    if (reason === 'required' && trimmed.length < REASON_MIN_LENGTH) checks.reason = t('ui.confirm.reasonTooShort', { min: fmt.number(REASON_MIN_LENGTH) });
    if (reason === 'optional' && trimmed.length > 0 && trimmed.length < REASON_MIN_LENGTH) checks.reason = t('ui.confirm.reasonTooShort', { min: fmt.number(REASON_MIN_LENGTH) });
    const failing = Object.fromEntries(Object.entries(checks).filter(([, v]) => v));
    setLocal(failing);
    if (Object.keys(failing).length > 0) { setError(null); return; }
    setError(null); setBusy(true);
    try {
      await onSubmit(trimmed);
      setBusy(false); setOpen(false); setWhy('');
      onDone?.();
    } catch (e) {
      setBusy(false);
      setError(e);
    }
  }

  return (
    <>
      <Button variant={triggerVariant ?? (tone === 'danger' ? 'danger' : 'secondary')} disabled={disabled}
        onClick={() => { onOpen?.(); setOpen(true); }}>
        {triggerLabel}
      </Button>
      <Dialog open={open} onClose={close} title={title} description={description} dismissOnBackdrop={false}
        initialFocus={reason !== 'none' && !children ? firstRef : undefined}
        footer={
          <>
            <Button variant="secondary" onClick={close} disabled={busy}>{t('ui.common.cancel')}</Button>
            <Button variant={tone === 'danger' ? 'danger' : 'primary'} type="submit" form={`${base}-form`} loading={busy}>{submitLabel}</Button>
          </>
        }>
        <Form id={`${base}-form`} onSubmit={() => void submit()} errors={errors}>
          <ProblemDetail error={errors.general} />
          {children?.(errors)}
          {reason !== 'none' && (
            <TextArea ref={firstRef} id={reasonId} label={t('ui.confirm.reasonLabel')}
              hint={reasonHint ?? t('ui.confirm.reasonHint', { min: fmt.number(REASON_MIN_LENGTH) })}
              error={errors.fieldError('reason')} required={reason === 'required'} minLength={REASON_MIN_LENGTH} maxLength={REASON_MAX_LENGTH}
              showCount value={why} onChange={(e) => setWhy(e.target.value)} />
          )}
        </Form>
      </Dialog>
    </>
  );
}
