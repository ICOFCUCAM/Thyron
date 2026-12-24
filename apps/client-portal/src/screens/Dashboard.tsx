import {
  addCalendarDays, Button, countByDay, KpiRow, KpiTile, lastDays, LineChart, Meter, StatusTag, Table, Timeline, useI18n, VisuallyHidden,
  type ChartSeries, type ChartTone, type TimelineEvent,
} from '@thyron/ui';
import {
  ArrowUpCircle, BadgeCheck, CircleCheck, Gavel, Megaphone, RefreshCw, ShieldAlert, Siren, StickyNote, TriangleAlert, UserPlus,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { FirstRun } from '../app/FirstRun.js';
import { AppLink, DataCard, Page, useLabel } from '../app/components.js';
import { LiveControl, useLive } from '../app/live.js';
import { useSession } from '../app/session.js';
import { withCurrentVersions } from '../lib/content.js';
import { useQuery } from '../lib/async.js';
import type { Incident, IncidentAction, PublishingJob } from '../lib/types.js';
import { AccountName, useAccounts } from './publishing-parts.js';
import { ContentTitle, ContentTypeLabel, JobExplanation, When } from './shared.js';

/** Lists read for the dashboard's counts and trends: one page each, at most this many items. */
export const DASHBOARD_PAGE = 200;
/** The wallboard reads everything again this often. */
export const WALLBOARD_REFRESH_MS = 60_000;
const TREND_DAYS = 30;
const SPARK_DAYS = 14;

const ACTION_TONE: Record<IncidentAction['action_type'], ChartTone> = {
  declared: 'danger', escalation: 'danger', severity_changed: 'warning', containment: 'warning', reopened: 'warning',
  communication: 'info', decision: 'info', resolved: 'success', closed: 'success', assigned: 'neutral', status_changed: 'neutral', note: 'neutral',
};
const ACTION_ICON: Record<IncidentAction['action_type'], ReactNode> = {
  declared: <Siren />, escalation: <ArrowUpCircle />, severity_changed: <TriangleAlert />, containment: <ShieldAlert />, reopened: <RefreshCw />,
  communication: <Megaphone />, decision: <Gavel />, resolved: <CircleCheck />, closed: <BadgeCheck />, assigned: <UserPlus />, status_changed: <RefreshCw />, note: <StickyNote />,
};
const SEVERITY_ORDER = ['SEV1', 'SEV2', 'SEV3', 'SEV4'] as const;

/** The oldest day a cut list (has_more) still covers completely. */
function completeFrom(page: { items: { created_at: string }[]; hasMore?: boolean; has_more?: boolean } | undefined, dayKey: (v: string) => string): string | undefined {
  if (!page || !(page.hasMore ?? page.has_more) || page.items.length === 0) return undefined;
  const oldest = page.items.reduce((a, b) => (a.created_at < b.created_at ? a : b)).created_at;
  return addCalendarDays(dayKey(oldest), 1);
}

/**
 * The client dashboard: key figures with their trend, activity per day, the
 * timeline of the latest open incident, capacity against the licence, what
 * waits for review, recent publications and failures, and the analytics
 * overview. Each part appears only when the member may read it; the page is
 * marked ready for the synthetic check (NFR-AV-05) once every part has its
 * answer. `wallboard`: the read-only, full-screen, auto-refreshing view for
 * operations rooms (same session, no new credential).
 */
export function DashboardScreen({ wallboard = false }: { wallboard?: boolean }) {
  const { t, fmt } = useI18n();
  const label = useLabel();
  const navigate = useNavigate();
  const { api, can, me } = useSession();
  const canContent = can('listContent');
  const canJobs = can('listPublishingJobs');
  const canIncidents = can('listIncidents');
  const canActions = can('listIncidentActions');
  const canAnalytics = can('getAnalyticsOverview');
  const canAlerts = can('listAlerts');
  const canCases = can('listCases');
  const canObservations = can('getObservationSummary');
  const canCapacity = can('getCapacity');
  const reviewer = can('decideApproval');

  // Wallboard: read everything again every minute while the page is visible.
  const [tick, setTick] = useState(0);
  const [refreshedAt, setRefreshedAt] = useState(() => new Date().toISOString());
  useEffect(() => {
    if (!wallboard) return;
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      setTick((n) => n + 1);
      setRefreshedAt(new Date().toISOString());
    }, WALLBOARD_REFRESH_MS);
    return () => clearInterval(id);
  }, [wallboard]);
  const deps = [tick];
  // The intelligence tiles and the open incident's timeline follow live changes (M21); the rest refreshes on the wallboard's minute.
  const [liveTick, setLiveTick] = useState(0);
  const live = useLive(['alert', 'incident', 'case', 'observation'], () => setLiveTick((n) => n + 1), undefined, canAlerts || canIncidents || canCases || canObservations);
  const intelDeps = [tick, liveTick];

  const review = useQuery(async (signal) => withCurrentVersions(api, await api.page('/content', { query: { status: 'in_review', limit: 50 }, signal }), signal), deps, canContent);
  const published = useQuery((signal) => api.page('/publishing/jobs', { query: { status: 'completed', limit: DASHBOARD_PAGE }, signal }), deps, canJobs);
  const queued = useQuery((signal) => api.page('/publishing/jobs', { query: { status: 'queued', limit: DASHBOARD_PAGE }, signal }), deps, canJobs);
  const failures = useQuery(async (signal) => {
    const [failed, ambiguous] = await Promise.all([
      api.page('/publishing/jobs', { query: { status: 'failed', limit: 5 }, signal }),
      api.page('/publishing/jobs', { query: { status: 'ambiguous', limit: 5 }, signal }),
    ]);
    return [...failed.items, ...ambiguous.items].sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, deps, canJobs);
  const allIncidents = useQuery((signal) => api.page('/intelligence/incidents', { query: { limit: 50 }, signal }), intelDeps, canIncidents);
  const incidents = allIncidents.data ? { ...allIncidents, data: allIncidents.data.items.filter((i) => i.status !== 'resolved' && i.status !== 'closed') } : { ...allIncidents, data: undefined };
  const latest = incidents.data ? [...incidents.data].sort((a, b) => b.declared_at.localeCompare(a.declared_at))[0] ?? null : undefined;
  const actions = useQuery((signal) => api.page('/intelligence/incidents/{incidentId}/actions', { path: { incidentId: latest!.id }, query: { limit: 100 }, signal }), [latest?.id, tick, liveTick], canActions && !!latest);
  const overview = useQuery((signal) => api.get('/analytics/overview', { query: { period: 'last_30_days' }, signal }), deps, canAnalytics);
  const alerts = useQuery((signal) => api.page('/intelligence/alerts', { query: { limit: DASHBOARD_PAGE }, signal }), intelDeps, canAlerts);
  const openAlerts = useQuery((signal) => api.page('/intelligence/alerts', { query: { status: 'open', limit: DASHBOARD_PAGE }, signal }), intelDeps, canAlerts);
  const cases = useQuery((signal) => api.page('/intelligence/cases', { query: { status: 'open', limit: DASHBOARD_PAGE }, signal }), intelDeps, canCases);
  const observations = useQuery((signal) => api.get('/intelligence/observations/summary', { signal }), intelDeps, canObservations);
  const capacity = useQuery((signal) => api.get('/commercial/capacity', { signal }), deps, canCapacity);

  const settled = (enabled: boolean, q: { data: unknown; error: unknown }) => !enabled || q.data !== undefined || !!q.error;
  const ready = settled(canContent, review) && settled(canJobs, published) && settled(canJobs, queued) && settled(canJobs, failures) && settled(canIncidents, allIncidents)
    && settled(canAnalytics, overview) && settled(canAlerts, alerts) && settled(canAlerts, openAlerts) && settled(canCases, cases)
    && settled(canObservations, observations) && settled(canCapacity, capacity) && (!canActions || latest === null || !latest || settled(true, actions));

  const accounts = useAccounts();
  const now = Date.now();
  const today = fmt.dayKey(now);
  const trendDays = lastDays(today, TREND_DAYS);
  const sparkDays = lastDays(today, SPARK_DAYS);
  const dayKey = (v: string) => fmt.dayKey(v);
  const more = (p: { hasMore?: boolean } | undefined) => !!p?.hasMore;
  const atLeast = (n: number, cut: boolean) => (cut ? t('app.dashboard.kpi.atLeast', { count: fmt.number(n) }) : fmt.number(n));

  // Key figures.
  const alertsByDay = (days: string[]) => countByDay((alerts.data?.items ?? []).map((a) => a.created_at), days, dayKey, completeFrom(alerts.data, dayKey));
  const raisedToday = alerts.data ? alerts.data.items.filter((a) => dayKey(a.created_at) === today).length : null;
  const severities = (incidents.data ?? []).reduce<Record<string, number>>((m, i) => ({ ...m, [i.severity]: (m[i.severity] ?? 0) + 1 }), {});
  const worst = SEVERITY_ORDER.find((s) => severities[s]);
  const upcoming = (queued.data?.items ?? []).filter((j) => j.scheduled_at && Date.parse(j.scheduled_at) >= now).sort((a, b) => a.scheduled_at!.localeCompare(b.scheduled_at!));
  const publishedOn = (days: string[]) => countByDay((published.data?.items ?? []).map((j) => j.receipt?.published_at ?? j.finished_at), days, dayKey, completeFrom(published.data, dayKey));
  const sum = (v: (number | null)[]) => (v.some((x) => x === null) ? null : v.reduce<number>((s, x) => s + (x ?? 0), 0));
  const last7 = publishedOn(lastDays(today, 7));
  const prev7 = publishedOn(lastDays(addCalendarDays(today, -7), 7));

  const tiles: ReactNode[] = [];
  if (canAlerts) {
    tiles.push(
      <KpiTile key="alerts" label={t('app.dashboard.kpi.openAlerts')} loading={openAlerts.data === undefined && !openAlerts.error} error={openAlerts.error}
        value={openAlerts.data ? openAlerts.data.items.length : null} formatValue={(n) => atLeast(n, more(openAlerts.data))}
        detail={raisedToday !== null ? t('app.dashboard.kpi.raisedToday', { count: fmt.number(raisedToday) }) : undefined}
        trend={alerts.data ? { categories: sparkDays, values: alertsByDay(sparkDays) } : undefined} slot={1}
        action={<AppLink to="/intelligence/alerts?status=open">{t('app.dashboard.kpi.viewAlerts')}</AppLink>} />,
    );
  }
  if (canIncidents) {
    tiles.push(
      <KpiTile key="incidents" label={t('app.dashboard.kpi.activeIncidents')} loading={allIncidents.data === undefined && !allIncidents.error} error={allIncidents.error}
        value={incidents.data ? incidents.data.length : null}
        detail={worst ? t('app.dashboard.kpi.atSeverity', { count: fmt.number(severities[worst]!), severity: label('severity', worst) }) : undefined}
        trend={allIncidents.data ? { categories: sparkDays, values: countByDay(allIncidents.data.items.map((i) => i.declared_at), sparkDays, dayKey) } : undefined} slot={2}
        action={<AppLink to="/incidents">{t('app.dashboard.kpi.viewIncidents')}</AppLink>} />,
    );
  }
  if (canCases) {
    tiles.push(
      <KpiTile key="cases" label={t('app.dashboard.kpi.openCases')} loading={cases.data === undefined && !cases.error} error={cases.error}
        value={cases.data ? cases.data.items.length : null} formatValue={(n) => atLeast(n, more(cases.data))}
        trend={cases.data ? { categories: sparkDays, values: countByDay(cases.data.items.map((c) => c.opened_at), sparkDays, dayKey) } : undefined} slot={0}
        action={<AppLink to="/intelligence/cases?status=open">{t('app.dashboard.kpi.viewCases')}</AppLink>} />,
    );
  }
  if (canContent) {
    tiles.push(
      <KpiTile key="review" label={t(reviewer ? 'app.dashboard.awaitingYourReview' : 'app.dashboard.inReview')} loading={review.data === undefined && !review.error} error={review.error}
        value={review.data ? review.data.items.length : null} formatValue={(n) => atLeast(n, more(review.data))}
        action={<AppLink to="/content?status=in_review">{t('app.dashboard.kpi.viewReview')}</AppLink>} />,
    );
  }
  if (canJobs) {
    tiles.push(
      <KpiTile key="scheduled" label={t('app.dashboard.kpi.scheduled')} loading={queued.data === undefined && !queued.error} error={queued.error}
        value={queued.data ? upcoming.length : null} formatValue={(n) => atLeast(n, more(queued.data))}
        detail={upcoming[0] ? t('app.dashboard.kpi.nextAt', { when: fmt.relativeTime(upcoming[0].scheduled_at!, now) }) : undefined} slot={5}
        trend={queued.data ? { categories: lastDays(addCalendarDays(today, 13), SPARK_DAYS), values: countByDay(upcoming.map((j) => j.scheduled_at), lastDays(addCalendarDays(today, 13), SPARK_DAYS), dayKey) } : undefined}
        action={<AppLink to="/publishing?status=queued">{t('app.dashboard.kpi.viewScheduled')}</AppLink>} />,
      <KpiTile key="published" label={t('app.dashboard.kpi.published7')} loading={published.data === undefined && !published.error} error={published.error}
        value={sum(last7)} previous={sum(prev7)} goodDirection="none" comparison={t('app.dashboard.kpi.vsPrevious7')}
        unavailable={t('app.dashboard.kpi.cut')}
        trend={published.data ? { categories: sparkDays, values: publishedOn(sparkDays) } : undefined} slot={3}
        action={<AppLink to="/publishing?status=completed">{t('app.dashboard.kpi.viewPublished')}</AppLink>} />,
    );
  }

  // Activity per day: whichever of observations, alerts and publications the roles may read.
  const series: ChartSeries[] = [];
  if (observations.data) {
    const byDay = new Map(observations.data.by_day.map((d) => [d.day.slice(0, 10), d.count]));
    series.push({ id: 'observations', label: t('app.dashboard.trend.observations'), values: trendDays.map((d) => byDay.get(d) ?? 0), slot: 0 });
  }
  if (alerts.data) series.push({ id: 'alerts', label: t('app.dashboard.trend.alerts'), values: alertsByDay(trendDays), slot: 1 });
  if (published.data) series.push({ id: 'publications', label: t('app.dashboard.trend.publications'), values: publishedOn(trendDays), slot: 3 });
  const annotations = (allIncidents.data?.items ?? []).filter((i) => trendDays.includes(dayKey(i.declared_at)))
    .map((i) => ({ at: dayKey(i.declared_at), label: t('app.dashboard.trend.declared', { number: i.incident_number }) }));
  const trendEnabled = canObservations || canAlerts || canJobs;
  const trendLoading = (canObservations && observations.data === undefined && !observations.error) || (canAlerts && alerts.data === undefined && !alerts.error) || (canJobs && published.data === undefined && !published.error);
  const trendError = series.length === 0 ? (observations.error || alerts.error || published.error) : null;
  const cut = [alerts.data, published.data].some((p) => more(p));
  const seriesLink: Record<string, string> = { observations: '/intelligence/observations', alerts: '/intelligence/alerts?status=', publications: '/publishing?status=completed' };

  // The timeline of the latest open incident.
  const events: TimelineEvent[] = (actions.data?.items ?? []).map((a) => ({
    id: String(a.id), title: label('incidentAction', a.action_type), detail: a.description, at: a.occurred_at,
    tone: ACTION_TONE[a.action_type], icon: ACTION_ICON[a.action_type], kindLabel: label('incidentAction', a.action_type),
  }));

  const jobColumns = [
    { key: 'when', header: t('app.publishing.when'), cell: (j: PublishingJob) => <When value={j.finished_at ?? j.created_at} /> },
    { key: 'status', header: t('app.common.status'), cell: (j: PublishingJob) => <StatusTag status={j.status} /> },
    { key: 'account', header: t('app.publishing.account'), cell: (j: PublishingJob) => <AccountName id={j.account_id} accounts={accounts.data} /> },
    { key: 'receipt', header: t('app.publishing.receipt'), cell: (j: PublishingJob) => j.receipt?.external_url
      ? <a className="thy-link" href={j.receipt.external_url} target="_blank" rel="noopener noreferrer">{t('app.publishing.viewPost')}</a>
      : <JobExplanation job={j} /> },
  ];

  const root = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  useEffect(() => {
    const on = () => setFull(typeof document !== 'undefined' && document.fullscreenElement === root.current && !!root.current);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.();
    else void root.current?.requestFullscreen?.();
  };

  const pageActions = wallboard ? (
    <>
      <span className="cp-muted" role="status">{t('app.dashboard.wallboard.updated', { time: fmt.time(refreshedAt, 'medium') })}</span>
      {typeof document !== 'undefined' && document.fullscreenEnabled && <Button size="small" variant="secondary" onClick={toggleFull} aria-pressed={full}>{t(full ? 'app.dashboard.wallboard.exitFull' : 'app.dashboard.wallboard.full')}</Button>}
      <LiveControl live={live} />
      <AppLink to="/">{t('app.dashboard.wallboard.leave')}</AppLink>
    </>
  ) : <><LiveControl live={live} /><AppLink to="/wallboard">{t('app.dashboard.wallboard.open')}</AppLink></>;

  return (
    <div ref={root} className={wallboard ? 'cp-wallboard' : undefined} data-synthetic={ready ? 'dashboard-ready' : undefined} aria-busy={!ready || undefined}>
      <Page title={t(wallboard ? 'app.dashboard.wallboard.title' : 'app.dashboard.title')} intro={wallboard ? t('app.dashboard.wallboard.intro') : t('app.dashboard.welcome', { name: me.user.display_name })} actions={pageActions}>
        <FirstRun />
        {tiles.length > 0 && <KpiRow label={t('app.dashboard.kpi.label')}>{tiles}</KpiRow>}
        <div className="cp-dashboard">
          {trendEnabled && (
            <LineChart className="cp-dashboard__wide" title={t('app.dashboard.trend.title')}
              description={cut ? `${t('app.dashboard.trend.description')} ${t('app.dashboard.trend.cut', { count: fmt.number(DASHBOARD_PAGE) })}` : t('app.dashboard.trend.description')}
              loading={trendLoading && series.length === 0} error={trendError} categories={trendDays} series={series} annotations={annotations} integer
              onActivate={wallboard ? undefined : (_day, id) => navigate(seriesLink[id] ?? '/')}
              emptyTitle={t('app.dashboard.trend.empty')} />
          )}
          {canIncidents && (
            latest === null
              ? <Timeline title={t('app.dashboard.timeline.title')} events={[]} emptyTitle={t('app.dashboard.timeline.noIncident')} />
              : <Timeline title={t('app.dashboard.timeline.title')} description={latest ? `${latest.incident_number} · ${latest.title}` : undefined}
                loading={latest === undefined || (canActions && actions.data === undefined && !actions.error)} error={allIncidents.error || actions.error}
                events={canActions ? events : []} emptyTitle={canActions ? t('app.dashboard.timeline.noActions') : t('app.access.roleMissing')}
                action={latest && !wallboard ? <AppLink to={`/incidents/${latest.id}`}>{t('app.dashboard.timeline.open')}</AppLink> : undefined} />
          )}
          {canCapacity && (
            <Meter title={t('app.dashboard.capacity.title')} description={t('app.dashboard.capacity.description')}
              loading={capacity.data === undefined && !capacity.error} error={capacity.error} emptyTitle={t('app.licence.noLimits')}
              items={(capacity.data?.usage ?? []).map((u) => ({
                id: `${u.metric}:${u.period}`, label: label('metric', u.metric), note: label('usagePeriod', u.period),
                used: u.used, limit: u.contracted_limit, alertPct: u.alert_threshold_pct, hard: u.hard_limit !== false,
              }))}
              action={wallboard ? undefined : <AppLink to="/settings">{t('app.dashboard.capacity.open')}</AppLink>} />
          )}
          {canAnalytics && (
            <DataCard title={t('app.dashboard.analytics')} query={overview} actions={wallboard ? undefined : <AppLink to="/analytics">{t('app.dashboard.openAnalytics')}</AppLink>}>
              {(o) => (
                <>
                  <KpiRow label={t('app.dashboard.analytics')} className="cp-kpis--compact">
                    <KpiTile label={t('app.analytics.publications')} value={o.publications ?? null} />
                    <KpiTile label={t('app.analytics.accountsConnected')} value={o.accounts_connected ?? null} />
                    <KpiTile label={t('app.analytics.pendingApprovals')} value={o.pending_approvals ?? null} />
                    <KpiTile label={t('app.analytics.failedJobs')} value={o.failed_jobs ?? null} />
                    <KpiTile label={t('app.analytics.impressions')} value={o.impressions ?? null} unavailable={t('app.analytics.notReported')} />
                    <KpiTile label={t('app.analytics.engagements')} value={o.engagements ?? null} unavailable={t('app.analytics.notReported')} />
                  </KpiRow>
                  <p className="cp-muted">{t('app.analytics.lastUpdated')}: <When value={o.last_updated} /></p>
                </>
              )}
            </DataCard>
          )}
          {canContent && (
            <DataCard title={t(reviewer ? 'app.dashboard.awaitingYourReview' : 'app.dashboard.inReview')} query={review} empty={(p) => p.items.length === 0}>
              {(p) => (
                <ul className="cp-list">
                  {p.items.slice(0, 10).map((c) => (
                    <li key={c.id}><ContentTitle item={c} /> <span className="cp-muted"><ContentTypeLabel type={c.content_type} /> · <When value={c.status_changed_at ?? c.created_at} /></span></li>
                  ))}
                </ul>
              )}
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
          {canJobs && (
            <DataCard title={t('app.dashboard.recentPublications')} query={published} empty={(p) => p.items.length === 0}>
              {(p) => <Table caption={<VisuallyHidden>{t('app.dashboard.recentPublications')}</VisuallyHidden>} columns={jobColumns} rows={p.items.slice(0, 5)} rowKey={(j) => j.id} />}
            </DataCard>
          )}
          {canJobs && (
            <DataCard title={t('app.dashboard.failures')} query={failures} empty={(f) => f.length === 0}>
              {(f) => <Table caption={<VisuallyHidden>{t('app.dashboard.failures')}</VisuallyHidden>} columns={jobColumns} rows={f} rowKey={(j) => j.id} />}
            </DataCard>
          )}
        </div>
        {!canContent && !canJobs && !canIncidents && !canAnalytics && !canAlerts && !canCases && !canObservations && !canCapacity && <p className="cp-muted">{t('app.dashboard.nothingForRoles')}</p>}
      </Page>
    </div>
  );
}

/** The wallboard route: the dashboard, read-only, full screen and refreshing itself. */
export function WallboardScreen() {
  return <DashboardScreen wallboard />;
}
