import { BarChart, CalendarMonth, Card, EmptyState, KpiRow, KpiTile, StatusTag, Table, useI18n, type ChartSeries, type Column } from '@thyron/ui';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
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
/** How each job status is drawn: status tones for outcomes, palette slots for the rest. */
const HEALTH_STYLE: Record<JobStatus, Pick<ChartSeries, 'slot' | 'tone'>> = {
  queued: { slot: 0 }, started: { slot: 5 }, completed: { tone: 'success' }, failed: { tone: 'danger' }, ambiguous: { tone: 'warning' }, cancelled: { tone: 'neutral' },
};

/** The Agency or Organisation Dashboard (specification 05 §3.1). */
export function DashboardPage() {
  const { t, fmt } = useI18n();
  const s = useSession();
  const navigate = useNavigate();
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
  const visibleHealth = healthRows.filter((r) => r.counts !== null);
  const healthSeries: ChartSeries[] = HEALTH_STATUSES.map((st) => ({ id: st, label: t(`ui.status.${st}`), values: visibleHealth.map((r) => r.counts![st]), ...HEALTH_STYLE[st] }));
  const today = fmt.dayKey(now);
  const [month, setMonth] = useState(today.slice(0, 7));
  const scheduled = (jobs.data?.items ?? []).filter((j) => j.status === 'queued' && j.scheduled_at);
  const jobTitle = (j: PublishingJob) => t('app.dashboard.upcomingItem', { account: accountName.get(j.account_id) ?? t('app.common.unknownAccount'), workspace: s.workspaceName(j.workspace_id) });
  const kpiCount = (n: number | null) => (n === null ? null : n);

  return (
    <Page title={t('app.dashboard.title')} description={t('app.dashboard.description')} synthetic={ready ? 'dashboard-ready' : undefined}>
      <FirstRun />
      <KpiRow label={t('app.dashboard.summary')}>
        <KpiTile label={t('app.dashboard.statWorkspaces')} value={workspaces.filter((w) => w.status === 'active').length}
          detail={t('app.dashboard.kpiOfAll', { count: fmt.number(workspaces.length) })} />
        <KpiTile label={t('app.dashboard.statClients')} value={kpiCount(engagements.data ? engagements.data.filter((e) => e.status === 'active').length : null)}
          loading={engagements.loading} error={engagements.error} unavailable={t('app.dashboard.kpiNotVisible')} />
        <KpiTile label={t('app.dashboard.statConnected')} value={kpiCount(accounts.data ? accounts.data.items.filter((a) => a.connection_status === 'connected').length : null)}
          loading={accounts.loading} error={accounts.error} action={<Link className="thy-link" to="/accounts">{t('app.dashboard.kpiAccounts')}</Link>} />
        <KpiTile label={t('app.dashboard.statAttention')} value={kpiCount(accounts.data ? attention.length : null)} loading={accounts.loading} error={accounts.error}
          tone={attention.length > 0 ? 'warning' : undefined} detail={accounts.data && attention.length > 0 ? t('app.dashboard.kpiAttentionDetail') : undefined} />
        <KpiTile label={t('app.dashboard.statUpcoming')} value={kpiCount(jobs.data ? upcoming.length : null)} loading={jobs.loading} error={jobs.error}
          detail={upcoming[0] ? t('app.dashboard.kpiNext', { when: fmt.relativeTime(jobWhen(upcoming[0])!, now) }) : undefined}
          action={<Link className="thy-link" to="/calendar?status=queued">{t('app.dashboard.openCalendar')}</Link>} />
      </KpiRow>

      <div className="app-grid">
        <Card title={t('app.dashboard.clientsTitle')}>
          {engagements.error ? <SectionProblem error={engagements.error} onRetry={engagements.reload} /> : null}
          <Table caption={t('app.dashboard.clientsCaption')} columns={wsColumns} rows={workspaces} rowKey={(w) => w.id}
            empty={<EmptyState title={t('app.dashboard.noWorkspaces')} headingLevel={3} />} />
          {s.workspacesTruncated && <Notice tone="warning">{t('app.across.truncated')}</Notice>}
        </Card>

        <div className="app-chart-card">
          <BarChart title={t('app.dashboard.healthTitle')} description={t('app.dashboard.healthCaption')} orientation="horizontal" stacked integer
            loading={jobs.loading} error={jobs.error} onRetry={jobs.reload}
            categories={visibleHealth.map((r) => r.workspace.id)} formatCategory={(id) => s.workspaceName(id)}
            series={healthSeries} tableCaption={t('app.dashboard.healthCaption')}
            emptyTitle={t('app.dashboard.healthEmpty')}
            onActivate={(ws, status) => navigate(`/calendar?view=month&workspace=${encodeURIComponent(ws)}&status=${encodeURIComponent(status)}`)} />
          {jobs.data && (
            <>
              <p className="app-muted">{t('app.dashboard.scheduledPerWorkspace', { list: fmt.list(visibleHealth.map((r) => `${r.workspace.name} ${fmt.number(r.upcoming)}`)) || '—' })}</p>
              <AcrossNotes result={jobs.data} />
            </>
          )}
        </div>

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

        <div className="app-chart-card app-chart-card--wide">
          <CalendarMonth title={t('app.dashboard.upcomingTitle')} month={month} onMonthChange={setMonth} today={today}
            loading={jobs.loading} error={jobs.error} onRetry={jobs.reload}
            events={scheduled.map((j) => ({
              id: j.id, at: jobWhen(j)!, title: jobTitle(j), statusLabel: t(`ui.status.${j.status}`), tone: 'info',
              renderLink: (children) => <Link className="thy-link" to={`/calendar/jobs/${j.workspace_id}/${j.id}`}>{children}</Link>,
            }))}
            renderDayLink={(day, children) => <Link className="thy-link" to={`/calendar?view=day&date=${day}&status=queued`}>{children}</Link>}
            emptyTitle={t('app.dashboard.noUpcomingMonth')}
            action={<Link className="thy-link" to={`/calendar?view=month&date=${month}-01`}>{t('app.dashboard.openCalendar')}</Link>} />
          <Card title={t('app.dashboard.nextTitle')} headingLevel={3}>
            {jobs.loading ? <Loading /> : jobs.error ? <SectionProblem error={jobs.error} /> : upcoming.length === 0 ? <p>{t('app.dashboard.noUpcoming')}</p> : (
              <ol className="app-list">
                {upcoming.map((j) => (
                  <li key={j.id} className="app-list__item">
                    <time dateTime={j.scheduled_at!}>{fmt.dateTime(jobWhen(j)!, 'medium', 'short')}</time>{' '}
                    <Link className="thy-link" to={`/calendar/jobs/${j.workspace_id}/${j.id}`}>{jobTitle(j)}</Link>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>
      </div>
    </Page>
  );
}
