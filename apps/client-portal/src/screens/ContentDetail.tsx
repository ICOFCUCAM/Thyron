import { Badge, StatusTag, Tabs, useI18n } from '@thyron/ui';
import { isApiError } from '@thyron/web-core';
import { useCallback, useState, type ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { AppLink, Facts, Loading, Page, ProblemNotice } from '../app/components.js';
import { useSession } from '../app/session.js';
import { useQuery } from '../lib/async.js';
import { listOf } from '../lib/list.js';
import type { ContentAsset, ContentVersion } from '../lib/types.js';
import { AiTab } from './content/AiTab.js';
import { CorrectionsTab } from './content/CorrectionsTab.js';
import { HistoryTab } from './content/HistoryTab.js';
import { LanguagesTab } from './content/LanguagesTab.js';
import { PreviewsTab } from './content/PreviewsTab.js';
import { QualityTab } from './content/QualityTab.js';
import { PublishTab } from './content/PublishTab.js';
import { ReviewTab } from './content/ReviewTab.js';
import { SourcesTab } from './content/SourcesTab.js';
import { TextTab } from './content/TextTab.js';
import { VersionsTab } from './content/VersionsTab.js';
import { NotFoundScreenBody } from './NotFound.js';
import { ContentTypeLabel, When } from './shared.js';
import { StoredIn } from './trust/explain.js';

export interface ItemContext {
  item: ContentAsset;
  versions: ContentVersion[];
  /** Fetches the item and its versions again after a change. */
  refresh: () => void;
  /** Bumped by refresh, so that tabs fetch again too. */
  revision: number;
}

const TABS = ['text', 'versions', 'review', 'quality', 'previews', 'languages', 'ai', 'publishing', 'corrections', 'sources', 'history'] as const;
type TabId = (typeof TABS)[number];

/** One content item of the Editorial Studio: its text, versions, review, AI help, publishing, corrections, sources and history. */
export function ContentDetailScreen() {
  const { t, fmt } = useI18n();
  const { contentId = '' } = useParams();
  const { api } = useSession();
  const [search, setSearch] = useSearchParams();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((r) => r + 1), []);
  const data = useQuery(async (signal) => {
    const [item, versions] = await Promise.all([
      api.get('/content/{contentId}', { path: { contentId }, signal }),
      api.get('/content/{contentId}/versions', { path: { contentId }, signal }),
    ]);
    return { item, versions: listOf(versions).sort((a, b) => b.version_number - a.version_number) };
  }, [contentId, revision]);

  const tab = (TABS as readonly string[]).includes(search.get('tab') ?? '') ? (search.get('tab') as TabId) : 'text';
  if (data.error) {
    if (isApiError(data.error) && data.error.status === 404) return <NotFoundScreenBody />;
    return <Page title={t('app.content.detailTitle')}><ProblemNotice error={data.error} /></Page>;
  }
  if (!data.data) return <Page title={t('app.content.detailTitle')}><Loading /></Page>;
  const { item, versions } = data.data;
  const ctx: ItemContext = { item, versions, refresh, revision };
  const current = item.current_version;
  const panels: Record<TabId, () => ReactNode> = {
    text: () => <TextTab ctx={ctx} />,
    versions: () => <VersionsTab ctx={ctx} />,
    review: () => <ReviewTab ctx={ctx} />,
    quality: () => <QualityTab ctx={ctx} />,
    previews: () => <PreviewsTab ctx={ctx} />,
    languages: () => <LanguagesTab ctx={ctx} />,
    ai: () => <AiTab ctx={ctx} />,
    publishing: () => <PublishTab ctx={ctx} />,
    corrections: () => <CorrectionsTab ctx={ctx} />,
    sources: () => <SourcesTab ctx={ctx} />,
    history: () => <HistoryTab ctx={ctx} />,
  };

  return (
    <Page title={current?.title?.trim() || t('app.content.untitled')}>
      <p className="cp-breadcrumb"><AppLink to="/content">{t('app.editorial.backToList')}</AppLink></p>
      <div className="cp-item-summary">
        <StatusTag status={item.status} />
        {current?.ai_generated && <Badge tone="info">{t('app.ai.assistedBadge')}</Badge>}
        <Facts items={[
          [t('app.content.type'), <ContentTypeLabel type={item.content_type} />],
          [t('app.content.version'), current ? fmt.number(current.version_number) : t('app.common.none')],
          [t('app.content.language'), current ? fmt.displayName(current.language, 'language') : t('app.common.none')],
          [t('app.content.changed'), <When value={item.status_changed_at ?? item.created_at} />],
          !!item.status_reason && [t('app.content.statusReason'), item.status_reason],
          !!current?.disclosure_label && [t('app.content.disclosure'), current.disclosure_label],
          !!current && [t('app.trust.residency.storedIn'), <StoredIn type="content_version" id={current.id} />],
        ]} />
      </div>
      <Tabs
        label={t('app.content.sectionsLabel')}
        selectedId={tab}
        onChange={(id) => setSearch((s) => { const n = new URLSearchParams(s); n.set('tab', id); return n; }, { replace: true })}
        tabs={TABS.map((id) => ({ id, label: t(`app.content.tab.${id}`), content: tab === id ? panels[id]() : null }))}
      />
    </Page>
  );
}
