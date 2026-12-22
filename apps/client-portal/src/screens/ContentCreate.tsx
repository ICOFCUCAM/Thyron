import { Button, Form, Select, TextArea, TextField, useFormErrors, useI18n, useToast } from '@thyron/ui';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { AccessNotice, Page } from '../app/components.js';
import { useSession } from '../app/session.js';
import type { ContentType } from '../lib/types.js';
import { CONTENT_TYPES } from '../lib/vocabulary.js';

/** A new draft (POST /content), owned by the workspace's organisation. It is a draft until someone asks for review. */
export function ContentCreateScreen() {
  const { t, locale } = useI18n();
  const { api, can, access, workspace } = useSession();
  const toast = useToast();
  const navigate = useNavigate();
  const [contentType, setContentType] = useState<ContentType | ''>('');
  const [language, setLanguage] = useState(locale.language);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [missingType, setMissingType] = useState(false);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { content_type: 'cp-new-type', language: 'cp-new-language', title: 'cp-new-title', body: 'cp-new-body' },
    { content_type: missingType ? t('app.content.chooseType') : undefined });

  if (!can('createContent')) return <Page title={t('app.content.newTitle')}><AccessNotice access={access('createContent')} /></Page>;

  async function submit() {
    if (!contentType) { setMissingType(true); return; }
    setMissingType(false); setError(null); setBusy(true);
    try {
      const created = await api.post('/content', { body: {
        workspace_id: workspace!.id, content_type: contentType, responsible_organisation_id: workspace!.organisation_id,
        language, ...(title.trim() ? { title: title.trim() } : {}), ...(body.trim() ? { body } : {}),
      } });
      toast.show({ message: t('app.content.createdToast'), tone: 'success' });
      navigate(`/content/${created.id}`);
    } catch (e) { setError(e); setBusy(false); }
  }

  return (
    <Page title={t('app.content.newTitle')} intro={t('app.content.newIntro')}>
      <Form onSubmit={() => void submit()} errors={errors} aria-label={t('app.content.newTitle')}>
        <Select id="cp-new-type" label={t('app.content.type')} required value={contentType} placeholder={t('app.content.chooseType')}
          error={errors.fieldError('content_type')} onChange={(e) => setContentType(e.target.value as ContentType)}
          options={CONTENT_TYPES.map((c) => ({ value: c, label: t(`app.contentType.${c}`) }))} />
        <Select id="cp-new-language" label={t('app.content.language')} required value={language} error={errors.fieldError('language')}
          hint={t('app.content.languageHint')} onChange={(e) => setLanguage(e.target.value)}
          options={locale.languages.map((l) => ({ value: l.code, label: l.name }))} />
        <TextField id="cp-new-title" label={t('app.content.title')} value={title} maxLength={500} error={errors.fieldError('title')} onChange={(e) => setTitle(e.target.value)} />
        <TextArea id="cp-new-body" label={t('app.content.body')} value={body} rows={10} error={errors.fieldError('body')} onChange={(e) => setBody(e.target.value)} />
        <div className="cp-row">
          <Button variant="primary" type="submit" loading={busy}>{t('app.content.saveDraft')}</Button>
          <Button onClick={() => navigate('/content')}>{t('app.common.cancel')}</Button>
        </div>
      </Form>
    </Page>
  );
}
