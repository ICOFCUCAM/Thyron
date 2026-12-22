import { Button, Form, Select, TextArea, TextField, useFormErrors, useI18n, useToast } from '@thyron/ui';
import { useState } from 'react';
import { useSession } from '../../app/session.js';
import type { ItemContext } from '../ContentDetail.js';
import { RequestReviewForm } from './ReviewTab.js';

/** The current version's text; editing it saves a new version (POST /content/{id}/versions): earlier versions stay. */
export function TextTab({ ctx }: { ctx: ItemContext }) {
  const { t } = useI18n();
  const { can } = useSession();
  const { item } = ctx;
  const v = item.current_version;
  const [editing, setEditing] = useState(false);
  const editable = can('createContentVersion') && item.status !== 'withdrawn' && item.status !== 'archived';

  if (editing) return <EditVersion ctx={ctx} onDone={() => setEditing(false)} />;
  return (
    <div className="cp-stack">
      {v ? (
        <article className="cp-text" lang={v.language}>
          <h2 className="cp-text__title">{v.title?.trim() || t('app.content.untitled')}</h2>
          {v.ai_generated && <p className="cp-notice">{t('app.ai.versionDisclosure', { label: v.disclosure_label ?? '' })}</p>}
          <div className="cp-text__body">{v.body?.trim() ? v.body : <span className="cp-muted">{t('app.content.noBody')}</span>}</div>
        </article>
      ) : <p className="cp-muted">{t('app.content.noVersion')}</p>}
      <div className="cp-row">
        {editable && <Button onClick={() => setEditing(true)}>{t('app.content.edit')}</Button>}
      </div>
      {item.status === 'draft' && can('requestReview') && v && <RequestReviewForm ctx={ctx} />}
    </div>
  );
}

function EditVersion({ ctx, onDone }: { ctx: ItemContext; onDone: () => void }) {
  const { t, locale } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const v = ctx.item.current_version;
  const [title, setTitle] = useState(v?.title ?? '');
  const [body, setBody] = useState(v?.body ?? '');
  const [language, setLanguage] = useState(v?.language ?? locale.language);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { title: 'cp-edit-title', body: 'cp-edit-body', language: 'cp-edit-language' });
  const languages = locale.languages.some((l) => l.code === language) ? locale.languages : [{ code: language, name: language }, ...locale.languages];

  async function save() {
    setBusy(true); setError(null);
    try {
      await api.post('/content/{contentId}/versions', { path: { contentId: ctx.item.id }, body: { title, body, language } });
      toast.show({ message: t('app.content.versionSaved'), tone: 'success' });
      ctx.refresh();
      onDone();
    } catch (e) { setError(e); setBusy(false); }
  }

  return (
    <Form onSubmit={() => void save()} errors={errors} aria-label={t('app.content.editTitle')}>
      <h2>{t('app.content.editTitle')}</h2>
      <p className="cp-muted">{t('app.content.editIntro')}</p>
      <TextField id="cp-edit-title" label={t('app.content.title')} value={title} maxLength={500} error={errors.fieldError('title')} onChange={(e) => setTitle(e.target.value)} />
      <TextArea id="cp-edit-body" label={t('app.content.body')} value={body} rows={12} error={errors.fieldError('body')} onChange={(e) => setBody(e.target.value)} />
      <Select id="cp-edit-language" label={t('app.content.language')} value={language} error={errors.fieldError('language')} onChange={(e) => setLanguage(e.target.value)}
        options={languages.map((l) => ({ value: l.code, label: l.name }))} />
      <div className="cp-row">
        <Button variant="primary" type="submit" loading={busy}>{t('app.content.saveVersion')}</Button>
        <Button onClick={onDone} disabled={busy}>{t('app.common.cancel')}</Button>
      </div>
    </Form>
  );
}
