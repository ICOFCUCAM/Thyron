import { Badge, Button, Form, Select, StatusTag, TextField, useFormErrors, useI18n, useToast } from '@thyron/ui';
import { useState } from 'react';
import { AppLink, DataCard, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { collect, useQuery } from '../../lib/async.js';
import type { ItemContext } from '../ContentDetail.js';

interface Variant { asset_id: string; language: string; status?: string; latest_version?: { title?: string | null } | null }

/**
 * Language variants (review item 159): items in the tenant's configured
 * languages linked as one group and sent for review together, so no language
 * is approved without the others. Nothing is translated automatically: each
 * variant is written (or checked) by a person; a translation provider is an
 * open decision of the owner.
 */
export function LanguagesTab({ ctx }: { ctx: ItemContext }) {
  const { t, fmt } = useI18n();
  const { api, can, workspaceId } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const languages = useQuery((signal) => api.get('/content-variants/languages', { signal }), []);
  const group = useQuery(async (signal) => {
    for (const g of await collect(api.paginate('/content-variants', { signal }), 200)) {
      const full = await api.get('/content-variants/{groupId}', { path: { groupId: g.id }, signal });
      if ((full.variants as unknown as Variant[]).some((v) => v.asset_id === ctx.item.id)) return full;
    }
    return null;
  }, [ctx.item.id, ctx.revision, nonce]);
  const items = useQuery(async (signal) => collect(api.paginate('/content', { query: { status: 'draft' }, signal }), 200), [nonce], can('addVariant'));

  async function create(name: string) {
    setError(null);
    try {
      const g = await api.post('/content-variants', { body: { workspace_id: workspaceId!, name } });
      await api.post('/content-variants/{groupId}/variants', { path: { groupId: g.id }, body: { asset_id: ctx.item.id, language: ctx.item.current_version?.language ?? '' } });
      setNonce((n) => n + 1);
    } catch (e) { setError(e); }
  }
  async function add(groupId: string, assetId: string, language: string) {
    setError(null);
    try { await api.post('/content-variants/{groupId}/variants', { path: { groupId }, body: { asset_id: assetId, language } }); setNonce((n) => n + 1); }
    catch (e) { setError(e); }
  }
  async function review(groupId: string) {
    setError(null);
    try {
      const r = await api.post('/content-variants/{groupId}/review-requests', { path: { groupId } });
      toast.show({ message: t('app.variants.reviewAsked', { count: r.review_requests.length }), tone: 'success' });
      ctx.refresh();
    } catch (e) { setError(e); }
  }

  return (
    <div className="cp-stack">
      <p className="cp-muted">{t('app.variants.intro')}</p>
      {error !== null && <ProblemNotice error={error} />}
      <DataCard title={t('app.variants.title')} query={group}>
        {(g) => g ? (
          <>
            <ul className="cp-list">
              {(g.variants as unknown as Variant[]).map((v) => (
                <li key={v.asset_id}>
                  <Badge tone="info">{fmt.displayName(v.language, 'language')}</Badge>{' '}
                  {v.asset_id === ctx.item.id ? <strong>{t('app.variants.thisItem')}</strong> : <AppLink to={`/content/${v.asset_id}`}>{v.latest_version?.title ?? t('app.content.untitled')}</AppLink>}
                  {v.status && <> <StatusTag status={v.status} /></>}
                </li>
              ))}
            </ul>
            {(g.missing_languages ?? []).length > 0
              ? <p role="status">{t('app.variants.missing', { languages: fmt.list((g.missing_languages ?? []).map((l) => fmt.displayName(l, 'language'))) })}</p>
              : <p role="status">{t('app.variants.complete')}</p>}
            {can('addVariant') && (g.missing_languages ?? []).length > 0 && items.data && (
              <AddVariant languages={(g.missing_languages ?? [])} items={items.data.filter((i) => !(g.variants as unknown as Variant[]).some((v) => v.asset_id === i.id))}
                onAdd={(a, l) => void add(g.id, a, l)} />
            )}
            {can('requestVariantsReview') && ctx.item.status === 'draft' && <Button variant="primary" onClick={() => void review(g.id)}>{t('app.variants.reviewTogether')}</Button>}
          </>
        ) : (
          <>
            <p className="cp-muted">{t('app.variants.none', { languages: fmt.list((languages.data?.languages ?? []).map((l) => fmt.displayName(l, 'language'))) })}</p>
            {can('createVariantGroup') && ctx.item.status === 'draft' && <CreateGroup onCreate={(n) => void create(n)} />}
          </>
        )}
      </DataCard>
    </div>
  );
}

function CreateGroup({ onCreate }: { onCreate: (name: string) => void }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const errors = useFormErrors(null, {});
  return (
    <Form onSubmit={() => { if (name.trim()) onCreate(name.trim()); }} errors={errors} aria-label={t('app.variants.create')}>
      <TextField label={t('app.variants.groupName')} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
      <Button type="submit" disabled={!name.trim()}>{t('app.variants.create')}</Button>
    </Form>
  );
}

function AddVariant({ languages, items, onAdd }: { languages: string[]; items: { id: string; current_version?: { title?: string | null; language: string } | null }[]; onAdd: (assetId: string, language: string) => void }) {
  const { t, fmt } = useI18n();
  const [language, setLanguage] = useState(languages[0] ?? '');
  const candidates = items.filter((i) => i.current_version?.language === language);
  const [asset, setAsset] = useState('');
  return (
    <div className="cp-row">
      <Select label={t('app.variants.language')} value={language} onChange={(e) => { setLanguage(e.target.value); setAsset(''); }}
        options={languages.map((l) => ({ value: l, label: fmt.displayName(l, 'language') }))} />
      <Select label={t('app.variants.item')} value={asset} onChange={(e) => setAsset(e.target.value)}
        options={[{ value: '', label: candidates.length ? t('app.variants.chooseItem') : t('app.variants.noItem') }, ...candidates.map((i) => ({ value: i.id, label: i.current_version?.title ?? i.id }))]} />
      <Button size="small" disabled={!asset} onClick={() => onAdd(asset, language)}>{t('app.variants.add')}</Button>
    </div>
  );
}
