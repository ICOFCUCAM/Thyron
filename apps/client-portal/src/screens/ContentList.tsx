import { Button, Select, StatusTag, Table, useCursorPagination, useI18n, type Column } from '@thyron/ui';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { AccessNotice, Page, ProblemNotice } from '../app/components.js';
import { useSession } from '../app/session.js';
import { withCurrentVersions } from '../lib/content.js';
import { filterFrom } from '../lib/list.js';
import type { ContentAsset, ContentStatus, ContentType } from '../lib/types.js';
import { CONTENT_STATUSES, CONTENT_TYPES } from '../lib/vocabulary.js';
import { ContentTitle, ContentTypeLabel, When } from './shared.js';

/** Editorial Studio: the workspace's content items, filtered by status and type (GET /content). */
export function ContentListScreen() {
  const { t, fmt } = useI18n();
  const { api, can, access } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [status, setStatus] = useState<ContentStatus | ''>(() => filterFrom(params, 'status', CONTENT_STATUSES, ''));
  const [type, setType] = useState<ContentType | ''>('');
  const list = useCursorPagination(
    async (cursor) => withCurrentVersions(api, await api.page('/content', { query: { limit: 20, ...(cursor ? { cursor } : {}), ...(status ? { status } : {}), ...(type ? { content_type: type } : {}) } })),
    [status, type],
  );

  const columns: Column<ContentAsset>[] = [
    { key: 'title', header: t('app.content.title'), rowHeader: true, cell: (c) => <ContentTitle item={c} /> },
    { key: 'type', header: t('app.content.type'), cell: (c) => <ContentTypeLabel type={c.content_type} /> },
    { key: 'status', header: t('app.common.status'), cell: (c) => <StatusTag status={c.status} /> },
    { key: 'version', header: t('app.content.version'), align: 'end', cell: (c) => (c.current_version ? fmt.number(c.current_version.version_number) : '') },
    { key: 'language', header: t('app.content.language'), cell: (c) => (c.current_version ? fmt.displayName(c.current_version.language, 'language') : '') },
    { key: 'changed', header: t('app.content.changed'), cell: (c) => <When value={c.status_changed_at ?? c.created_at} /> },
  ];

  if (!can('listContent')) return <Page title={t('app.editorial.title')}><AccessNotice access={access('listContent')} /></Page>;
  return (
    <Page
      title={t('app.editorial.title')}
      intro={t('app.editorial.intro')}
      actions={can('createContent') ? <Button variant="primary" onClick={() => navigate('/content/new')}>{t('app.editorial.createDraft')}</Button> : undefined}
    >
      <div className="cp-filters" role="group" aria-label={t('app.common.filters')}>
        <Select label={t('app.common.status')} value={status} onChange={(e) => setStatus(e.target.value as ContentStatus | '')}
          options={[{ value: '', label: t('app.common.all') }, ...CONTENT_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))]} />
        <Select label={t('app.content.type')} value={type} onChange={(e) => setType(e.target.value as ContentType | '')}
          options={[{ value: '', label: t('app.common.all') }, ...CONTENT_TYPES.map((s) => ({ value: s, label: t(`app.contentType.${s}`) }))]} />
      </div>
      {list.error ? <ProblemNotice error={list.error} /> : (
        <Table caption={t('app.editorial.listCaption')} columns={columns} rows={list.items} rowKey={(c) => c.id} loading={list.loading}
          pagination={list.pagination} empty={t('app.editorial.empty')} />
      )}
    </Page>
  );
}
