import { Card, EmptyState, Select, Table, useI18n, type Column } from '@thyron/ui';
import { useState } from 'react';
import { AcrossNotes, Loading, Notice } from '../app/components.js';
import { useSession } from '../app/Session.js';
import { Page } from '../app/Shell.js';
import type { AnalyticsOverview, Period, Workspace } from '../app/types.js';
import { perWorkspace } from '../lib/collect.js';
import { useAsync } from '../lib/useAsync.js';

const PERIODS: Period[] = ['last_7_days', 'last_30_days', 'last_90_days'];

/** Analytics across workspaces (ADR-0032): the overview of each workspace the caller's roles may read, side by side. */
export function AnalyticsPage() {
  const { t, fmt } = useI18n();
  const s = useSession();
  const [period, setPeriod] = useState<Period>('last_30_days');
  const permitted = s.workspacesFor('getAnalyticsOverview');
  const scope = s.workspaceId ? s.workspaces.filter((w) => w.id === s.workspaceId) : s.workspaces;
  const data = useAsync(async () => perWorkspace(permitted, (w) => s.api.get('/analytics/overview', { query: { period }, workspaceId: w.id })),
    [s.api, period, permitted.map((w) => w.id).join()]);

  type Row = { workspace: Workspace; overview: AnalyticsOverview };
  const rows: Row[] = (data.data ?? []).filter((r) => r.value).map((r) => ({ workspace: r.workspace, overview: r.value! }));
  const failures = (data.data ?? []).filter((r) => r.error).map((r) => ({ workspace: r.workspace, error: r.error }));
  const num = (v: number | null | undefined) => (v === null || v === undefined ? <span className="app-muted">{t('app.analytics.noData')}</span> : fmt.number(v));
  const columns: Column<Row>[] = [
    { key: 'ws', header: t('app.analytics.workspace'), rowHeader: true, cell: (r) => r.workspace.name },
    { key: 'pub', header: t('app.analytics.publications'), align: 'end', cell: (r) => num(r.overview.publications) },
    { key: 'acc', header: t('app.analytics.accountsConnected'), align: 'end', cell: (r) => num(r.overview.accounts_connected) },
    { key: 'pending', header: t('app.analytics.pendingApprovals'), align: 'end', cell: (r) => num(r.overview.pending_approvals) },
    { key: 'failed', header: t('app.analytics.failedJobs'), align: 'end', cell: (r) => num(r.overview.failed_jobs) },
    { key: 'imp', header: t('app.analytics.impressions'), align: 'end', cell: (r) => num(r.overview.impressions) },
    { key: 'eng', header: t('app.analytics.engagements'), align: 'end', cell: (r) => num(r.overview.engagements) },
    { key: 'upd', header: t('app.analytics.updated'), cell: (r) => fmt.dateTime(r.overview.last_updated) },
  ];
  const total = (k: 'publications' | 'failed_jobs' | 'accounts_connected') => rows.reduce((n, r) => n + (r.overview[k] ?? 0), 0);

  return (
    <Page title={t('app.analytics.title')} description={t('app.analytics.description')}>
      <div className="app-toolbar">
        <Select id="an-period" label={t('app.analytics.period')} value={period} onChange={(e) => setPeriod(e.target.value as Period)}
          options={PERIODS.map((p) => ({ value: p, label: t(`app.period.${p}`) }))} />
      </div>
      {permitted.length === 0 ? <Notice>{t('app.analytics.notPermitted')}</Notice> : (
        <Card title={t('app.analytics.overview')}>
          {data.loading ? <Loading /> : (
            <>
              {rows.length > 1 && (
                <ul className="app-stats" aria-label={t('app.analytics.totals')}>
                  <li className="app-stat"><span className="app-stat__value">{fmt.number(total('publications'))}</span> <span className="app-stat__label">{t('app.analytics.publications')}</span></li>
                  <li className="app-stat"><span className="app-stat__value">{fmt.number(total('accounts_connected'))}</span> <span className="app-stat__label">{t('app.analytics.accountsConnected')}</span></li>
                  <li className="app-stat"><span className="app-stat__value">{fmt.number(total('failed_jobs'))}</span> <span className="app-stat__label">{t('app.analytics.failedJobs')}</span></li>
                </ul>
              )}
              <Table caption={t('app.analytics.caption', { period: t(`app.period.${period}`) })} columns={columns} rows={rows} rowKey={(r) => r.workspace.id}
                empty={<EmptyState title={t('app.analytics.none')} headingLevel={3} />} />
              <AcrossNotes result={{ failures, notPermitted: scope.filter((w) => !permitted.some((p) => p.id === w.id)), truncated: false }} />
            </>
          )}
        </Card>
      )}
    </Page>
  );
}
