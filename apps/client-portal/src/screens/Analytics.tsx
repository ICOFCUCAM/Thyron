import { Button, Form, Select, StatusTag, Table, TextField, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useCallback, useEffect, useState } from 'react';
import { AccessNotice, DataCard, Facts, Page, ProblemNotice } from '../app/components.js';
import { useSession } from '../app/session.js';
import { collect, usePoll, useQuery } from '../lib/async.js';
import { useIdempotencyKey } from '../lib/idempotency.js';
import type { AccountMetrics, ContentMetrics, Period, Report } from '../lib/types.js';
import { PERIODS, REPORT_TYPES } from '../lib/vocabulary.js';
import { AccountName, useAccounts } from './publishing-parts.js';
import { ContentRef, Metric, When } from './shared.js';

type ReportType = (typeof REPORT_TYPES)[number];
const POLL_MS = 3000;

/**
 * Analytics Studio: the workspace's own aggregates for a period (overview,
 * per account, per content item) and reports from the fixed catalogue. A
 * metric a platform did not report is shown as not reported, never as zero.
 */
export function AnalyticsScreen() {
  const { t } = useI18n();
  const { api, can, access } = useSession();
  const [period, setPeriod] = useState<Exclude<Period, 'custom'>>('last_30_days');
  const overview = useQuery((signal) => api.get('/analytics/overview', { query: { period }, signal }), [period], can('getAnalyticsOverview'));
  const perAccount = useQuery((signal) => collect(api.paginate('/analytics/accounts', { query: { period }, signal })), [period], can('listAccountMetrics'));
  const perContent = useQuery((signal) => collect(api.paginate('/analytics/content', { query: { period }, signal })), [period], can('listContentMetrics'));
  const accounts = useAccounts();

  if (!can('getAnalyticsOverview') && !can('listAccountMetrics') && !can('listContentMetrics') && !can('listReports')) {
    return <Page title={t('app.analytics.title')}><AccessNotice access={access('getAnalyticsOverview')} /></Page>;
  }
  const accountColumns: Column<AccountMetrics>[] = [
    { key: 'account', header: t('app.publishing.account'), rowHeader: true, cell: (m) => <AccountName id={m.account_id} accounts={accounts.data} /> },
    { key: 'publications', header: t('app.analytics.publications'), align: 'end', cell: (m) => <Metric value={m.metrics.publications} /> },
    { key: 'impressions', header: t('app.analytics.impressions'), align: 'end', cell: (m) => <Metric value={m.metrics.impressions} /> },
    { key: 'engagements', header: t('app.analytics.engagements'), align: 'end', cell: (m) => <Metric value={m.metrics.engagements} /> },
    { key: 'source', header: t('app.analytics.source'), cell: (m) => t(`app.analytics.sourceKind.${m.source}`) },
    { key: 'updated', header: t('app.analytics.lastUpdated'), cell: (m) => <When value={m.last_updated} /> },
  ];
  const contentColumns: Column<ContentMetrics>[] = [
    { key: 'asset', header: t('app.content.title'), rowHeader: true, cell: (m) => <ContentRef id={m.asset_id} /> },
    { key: 'publications', header: t('app.analytics.publications'), align: 'end', cell: (m) => <Metric value={m.publications} /> },
    { key: 'impressions', header: t('app.analytics.impressions'), align: 'end', cell: (m) => <Metric value={m.impressions} /> },
    { key: 'engagements', header: t('app.analytics.engagements'), align: 'end', cell: (m) => <Metric value={m.engagements} /> },
    { key: 'updated', header: t('app.analytics.lastUpdated'), cell: (m) => <When value={m.last_updated} /> },
  ];

  return (
    <Page title={t('app.analytics.title')} intro={t('app.analytics.intro')}>
      <div className="cp-filters">
        <Select label={t('app.analytics.period')} value={period} onChange={(e) => setPeriod(e.target.value as typeof period)}
          options={PERIODS.map((p) => ({ value: p, label: t(`app.period.${p}`) }))} />
      </div>
      <div className="cp-stack">
        {can('getAnalyticsOverview') && (
          <DataCard title={t('app.analytics.overview')} query={overview}>
            {(o) => (
              <dl className="cp-metrics">
                {([
                  ['publications', o.publications], ['accountsConnected', o.accounts_connected], ['pendingApprovals', o.pending_approvals],
                  ['failedJobs', o.failed_jobs], ['impressions', o.impressions], ['engagements', o.engagements],
                ] as const).map(([k, v]) => (
                  <div key={k} className="cp-metric"><dt>{t(`app.analytics.${k}`)}</dt><dd><Metric value={v} /></dd></div>
                ))}
              </dl>
            )}
          </DataCard>
        )}
        {can('listAccountMetrics') && (
          <DataCard title={t('app.analytics.perAccount')} query={perAccount} empty={(d) => d.length === 0}>
            {(d) => <Table caption={t('app.analytics.perAccount')} columns={accountColumns} rows={d} rowKey={(m) => m.account_id} />}
          </DataCard>
        )}
        {can('listContentMetrics') && (
          <DataCard title={t('app.analytics.perContent')} query={perContent} empty={(d) => d.length === 0}>
            {(d) => <Table caption={t('app.analytics.perContent')} columns={contentColumns} rows={d} rowKey={(m) => m.asset_id} />}
          </DataCard>
        )}
        {can('listReports') && <Reports />}
      </div>
    </Page>
  );
}

/** Reports (POST /analytics/reports with an Idempotency-Key; GET to follow it until ready). */
function Reports() {
  const { t } = useI18n();
  const { api, can, workspaceId } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const [followed, setFollowed] = useState<string | null>(null);
  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  const reports = useQuery((signal) => api.page('/analytics/reports', { query: { limit: 20 }, signal }), [nonce]);
  const { key, renew } = useIdempotencyKey();
  const [type, setType] = useState<ReportType>('communications_summary');
  const [title, setTitle] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { report_type: 'cp-report-type', title: 'cp-report-title' });

  async function generate() {
    setBusy(true); setError(null);
    try {
      const r = await api.post('/analytics/reports', { idempotencyKey: key, body: { workspace_id: workspaceId!, report_type: type, title: title.trim() } });
      renew(); setTitle(''); setBusy(false); setFollowed(r.id); setNonce((n) => n + 1);
      toast.show({ message: t('app.reports.requested'), tone: 'info' });
    } catch (e) { setError(e); setBusy(false); }
  }

  const columns: Column<Report>[] = [
    { key: 'title', header: t('app.reports.reportTitle'), rowHeader: true, cell: (r) => r.title },
    { key: 'type', header: t('app.reports.type'), cell: (r) => t(`app.reportType.${r.report_type}`) },
    { key: 'status', header: t('app.common.status'), cell: (r) => <StatusTag status={r.status} /> },
    { key: 'created', header: t('app.content.created'), cell: (r) => <When value={r.created_at} /> },
    { key: 'actions', header: t('app.common.actions'), cell: (r) => <Button size="small" onClick={() => setFollowed(r.id)}>{t('app.reports.open')}</Button> },
  ];
  return (
    <>
      <DataCard title={t('app.reports.title')} query={reports} empty={(p) => p.items.length === 0}>
        {(p) => <Table caption={t('app.reports.title')} columns={columns} rows={p.items} rowKey={(r) => r.id} />}
      </DataCard>
      {followed && <ReportView reportId={followed} onSettled={refresh} />}
      {can('generateReport') && (
        <Form onSubmit={() => void generate()} errors={errors} aria-labelledby="cp-report-new" className="cp-panel">
          <h2 id="cp-report-new">{t('app.reports.generate')}</h2>
          <Select id="cp-report-type" label={t('app.reports.type')} value={type} onChange={(e) => setType(e.target.value as ReportType)}
            options={REPORT_TYPES.map((r) => ({ value: r, label: t(`app.reportType.${r}`) }))} />
          <TextField id="cp-report-title" label={t('app.reports.reportTitle')} required value={title} maxLength={200} error={errors.fieldError('title')} onChange={(e) => setTitle(e.target.value)} />
          <Button variant="primary" type="submit" loading={busy}>{t('app.reports.generateButton')}</Button>
        </Form>
      )}
    </>
  );
}

function download(report: Report) {
  const blob = new Blob([JSON.stringify({ report: { id: report.id, type: report.report_type, title: report.title, period_start: report.period_start, period_end: report.period_end }, data: report.data }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `report-${report.id}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ReportView({ reportId, onSettled }: { reportId: string; onSettled: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const running = (r: Report) => r.status === 'requested' || r.status === 'generating';
  const report = usePoll((signal) => api.get('/analytics/reports/{reportId}', { path: { reportId }, signal }), running, POLL_MS, [reportId]);
  const r = report.data;
  const settled = !!r && !running(r);
  useEffect(() => { if (settled) onSettled(); }, [settled, onSettled]);
  if (report.error) return <ProblemNotice error={report.error} />;
  return (
    <section className="cp-panel" aria-labelledby="cp-report-view">
      <h2 id="cp-report-view">{r?.title ?? t('app.reports.title')}</h2>
      <div role="status" aria-live="polite">{r ? <><StatusTag status={r.status} /> {t(running(r) ? 'app.reports.running' : r.status === 'ready' ? 'app.reports.ready' : 'app.reports.failed')}</> : t('ui.common.loading')}</div>
      {r && <Facts items={[[t('app.reports.type'), t(`app.reportType.${r.report_type}`)], [t('app.reports.period'), <><When value={r.period_start} /> – <When value={r.period_end} /></>], !!r.error && [t('app.publishing.error'), r.error]]} />}
      {r?.status === 'ready' && (
        <div className="cp-row">
          {r.download_url
            ? <a className="thy-link" href={r.download_url} target="_blank" rel="noopener noreferrer">{t('app.reports.download')}</a>
            : <Button onClick={() => download(r)} disabled={!r.data}>{t('app.reports.download')}</Button>}
        </div>
      )}
    </section>
  );
}
