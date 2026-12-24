import { Button, useI18n, useToast } from '@thyron/ui';
import type { Runtime } from '../../app/runtime.js';

/**
 * A secret THYRON shows once (an API key, a webhook signing secret, a SCIM
 * token, a calendar address): only its hash is kept, so it cannot be shown
 * again. Rotate to get a new one.
 */
export function ShownOnce({ label, value, onDone }: { label: string; value: string; onDone: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  return (
    <div className="cp-notice cp-shown-once" role="status">
      <p><strong>{label}</strong></p>
      <p>{t('app.integrations.shownOnce')}</p>
      <code className="cp-secret" dir="ltr" tabIndex={0}>{value}</code>
      <div className="cp-row">
        <Button variant="secondary" onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => toast.show({ message: t('app.integrations.copied'), tone: 'success' }), () => undefined);
        }}>{t('app.integrations.copy')}</Button>
        <Button variant="primary" onClick={onDone}>{t('app.integrations.savedIt')}</Button>
      </div>
    </div>
  );
}

/**
 * Downloads an export the API answers as a file (watermarked with the person
 * and the time, M21): read with the person's session, saved by the browser.
 */
export async function downloadFrom(runtime: Pick<Runtime, 'authorisedGet'>, path: string, filename: string): Promise<void> {
  const r = await runtime.authorisedGet(path);
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
  const blob = await r.blob();
  if (typeof URL.createObjectURL !== 'function') return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
