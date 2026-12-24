import { Card, EmptyState, StatusTag, Table, useI18n, type Column } from '@thyron/ui';
import { Link } from 'react-router';
import { across, type AcrossResult } from '../app/across.js';
import { AcrossNotes, Loading, Notice, SectionProblem } from '../app/components.js';
import { useSession } from '../app/Session.js';
import { FirstRun } from '../app/FirstRun.js';
import { Page } from '../app/Shell.js';
import type { ClientEngagement, JobStatus, PublishingJob, SocialAccount, Workspace } from '../app/types.js';
import { collect } from '../lib/collect.js';
import { useAsync } from '../lib/useAsync.js';
import { attentionReasons, jobWhen } from './model.js';

const HEALTH_STATUSES: JobStatus[] = ['queued', 'started', 'completed', 'failed', 'ambiguous', 'cancelled'];

/** The Agency or Organisation Dashboard (specification 05 §3.1). */
export function DashboardPage() {
  const { t, fmt } = useI18n();
  const s = useSession();
  const engagements = useAsync<ClientEngagement[] | null>(
    async () => (s.can('listEngagements') && s.tenantRoles.length ? (await collect(s.api.paginate('/agency/engagements', { query: { limit: 200 } }), 1000)).items : null),
    [s.api, s.tenantRoles],
  );
  const accounts = useAsync<AcrossResult<SocialAccount>>(
    () => across(s, 'listAccounts', (ws) => s.api.paginate('/accounts', { query: { limit: 200 }, workspaceId: ws })), [s.api, s.workspaceId, s.workspaces]);
  const jobs = useAsync<AcrossResult<PublishingJob>>(
    () => across(s, 'listPublishingJobs', (ws) => s.api.paginate('/publishing/jobs', { query: { limit: 200 }, workspaceId: ws })), [s.api, s.workspaceId, s.workspaces]);

  const ready = !engagements.loading && !accounts.loading && !jobs.loading;
  const workspaces = s.workspaceId ? s.workspaces.filter((w) => w.id === s.workspaceId) : s.workspaces;
  const engagementByOrg = new Map((engagements.data ?? []).map((e) => [e.client_organisation_id, e]));
  const accountName = new Map((accounts.data?.items ?? []).map((a) => [a.id, a.account_name]));
  const now = Date.now();
  const upcoming = (jobs.data?.items ?? [])
    .filter((j) => j.status === 'queued' && j.scheduled_at && Date.parse(j.scheduled_at) >= now)
    .sort((a, b) => Date.parse(a.scheduled_at!) - Date.parse(b.scheduled_at!))
    .slice(0, 10);
  const attention = (accounts.data?.items ?? []).map((a) => ({ account: a, reasons: attentionReasons(a) })).filter((x) => x.reasons.length > 0);

  const wsColumns: Column<Workspace>[] = [
    { key: 'name', header: t('app.dashboard.workspace'), rowHeader: true, cell: (w) => w.name },
    { key: 'organisation', header: t('app.dashboard.organisation'), cell: (w) => s.organisationName(w.organisation_id) || '—' },
    { key: 'client', header: t('app.dashboard.engagement'), cell: (w) => {
      const e = engagementByOrg.get(w.organisation_id);
      return e ? <StatusTag status={e.status} /> : <span className="app-muted">{t('app.dashboard.noEngagement')}</span>;
    } },
    { key: 'status', header: t('app.dashboard.status'), cell: (w) => <StatusTag status={w.status} /> },
  ];

  type HealthRow = { workspace: Workspace; counts: Record<JobStatus, number> | null; upcoming: number };
  const healthRows: HealthRow[] = workspaces.map((w) => {
    const visible = jobs.data && !jobs.data.notPermitted.some((n) => n.id === w.id) && !jobs.data.failures.some((f) => f.workspace.id === w.id);
    if (!visible) return { workspace: w, counts: null, upcoming: 0 };
    const mine = jobs.data!.items.filter((j) => j.workspace_id === w.id);
    const counts = Object.fromEntries(HEALTH_STATUSES.map((st) => [st, mine.filter((j) => j.status === st).length])) as Record<JobStatus, number>;
    return { workspace: w, counts, upcoming: mine.filter((j) => j.status === 'queued' && j.scheduled_at && Date.parse(j.scheduled_at) >= now).length };
  });
  const healthColumns: Column<HealthRow>[] = [
    { key: 'workspace', header: t('app.dashboard.workspace'), rowHeader: true, cell: (r) => r.workspace.name },
    { key: 'upcoming', header: t('app.dashboard.scheduled'), align: 'end', cell: (r) => (r.counts ? fmt.number(r.upcoming) : '—') },
    ...HEALTH_STATUSES.map((st): Column<HealthRow> => ({
      key: st, header: t(`ui.status.${st}`), align: 'end',
      cell: (r) => (r.counts ? fmt.number(r.counts[st]) : <span className="app-muted">{t('app.dashboard.notVisible')}</span>),
    })),
  ];

  return (
    <Page title={t('app.dashboard.title')} description={t('app.dashboard.description')} synthetic={ready ? 'dashboard-ready' : undefined}>
      <FirstRun />
      <ul className="app-stats" aria-label={t('app.dashboard.summary')}>
        <li className="app-stat"><span className="app-stat__value">{fmt.number(workspaces.filter((w) => w.status === 'active').length)}</span> <span className="app-stat__label">{t('app.dashboard.statWorkspaces')}</span></li>
        <li className="app-stat"><span className="app-stat__value">{engagements.data ? fmt.number(engagements.data.filter((e) => e.status === 'active').length) : '—'}</span> <span className="app-stat__label">{t('app.dashboard.statClients')}</span></li>
        <li className="app-stat"><span className="app-stat__value">{accounts.data ? fmt.number(accounts.data.items.filter((a) => a.connection_status === 'connected').length) : '—'}</span> <span className="app-stat__label">{t('app.dashboard.statConnected')}</span></li>
        <li className="app-stat"><span className="app-stat__value">{accounts.data ? fmt.number(attention.length) : '—'}</span> <span className="app-stat__label">{t('app.dashboard.statAttention')}</span></li>
        <li className="app-stat"><span className="app-stat__value">{jobs.data ? fmt.number(upcoming.length) : '—'}</span> <span className="app-stat__label">{t('app.dashboard.statUpcoming')}</span></li>
      </ul>

      <div className="app-grid">
        <Card title={t('app.dashboard.clientsTitle')}>
          {engagements.error ? <SectionProblem error={engagements.error} onRetry={engagements.reload} /> : null}
          <Table caption={t('app.dashboard.clientsCaption')} columns={wsColumns} rows={workspaces} rowKey={(w) => w.id}
            empty={<EmptyState title={t('app.dashboard.noWorkspaces')} headingLevel={3} />} />
          {s.workspacesTruncated && <Notice tone="warning">{t('app.across.truncated')}</Notice>}
        </Card>

        <Card title={t('app.dashboard.healthTitle')}>
          {jobs.loading ? <Loading /> : jobs.error ? <SectionProblem error={jobs.error} onRetry={jobs.reload} /> : (
            <>
              <Table caption={t('app.dashboard.healthCaption')} columns={healthColumns} rows={healthRows} rowKey={(r) => r.workspace.id} />
              <AcrossNotes result={jobs.data!} />
            </>
          )}
        </Card>

        <Card title={t('app.dashboard.attentionTitle')}>
          {accounts.loading ? <Loading /> : accounts.error ? <SectionProblem error={accounts.error} onRetry={accounts.reload} /> : (
            <>
              {attention.length === 0 ? <p>{t('app.dashboard.noAttention')}</p> : (
                <ul className="app-list">
                  {attention.map(({ account: a, reasons }) => (
                    <li key={a.id} className="app-list__item">
                      <Link className="thy-link" to={`/accounts/${a.workspace_id}/${a.id}`}>{a.account_name}</Link>
                      <span className="app-muted"> {t('app.dashboard.inWorkspace', { name: s.workspaceName(a.workspace_id) })}</span>
                      <span className="app-tags">{reasons.map((r) => <StatusTag key={r} status={r} />)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <AcrossNotes result={accounts.data!} />
            </>
          )}
        </Card>

        <Card title={t('app.dashboard.upcomingTitle')}>
          {jobs.loading ? <Loading /> : jobs.error ? <SectionProblem error={jobs.error} /> : upcoming.length === 0 ? <p>{t('app.dashboard.noUpcoming')}</p> : (
            <ol className="app-list">
              {upcoming.map((j) => (
                <li key={j.id} className="app-list__item">
                  <time dateTime={j.scheduled_at!}>{fmt.dateTime(jobWhen(j)!, 'medium', 'short')}</time>{' '}
                  <Link className="thy-link" to={`/calendar/jobs/${j.workspace_id}/${j.id}`}>
                    {t('app.dashboard.upcomingItem', { account: accountName.get(j.account_id) ?? t('app.common.unknownAccount'), workspace: s.workspaceName(j.workspace_id) })}
                  </Link>
                </li>
              ))}
            </ol>
          )}
          <p><Link className="thy-link" to="/calendar">{t('app.dashboard.openCalendar')}</Link></p>
        </Card>
      </div>
    </Page>
  );
}
