import { StatusTag, Table, useI18n, VisuallyHidden } from '@thyron/ui';
import { FirstRun } from '../app/FirstRun.js';
import { AppLink, DataCard, Facts, Page } from '../app/components.js';
import { useSession } from '../app/session.js';
import { withCurrentVersions } from '../lib/content.js';
import { useQuery } from '../lib/async.js';
import type { Incident, PublishingJob } from '../lib/types.js';
import { AccountName, useAccounts } from './publishing-parts.js';
import { ContentTitle, ContentTypeLabel, JobExplanation, Metric, When } from './shared.js';

/**
 * The client dashboard: what waits for review, recent publications and
 * failures, open incidents and the analytics overview. Each panel appears
 * only when the member may read it; the page is marked ready for the
 * synthetic check (NFR-AV-05) once every panel has its answer.
 */
export function DashboardScreen() {
  const { t } = useI18n();
  const { api, can, me } = useSession();
  const canContent = can('listContent');
  const canJobs = can('listPublishingJobs');
  const canIncidents = can('listIncidents');
  const canAnalytics = can('getAnalyticsOverview');
  const reviewer = can('decideApproval');

  const review = useQuery(async (signal) => withCurrentVersions(api, await api.page('/content', { query: { status: 'in_review', limit: 10 }, signal }), signal), [], canContent);
  const published = useQuery((signal) => api.page('/publishing/jobs', { query: { status: 'completed', limit: 5 }, signal }), [], canJobs);
  const failures = useQuery(async (signal) => {
    const [failed, ambiguous] = await Promise.all([
      api.page('/publishing/jobs', { query: { status: 'failed', limit: 5 }, signal }),
      api.page('/publishing/jobs', { query: { status: 'ambiguous', limit: 5 }, signal }),
    ]);
    return [...failed.items, ...ambiguous.items].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [], canJobs);
  const incidents = useQuery(async (signal) => {
    const page = await api.page('/intelligence/incidents', { query: { limit: 50 }, signal });
    return page.items.filter((i) => i.status !== 'resolved' && i.status !== 'closed');
  }, [], canIncidents);
  const overview = useQuery((signal) => api.get('/analytics/overview', { query: { period: 'last_30_days' }, signal }), [], canAnalytics);

  const settled = (enabled: boolean, q: { data: unknown; error: unknown }) => !enabled || q.data !== undefined || !!q.error;
  const ready = settled(canContent, review) && settled(canJobs, published) && settled(canJobs, failures) && settled(canIncidents, incidents) && settled(canAnalytics, overview);

  const accounts = useAccounts();
  const jobColumns = [
    { key: 'when', header: t('app.publishing.when'), cell: (j: PublishingJob) => <When value={j.finished_at ?? j.created_at} /> },
    { key: 'status', header: t('app.common.status'), cell: (j: PublishingJob) => <StatusTag status={j.status} /> },
    { key: 'account', header: t('app.publishing.account'), cell: (j: PublishingJob) => <AccountName id={j.account_id} accounts={accounts.data} /> },
    { key: 'receipt', header: t('app.publishing.receipt'), cell: (j: PublishingJob) => j.receipt?.external_url
      ? <a className="thy-link" href={j.receipt.external_url} target="_blank" rel="noopener noreferrer">{t('app.publishing.viewPost')}</a>
      : <JobExplanation job={j} /> },
  ];

  return (
    <div data-synthetic={ready ? 'dashboard-ready' : undefined} aria-busy={!ready || undefined}>
      <Page title={t('app.dashboard.title')} intro={t('app.dashboard.welcome', { name: me.user.display_name })}>
        <FirstRun />
        <div className="cp-grid">
          {canContent && (
            <DataCard title={t(reviewer ? 'app.dashboard.awaitingYourReview' : 'app.dashboard.inReview')} query={review} empty={(p) => p.items.length === 0}>
              {(p) => (
                <ul className="cp-list">
                  {p.items.map((c) => (
                    <li key={c.id}><ContentTitle item={c} /> <span className="cp-muted"><ContentTypeLabel type={c.content_type} /> · <When value={c.status_changed_at ?? c.created_at} /></span></li>
                  ))}
                </ul>
              )}
            </DataCard>
          )}
          {canAnalytics && (
            <DataCard title={t('app.dashboard.analytics')} query={overview} actions={<AppLink to="/analytics">{t('app.dashboard.openAnalytics')}</AppLink>}>
              {(o) => (
                <Facts items={[
                  [t('app.analytics.publications'), <Metric value={o.publications} />],
                  [t('app.analytics.accountsConnected'), <Metric value={o.accounts_connected} />],
                  [t('app.analytics.pendingApprovals'), <Metric value={o.pending_approvals} />],
                  [t('app.analytics.failedJobs'), <Metric value={o.failed_jobs} />],
                  [t('app.analytics.impressions'), <Metric value={o.impressions} />],
                  [t('app.analytics.engagements'), <Metric value={o.engagements} />],
                  [t('app.analytics.lastUpdated'), <When value={o.last_updated} />],
                ]} />
              )}
            </DataCard>
          )}
          {canJobs && (
            <DataCard title={t('app.dashboard.recentPublications')} query={published} empty={(p) => p.items.length === 0}>
              {(p) => <Table caption={<VisuallyHidden>{t('app.dashboard.recentPublications')}</VisuallyHidden>} columns={jobColumns} rows={p.items} rowKey={(j) => j.id} />}
            </DataCard>
          )}
          {canJobs && (
            <DataCard title={t('app.dashboard.failures')} query={failures} empty={(f) => f.length === 0}>
              {(f) => <Table caption={<VisuallyHidden>{t('app.dashboard.failures')}</VisuallyHidden>} columns={jobColumns} rows={f} rowKey={(j) => j.id} />}
            </DataCard>
          )}
          {canIncidents && (
            <DataCard title={t('app.dashboard.openIncidents')} query={incidents} empty={(i) => i.length === 0}>
              {(list) => (
                <ul className="cp-list">
                  {list.map((i: Incident) => (
                    <li key={i.id}><AppLink to={`/incidents/${i.id}`}>{i.incident_number} · {i.title}</AppLink> <StatusTag status={i.status} /></li>
                  ))}
                </ul>
              )}
            </DataCard>
          )}
        </div>
        {!canContent && !canJobs && !canIncidents && !canAnalytics && <p className="cp-muted">{t('app.dashboard.nothingForRoles')}</p>}
      </Page>
    </div>
  );
}
