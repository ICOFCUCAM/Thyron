import { Button, ConfirmAction, Form, StatusTag, Table, TextField, useFormErrors, useI18n, useToast, VisuallyHidden, type Column } from '@thyron/ui';
import { useState } from 'react';
import { DataCard, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import { listOf } from '../../lib/list.js';
import type { ContentSource } from '../../lib/types.js';
import type { ItemContext } from '../ContentDetail.js';
import { When } from '../shared.js';

type Decision = 'verified' | 'disputed' | 'rejected';

/**
 * A person's decision on one source (PATCH /content/{id}/sources/{sourceId}):
 * verify it, or dispute or reject it with a reason. An approval needs every
 * source of the version verified (ADR-0030), so this is how an item with
 * sources can be approved. AI never verifies a source.
 */
function SourceDecision({ contentId, source, onDone }: { contentId: string; source: ContentSource; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function decide(verification_status: Decision, note?: string) {
    await api.patch('/content/{contentId}/sources/{sourceId}', { path: { contentId, sourceId: source.id }, body: { verification_status, ...(note ? { note } : {}) } });
    toast.show({ message: t(`app.sources.decided.${verification_status}`), tone: 'success' });
    onDone();
  }
  async function verify() {
    setBusy(true); setError(null);
    try { await decide('verified'); } catch (e) { setError(e); } finally { setBusy(false); }
  }
  const label = source.source_title ?? source.source_url ?? '';
  return (
    <div className="cp-row">
      {source.verification_status !== 'verified' && (
        <Button size="small" loading={busy} onClick={() => void verify()}>{t('app.sources.verify')}<VisuallyHidden> {label}</VisuallyHidden></Button>
      )}
      {source.verification_status !== 'disputed' && (
        <ConfirmAction triggerLabel={<>{t('app.sources.dispute')}<VisuallyHidden> {label}</VisuallyHidden></>} triggerVariant="secondary" title={t('app.sources.disputeTitle', { source: label })}
          description={t('app.sources.disputeHelp')} confirmLabel={t('app.sources.dispute')} reasonLabel={t('app.sources.note')}
          onConfirm={(note) => decide('disputed', note)} />
      )}
      {source.verification_status !== 'rejected' && (
        <ConfirmAction triggerLabel={<>{t('app.sources.reject')}<VisuallyHidden> {label}</VisuallyHidden></>} triggerVariant="secondary" tone="danger" title={t('app.sources.rejectTitle', { source: label })}
          description={t('app.sources.rejectHelp')} confirmLabel={t('app.sources.reject')} reasonLabel={t('app.sources.note')}
          onConfirm={(note) => decide('rejected', note)} />
      )}
      {error !== null && <ProblemNotice error={error} />}
    </div>
  );
}

/** The public sources cited by the item's versions, and their verification by a person. */
export function SourcesTab({ ctx }: { ctx: ItemContext }) {
  const { t, fmt } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const id = ctx.item.id;
  const sources = useQuery(async (signal) => listOf(await api.get('/content/{contentId}/sources', { path: { contentId: id }, signal })), [id, ctx.revision]);
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [publisher, setPublisher] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { source_url: 'cp-source-url', source_title: 'cp-source-title', publisher: 'cp-source-publisher' });
  const versionNo = (vid: string) => ctx.versions.find((v) => v.id === vid)?.version_number;

  async function add() {
    setBusy(true); setError(null);
    try {
      await api.post('/content/{contentId}/sources', { path: { contentId: id }, body: {
        version_id: ctx.item.current_version!.id, ...(url.trim() ? { source_url: url.trim() } : {}),
        ...(title.trim() ? { source_title: title.trim() } : {}), ...(publisher.trim() ? { publisher: publisher.trim() } : {}),
      } });
      toast.show({ message: t('app.sources.added'), tone: 'success' });
      setUrl(''); setTitle(''); setPublisher(''); setBusy(false);
      ctx.refresh();
    } catch (e) { setError(e); setBusy(false); }
  }

  const columns: Column<ContentSource>[] = [
    { key: 'title', header: t('app.sources.sourceTitle'), rowHeader: true, cell: (s) => (s.source_url
      ? <a className="thy-link" href={s.source_url} target="_blank" rel="noopener noreferrer">{s.source_title ?? s.source_url}</a> : s.source_title ?? '') },
    { key: 'publisher', header: t('app.sources.publisher'), cell: (s) => s.publisher ?? '' },
    { key: 'version', header: t('app.content.version'), cell: (s) => fmt.number(versionNo(s.version_id) ?? 0) },
    { key: 'status', header: t('app.sources.verification'), cell: (s) => <StatusTag status={s.verification_status} /> },
    { key: 'from', header: t('app.sources.origin'), cell: (s) => t(s.ai_task_id ? 'app.sources.fromAi' : 'app.sources.fromPerson') },
    { key: 'when', header: t('app.content.created'), cell: (s) => <When value={s.created_at} /> },
    { key: 'note', header: t('app.sources.note'), cell: (s) => s.verification_note ?? '' },
    ...(can('decideContentSource') ? [{ key: 'decide', header: t('app.sources.decision'), cell: (s: ContentSource) => (
      <SourceDecision contentId={id} source={s} onDone={() => ctx.refresh()} />) }] : []),
  ];

  return (
    <div className="cp-stack">
      <DataCard title={t('app.sources.title')} query={sources} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.sources.title')} columns={columns} rows={d} rowKey={(s) => s.id} />}
      </DataCard>
      {can('addContentSource') && ctx.item.current_version && (
        <Form onSubmit={() => void add()} errors={errors} aria-labelledby="cp-source-add" className="cp-panel">
          <h2 id="cp-source-add">{t('app.sources.add')}</h2>
          <TextField id="cp-source-url" label={t('app.sources.url')} type="url" dir="ltr" value={url} error={errors.fieldError('source_url')} onChange={(e) => setUrl(e.target.value)} />
          <TextField id="cp-source-title" label={t('app.sources.sourceTitle')} value={title} error={errors.fieldError('source_title')} onChange={(e) => setTitle(e.target.value)} />
          <TextField id="cp-source-publisher" label={t('app.sources.publisher')} value={publisher} error={errors.fieldError('publisher')} onChange={(e) => setPublisher(e.target.value)} />
          <Button type="submit" loading={busy}>{t('app.sources.addButton')}</Button>
        </Form>
      )}
    </div>
  );
}
