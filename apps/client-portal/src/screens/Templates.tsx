import { Badge, Button, ConfirmAction, Form, Select, StatusTag, TextArea, TextField, useCursorPagination, useFormErrors, useI18n, useToast } from '@thyron/ui';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { AccessNotice, Page, ProblemNotice } from '../app/components.js';
import { useSession } from '../app/session.js';
import { asDocument, toContract, type ContentDocument } from '../lib/document.js';
import type { ContentTemplate } from '../lib/types.js';
import { CONTENT_TYPES } from '../lib/vocabulary.js';
import { DocumentView } from './content/DocumentView.js';

const KINDS = ['template', 'message_block', 'holding_statement'] as const;
type Kind = (typeof KINDS)[number];

/** Plain paragraphs as a document (the text of a template is written as paragraphs; formatting is added in the editor). */
const paragraphs = (text: string): ContentDocument => ({ type: 'doc', schema: 1, blocks: text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
  .map((p, i) => ({ id: `p${i + 1}`, type: 'paragraph' as const, text: [{ type: 'text' as const, text: p }] })) });

/**
 * Templates, approved message blocks and the crisis-communications kit
 * (review item 158): holding statements written and approved ahead of a
 * scenario. Content made from any of them is a new draft that still goes
 * through review and approval.
 */
export function TemplatesScreen() {
  const { t } = useI18n();
  const { api, can, access } = useSession();
  const [kind, setKind] = useState<Kind | ''>('');
  const [scenario, setScenario] = useState('');
  const list = useCursorPagination((cursor) => api.page('/content-templates', { query: { limit: 20, ...(cursor ? { cursor } : {}), ...(kind ? { kind } : {}), ...(scenario ? { scenario } : {}) } }), [kind, scenario]);
  if (!can('listContentTemplates')) return <Page title={t('app.templates.title')}><AccessNotice access={access('listContentTemplates')} /></Page>;
  const p = list.pagination;
  return (
    <Page title={t('app.templates.title')} intro={t('app.templates.intro')}>
      <div className="cp-filters">
        <Select label={t('app.templates.kind')} value={kind} onChange={(e) => setKind(e.target.value as Kind | '')}
          options={[{ value: '', label: t('app.common.all') }, ...KINDS.map((k) => ({ value: k, label: t(`app.templates.kind.${k}`) }))]} />
        <TextField label={t('app.templates.scenarioSearch')} value={scenario} onChange={(e) => setScenario(e.target.value)} />
      </div>
      {list.error ? <ProblemNotice error={list.error} /> : (
        <ul className="cp-cards" aria-busy={list.loading || undefined}>
          {list.items.map((x) => <TemplateCard key={x.id} template={x} onChanged={list.reload} />)}
          {!list.loading && list.items.length === 0 && <li className="cp-muted">{t('app.templates.empty')}</li>}
        </ul>
      )}
      {(p.hasNext || p.hasPrevious) && (
        <nav className="thy-pagination" aria-label={t('ui.pagination.label')}>
          <Button size="small" onClick={p.onPrevious} disabled={!p.hasPrevious}>{t('ui.pagination.previous')}</Button>
          <Button size="small" onClick={p.onNext} disabled={!p.hasNext}>{t('ui.pagination.next')}</Button>
        </nav>
      )}
      {can('createContentTemplate') && <NewTemplate onCreated={list.reload} />}
    </Page>
  );
}

function TemplateCard({ template: x, onChanged }: { template: ContentTemplate; onChanged: () => void }) {
  const { t, fmt } = useI18n();
  const { api, can, me, workspaceId, workspace } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const [error, setError] = useState<unknown>(null);
  const doc = asDocument(x.document);
  async function use() {
    setError(null);
    try {
      const c = await api.post('/content', { body: { workspace_id: workspaceId!, content_type: (x.content_type ?? 'public_statement') as 'public_statement',
        responsible_organisation_id: workspace?.organisation_id ?? '', language: x.language, ...(x.title ? { title: x.title } : {}), ...(doc ? { document: toContract(doc) } : {}), template_id: x.id } });
      toast.show({ message: t('app.templates.used'), tone: 'success' });
      void navigate(`/content/${c.id}`);
    } catch (e) { setError(e); }
  }
  return (
    <li className="cp-card">
      <article aria-labelledby={`cp-tpl-${x.id}`}>
        <h2 id={`cp-tpl-${x.id}`}>{x.name}</h2>
        <p><Badge tone={x.kind === 'holding_statement' ? 'warning' : 'info'}>{t(`app.templates.kind.${x.kind}`)}</Badge> <StatusTag status={x.status} /> <span className="cp-muted">{fmt.displayName(x.language, 'language')}</span></p>
        {x.scenario && <p className="cp-muted">{t('app.templates.scenario', { scenario: x.scenario })}</p>}
        {doc && <DocumentView doc={doc} />}
        <div className="cp-row">
          {x.status === 'approved' && can('createContent') && <Button size="small" variant="primary" onClick={() => void use()}>{t('app.templates.use')}</Button>}
          {x.status === 'draft' && can('approveContentTemplate') && x.created_by !== me.user.id && (
            <Button size="small" onClick={async () => { try { await api.post('/content-templates/{templateId}/approve', { path: { templateId: x.id } }); onChanged(); } catch (e) { setError(e); } }}>{t('app.templates.approve')}</Button>
          )}
          {x.status !== 'retired' && can('retireContentTemplate') && (
            <ConfirmAction triggerLabel={t('app.templates.retire')} title={t('app.templates.retireTitle', { name: x.name })} description={t('app.templates.retireIntro')}
              confirmLabel={t('app.templates.retire')} tone="danger"
              onConfirm={async (reason) => { await api.post('/content-templates/{templateId}/retire', { path: { templateId: x.id }, body: { reason } }); onChanged(); }} />
          )}
        </div>
        {x.status === 'approved' && <p className="cp-muted">{t('app.templates.stillReviewed')}</p>}
        {error !== null && <ProblemNotice error={error} />}
      </article>
    </li>
  );
}

function NewTemplate({ onCreated }: { onCreated: () => void }) {
  const { t, locale } = useI18n();
  const { api, workspaceId } = useSession();
  const toast = useToast();
  const [kind, setKind] = useState<Kind>('holding_statement');
  const [name, setName] = useState('');
  const [scenario, setScenario] = useState('');
  const [language, setLanguage] = useState(locale.language);
  const [contentType, setContentType] = useState('public_statement');
  const [text, setText] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { name: 'cp-tpl-name', scenario: 'cp-tpl-scenario', document: 'cp-tpl-text' });
  async function submit() {
    setBusy(true); setError(null);
    try {
      await api.post('/content-templates', { body: { workspace_id: workspaceId!, kind, name: name.trim(), language, content_type: contentType as 'public_statement',
        ...(kind === 'holding_statement' ? { scenario: scenario.trim() } : {}), document: toContract(paragraphs(text)) } });
      toast.show({ message: t('app.templates.created'), tone: 'success' });
      setName(''); setScenario(''); setText('');
      onCreated();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-tpl-new" className="cp-panel">
      <h2 id="cp-tpl-new">{t('app.templates.new')}</h2>
      <Select label={t('app.templates.kind')} value={kind} onChange={(e) => setKind(e.target.value as Kind)} options={KINDS.map((k) => ({ value: k, label: t(`app.templates.kind.${k}`) }))} />
      <TextField id="cp-tpl-name" label={t('app.templates.name')} required value={name} maxLength={200} error={errors.fieldError('name')} onChange={(e) => setName(e.target.value)} />
      {kind === 'holding_statement' && <TextField id="cp-tpl-scenario" label={t('app.templates.scenarioField')} hint={t('app.templates.scenarioHint')} required value={scenario}
        error={errors.fieldError('scenario')} onChange={(e) => setScenario(e.target.value)} />}
      <Select label={t('app.content.type')} value={contentType} onChange={(e) => setContentType(e.target.value)} options={CONTENT_TYPES.map((c) => ({ value: c, label: t(`app.contentType.${c}`) }))} />
      <Select label={t('app.content.language')} value={language} onChange={(e) => setLanguage(e.target.value)} options={locale.languages.map((l) => ({ value: l.code, label: l.name }))} />
      <TextArea id="cp-tpl-text" label={t('app.templates.text')} hint={t('app.templates.textHint')} rows={6} required value={text} error={errors.fieldError('document')} onChange={(e) => setText(e.target.value)} />
      <Button variant="primary" type="submit" loading={busy} disabled={!name.trim() || !text.trim()}>{t('app.templates.save')}</Button>
    </Form>
  );
}
