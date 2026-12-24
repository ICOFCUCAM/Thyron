import { Badge, Button, Checkbox, ConfirmAction, Form, Select, StatusTag, Table, TextField, useCursorPagination, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useRef, useState } from 'react';
import { AccessNotice, Page, ProblemNotice } from '../app/components.js';
import { useSession } from '../app/session.js';
import { useMediaUrls } from '../lib/media.js';
import type { MediaAsset } from '../lib/types.js';
import { When } from './shared.js';

const MEDIA_TYPES = ['image', 'video', 'document'] as const;

/**
 * The media library (review items 153–156): pictures, videos and documents
 * with their tags, rights holder, licence and rights expiry; alternative
 * text required for pictures and videos; captions for videos. The server
 * reads each file's type from its bytes, refuses active content and makes
 * the renditions for each platform; files stay in the customer's own store.
 */
export function MediaLibraryScreen() {
  const { t } = useI18n();
  const { api, can, access } = useSession();
  const [tag, setTag] = useState('');
  const [type, setType] = useState<string>('');
  const [q, setQ] = useState('');
  const media = useCursorPagination((cursor) => api.page('/media', { query: { limit: 24, ...(cursor ? { cursor } : {}), ...(tag ? { tag } : {}), ...(type ? { media_type: type as 'image' } : {}), ...(q ? { q } : {}) } }), [tag, type, q]);
  const thumbs = useMediaUrls(api, media.items.filter((m) => m.media_type === 'image' && m.status === 'ready').map((m) => m.id));
  if (!can('listMedia')) return <Page title={t('app.media.title')}><AccessNotice access={access('listMedia')} /></Page>;
  const columns: Column<MediaAsset>[] = [
    { key: 'preview', header: t('app.media.preview'), cell: (m) => (thumbs.get(m.id) ? <img className="cp-thumb" src={thumbs.get(m.id)} alt={m.alt_text ?? ''} /> : <Badge tone="neutral">{t(`app.media.type.${m.media_type}`)}</Badge>) },
    { key: 'title', header: t('app.media.titleField'), rowHeader: true, cell: (m) => m.title },
    { key: 'alt', header: t('app.media.altText'), cell: (m) => m.alt_text ?? '' },
    { key: 'tags', header: t('app.media.tags'), cell: (m) => (m.tags ?? []).join(', ') },
    { key: 'rights', header: t('app.media.rights'), cell: (m) => <>{m.rights_holder} · {m.licence}{m.rights_expired ? <> <Badge tone="danger">{t('app.media.rightsExpired')}</Badge></> : m.rights_expires_at ? <> · <When value={m.rights_expires_at} /></> : null}</> },
    { key: 'status', header: t('app.common.status'), cell: (m) => <><StatusTag status={m.status} />{m.rejection_reason ? <span className="cp-muted"> {m.rejection_reason}</span> : null}</> },
    { key: 'renditions', header: t('app.media.renditions'), cell: (m) => String(m.renditions?.length ?? 0) },
    ...(can('retireMedia') ? [{ key: 'actions', header: t('app.common.actions'), cell: (m: MediaAsset) => m.status !== 'retired' ? <RetireMedia media={m} onDone={media.reload} /> : null }] : []),
  ];
  const p = media.pagination;
  return (
    <Page title={t('app.media.title')} intro={t('app.media.intro')} actions={<Button size="small" onClick={media.reload}>{t('app.common.refresh')}</Button>}>
      {can('uploadMedia') && <UploadMedia onUploaded={media.reload} />}
      <div className="cp-filters">
        <TextField label={t('app.media.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <TextField label={t('app.media.tag')} value={tag} onChange={(e) => setTag(e.target.value.trim().toLowerCase())} />
        <Select label={t('app.media.kind')} value={type} onChange={(e) => setType(e.target.value)}
          options={[{ value: '', label: t('app.common.all') }, ...MEDIA_TYPES.map((x) => ({ value: x, label: t(`app.media.type.${x}`) }))]} />
      </div>
      {media.error ? <ProblemNotice error={media.error} /> : (
        <div aria-busy={media.loading || undefined}>
          <Table caption={t('app.media.tableCaption')} columns={columns} rows={media.items} rowKey={(m) => m.id} empty={t('app.media.empty')} />
          {(p.hasNext || p.hasPrevious) && (
            <nav className="thy-pagination" aria-label={t('ui.pagination.label')}>
              <Button size="small" onClick={p.onPrevious} disabled={!p.hasPrevious}>{t('ui.pagination.previous')}</Button>
              <Button size="small" onClick={p.onNext} disabled={!p.hasNext}>{t('ui.pagination.next')}</Button>
            </nav>
          )}
        </div>
      )}
    </Page>
  );
}

function UploadMedia({ onUploaded }: { onUploaded: () => void }) {
  const { t } = useI18n();
  const { api, workspaceId } = useSession();
  const toast = useToast();
  const file = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [alt, setAlt] = useState('');
  const [holder, setHolder] = useState('');
  const [licence, setLicence] = useState('');
  const [expires, setExpires] = useState('');
  const [tags, setTags] = useState('');
  const [personal, setPersonal] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [local, setLocal] = useState<Record<string, string | undefined>>({});
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { file: 'cp-media-file', title: 'cp-media-title', alt_text: 'cp-media-alt', rights_holder: 'cp-media-holder', licence: 'cp-media-licence' }, local);

  async function submit() {
    const f = file.current?.files?.[0];
    const p: Record<string, string | undefined> = {};
    if (!f) p.file = t('app.media.fileRequired');
    if (!title.trim()) p.title = t('app.media.titleRequired');
    if (f && !f.type.startsWith('application/') && !alt.trim()) p.alt_text = t('app.media.altRequired');
    if (!holder.trim()) p.rights_holder = t('app.media.holderRequired');
    if (!licence.trim()) p.licence = t('app.media.licenceRequired');
    setLocal(p);
    if (Object.values(p).some(Boolean)) return;
    setBusy(true); setError(null);
    try {
      // The file's bytes (the server reads the type from them, never from the name or the browser's guess).
      await api.post('/media', { query: { workspace_id: workspaceId!, title: title.trim(), rights_holder: holder.trim(), licence: licence.trim(),
        ...(alt.trim() ? { alt_text: alt.trim() } : {}), ...(tags.trim() ? { tags } : {}), ...(expires ? { rights_expires_at: new Date(expires).toISOString() } : {}),
        contains_personal_data: personal ? 'true' : 'false' }, body: new Uint8Array(await f!.arrayBuffer()) });
      toast.show({ message: t('app.media.uploaded'), tone: 'success' });
      setTitle(''); setAlt(''); setTags(''); setExpires(''); if (file.current) file.current.value = '';
      onUploaded();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-upload-title" className="cp-panel">
      <h2 id="cp-upload-title">{t('app.media.upload')}</h2>
      <p className="cp-muted">{t('app.media.uploadIntro')}</p>
      <div className="thy-field">
        <label htmlFor="cp-media-file" className="thy-field__label">{t('app.media.file')}</label>
        <input id="cp-media-file" ref={file} type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,application/pdf"
          aria-invalid={errors.fieldError('file') ? true : undefined} aria-describedby={errors.fieldError('file') ? 'cp-media-file-error' : undefined} />
        {errors.fieldError('file') && <p id="cp-media-file-error" className="thy-field__error">{errors.fieldError('file')}</p>}
      </div>
      <TextField id="cp-media-title" label={t('app.media.titleField')} required value={title} maxLength={300} error={errors.fieldError('title')} onChange={(e) => setTitle(e.target.value)} />
      <TextField id="cp-media-alt" label={t('app.media.altText')} hint={t('app.media.altHint')} value={alt} maxLength={1000} error={errors.fieldError('alt_text')} onChange={(e) => setAlt(e.target.value)} />
      <TextField id="cp-media-holder" label={t('app.media.rightsHolder')} required value={holder} maxLength={300} error={errors.fieldError('rights_holder')} onChange={(e) => setHolder(e.target.value)} />
      <TextField id="cp-media-licence" label={t('app.media.licence')} required value={licence} maxLength={300} error={errors.fieldError('licence')} onChange={(e) => setLicence(e.target.value)} />
      <TextField id="cp-media-expires" label={t('app.media.rightsExpire')} hint={t('app.media.rightsExpireHint')} type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
      <TextField id="cp-media-tags" label={t('app.media.tags')} hint={t('app.media.tagsHint')} value={tags} maxLength={1000} onChange={(e) => setTags(e.target.value)} />
      <Checkbox label={t('app.media.personalData')} hint={t('app.media.personalDataHint')} checked={personal} onChange={(e) => setPersonal(e.target.checked)} />
      <Button variant="primary" type="submit" loading={busy}>{t('app.media.uploadButton')}</Button>
    </Form>
  );
}

function RetireMedia({ media, onDone }: { media: MediaAsset; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  return (
    <ConfirmAction triggerLabel={t('app.media.retire')} title={t('app.media.retireNamed', { title: media.title })} description={t('app.media.retireIntro')}
      confirmLabel={t('app.media.retire')} tone="danger"
      onConfirm={async (reason) => { await api.post('/media/{mediaId}/retire', { path: { mediaId: media.id }, body: { reason } }); onDone(); }} />
  );
}
