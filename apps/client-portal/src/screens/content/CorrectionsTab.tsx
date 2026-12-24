import { Button, ConfirmAction, Dialog, Form, StatusTag, TextArea, useFormErrors, useI18n, useToast } from '@thyron/ui';
import { isApiError } from '@thyron/web-core';
import { useState } from 'react';
import { DataCard, Facts } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import { listOf } from '../../lib/list.js';
import type { ItemContext } from '../ContentDetail.js';
import { When } from '../shared.js';
import { RepublishCorrection } from './PlatformResults.js';

const MIN = 5;

/** A change with a reason and a public notice (a correction or a withdrawal, specification 09). */
function NoticeDialog({ open, onClose, title, intro, confirmLabel, tone, onSubmit }: {
  open: boolean; onClose: () => void; title: string; intro: string; confirmLabel: string; tone: 'primary' | 'danger';
  onSubmit: (body: { reason: string; public_notice: string }) => Promise<void>;
}) {
  const { t, fmt } = useI18n();
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [local, setLocal] = useState<Record<string, string | undefined>>({});
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { reason: 'cp-notice-reason', public_notice: 'cp-notice-public' }, local);
  async function submit() {
    const p: Record<string, string | undefined> = {};
    if (reason.trim().length < MIN) p.reason = t('ui.confirm.reasonTooShort', { min: fmt.number(MIN) });
    if (notice.trim().length < MIN) p.public_notice = t('app.corrections.noticeTooShort', { min: fmt.number(MIN) });
    setLocal(p);
    if (Object.values(p).some(Boolean)) return;
    setBusy(true); setError(null);
    try { await onSubmit({ reason: reason.trim(), public_notice: notice.trim() }); setBusy(false); setReason(''); setNotice(''); onClose(); }
    catch (e) { setError(e); setBusy(false); }
  }
  return (
    <Dialog open={open} onClose={() => { if (!busy) onClose(); }} title={title} description={intro} role="alertdialog" dismissOnBackdrop={false}
      footer={<>
        <Button onClick={onClose} disabled={busy}>{t('ui.common.cancel')}</Button>
        <Button variant={tone} type="submit" form="cp-notice-form" loading={busy}>{confirmLabel}</Button>
      </>}>
      <Form id="cp-notice-form" onSubmit={() => void submit()} errors={errors}>
        <TextArea id="cp-notice-reason" label={t('ui.confirm.reasonLabel')} hint={t('app.corrections.reasonHint')} required rows={3} maxLength={500}
          value={reason} error={errors.fieldError('reason')} onChange={(e) => setReason(e.target.value)} />
        <TextArea id="cp-notice-public" label={t('app.corrections.publicNotice')} hint={t('app.corrections.publicNoticeHint')} required rows={3} maxLength={2000}
          value={notice} error={errors.fieldError('public_notice')} onChange={(e) => setNotice(e.target.value)} />
      </Form>
    </Dialog>
  );
}

/** Corrections, withdrawal and archiving of the item, each with its reason. */
export function CorrectionsTab({ ctx }: { ctx: ItemContext }) {
  const { t } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const { item } = ctx;
  const [dialog, setDialog] = useState<'correction' | 'withdrawal' | null>(null);
  const corrections = useQuery(async (signal) => listOf(await api.get('/content/{contentId}/corrections', { path: { contentId: item.id }, signal })), [item.id, ctx.revision]);
  const withdrawal = useQuery(async (signal) => {
    try { return await api.get('/content/{contentId}/withdrawal', { path: { contentId: item.id }, signal }); }
    catch (e) { if (isApiError(e) && e.status === 404) return null; throw e; }
  }, [item.id, ctx.revision]);

  const correctable = item.status === 'approved' || item.status === 'published';
  const withdrawable = item.status !== 'withdrawn' && item.status !== 'archived';
  return (
    <div className="cp-stack">
      <div className="cp-row">
        {correctable && can('openCorrection') && <Button onClick={() => setDialog('correction')}>{t('app.corrections.open')}</Button>}
        {withdrawable && can('withdrawContent') && <Button variant="danger" onClick={() => setDialog('withdrawal')}>{t('app.corrections.withdraw')}</Button>}
        {item.status !== 'archived' && can('archiveContent') && (
          <ConfirmAction triggerLabel={t('app.corrections.archive')} title={t('app.corrections.archiveTitle')} description={t('app.corrections.archiveIntro')}
            confirmLabel={t('app.corrections.archive')} tone="danger"
            onConfirm={async (reason) => {
              await api.post('/content/{contentId}/archive', { path: { contentId: item.id }, body: { reason } });
              toast.show({ message: t('app.corrections.archived'), tone: 'info' });
              ctx.refresh();
            }} />
        )}
      </div>
      <NoticeDialog open={dialog === 'correction'} onClose={() => setDialog(null)} title={t('app.corrections.openTitle')} intro={t('app.corrections.openIntro')}
        confirmLabel={t('app.corrections.open')} tone="primary"
        onSubmit={async (body) => {
          await api.post('/content/{contentId}/corrections', { path: { contentId: item.id }, body });
          toast.show({ message: t('app.corrections.opened'), tone: 'info' });
          ctx.refresh();
        }} />
      <NoticeDialog open={dialog === 'withdrawal'} onClose={() => setDialog(null)} title={t('app.corrections.withdrawTitle')} intro={t('app.corrections.withdrawIntro')}
        confirmLabel={t('app.corrections.withdraw')} tone="danger"
        onSubmit={async (body) => {
          const w = await api.post('/content/{contentId}/withdrawal', { path: { contentId: item.id }, body });
          toast.show({ message: t('app.corrections.withdrawn', { jobs: w.jobs_cancelled }), tone: 'info' });
          ctx.refresh();
        }} />
      <DataCard title={t('app.corrections.withdrawalTitle')} query={withdrawal}>
        {(w) => (w ? (
          <Facts items={[
            [t('ui.confirm.reasonLabel'), w.reason], [t('app.corrections.publicNotice'), w.public_notice],
            [t('app.corrections.fromStatus'), <StatusTag status={w.from_status} />], [t('app.corrections.jobsCancelled'), String(w.jobs_cancelled)],
            [t('app.corrections.when'), <When value={w.created_at} />],
          ]} />
        ) : <p className="cp-muted">{t('app.corrections.notWithdrawn')}</p>)}
      </DataCard>
      <DataCard title={t('app.corrections.title')} query={corrections} empty={(d) => d.length === 0}>
        {(d) => (
          <ul className="cp-list">
            {d.map((c) => (
              <li key={c.id}>
                <StatusTag status={c.status} /> <When value={c.created_at} />
                <Facts items={[[t('ui.confirm.reasonLabel'), c.reason], [t('app.corrections.publicNotice'), c.public_notice]]} />
                {c.status === 'closed' && can('republishCorrection') && <RepublishCorrection ctx={ctx} correctionId={c.id} />}
              </li>
            ))}
          </ul>
        )}
      </DataCard>
    </div>
  );
}
