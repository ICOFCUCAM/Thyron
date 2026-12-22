import { Button, Dialog, Form, useFormErrors, useI18n, type ButtonVariant, type FormErrors } from '@thyron/ui';
import { useId, useState, type ReactNode } from 'react';

export interface FormDialogProps {
  triggerLabel: ReactNode;
  triggerVariant?: ButtonVariant;
  title: ReactNode;
  description?: ReactNode;
  submitLabel: ReactNode;
  /** Body field → id of its control, in display order (binds the API's field errors). */
  fields: Record<string, string>;
  /** Client-side checks before sending: field → message. */
  validate?: () => Record<string, string | undefined>;
  /** Sends the change; a rejection with an ApiError is shown in the form. Resolve true to keep the dialog open. */
  onSubmit: () => Promise<void | boolean>;
  onOpen?: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: (errors: FormErrors) => ReactNode;
}

/** A button that opens a form in a dialog; the form summarises the API's field errors and its own. */
export function FormDialog({ triggerLabel, triggerVariant, title, description, submitLabel, fields, validate, onSubmit, onOpen, disabled, danger, children }: FormDialogProps) {
  const { t } = useI18n();
  const formId = `app-form${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [local, setLocal] = useState<Record<string, string | undefined>>({});
  const errors = useFormErrors(error, fields, local);

  function close() {
    if (busy) return;
    setOpen(false); setError(null); setLocal({});
  }
  async function submit() {
    const found = validate?.() ?? {};
    setLocal(found);
    if (Object.values(found).some(Boolean)) return;
    setError(null); setBusy(true);
    try {
      const keep = await onSubmit();
      setBusy(false);
      if (keep !== true) { setOpen(false); setLocal({}); }
    } catch (e) {
      setBusy(false);
      setError(e);
    }
  }
  return (
    <>
      <Button variant={triggerVariant ?? 'secondary'} disabled={disabled} onClick={() => { onOpen?.(); setOpen(true); }}>{triggerLabel}</Button>
      <Dialog
        open={open}
        onClose={close}
        title={title}
        description={description}
        dismissOnBackdrop={false}
        footer={
          <>
            <Button onClick={close} disabled={busy}>{t('ui.common.cancel')}</Button>
            <Button variant={danger ? 'danger' : 'primary'} type="submit" form={formId} loading={busy}>{submitLabel}</Button>
          </>
        }
      >
        <Form id={formId} onSubmit={() => void submit()} errors={errors}>{children(errors)}</Form>
      </Dialog>
    </>
  );
}

/** A required-field message, in the session's language. */
export function useRequired(): (value: string, label: string) => string | undefined {
  const { t } = useI18n();
  return (value, label) => (value.trim() ? undefined : t('app.form.required', { field: label }));
}
