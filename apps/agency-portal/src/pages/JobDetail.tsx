import { Breadcrumbs, Card, EmptyState, StatusTag, Table, useI18n, type Column } from '@thyron/ui';
import { useParams } from 'react-router';
import { DefinitionList, Loading, Notice, SectionProblem } from '../app/components.js';
import { useSession } from '../app/Session.js';
import { Page } from '../app/Shell.js';
import type { PublishingJob, SocialAccount } from '../app/types.js';
import { allows } from '../lib/roles.js';
import { useAsync } from '../lib/useAsync.js';

type Attempt = NonNullable<PublishingJob['attempts']>[number];

/** A calendar item's publishing detail: schedule, attempts, reconciliation and the platform's receipt. */
export function JobDetailPage() {
  const { workspaceId = '', jobId = '' } = useParams();
  const { t, fmt } = useI18n();
  const s = useSession();
  const roles = s.rolesIn(workspaceId);
  const job = useAsync<PublishingJob | null>(async () => (allows('getPublishingJob', roles) ? s.api.get('/publishing/jobs/{jobId}', { path: { jobId }, workspaceId }) : null), [s.api, jobId, workspaceId]);
  const account = useAsync<SocialAccount | null>(async () => (job.data && allows('getAccount', roles)
    ? s.api.get('/accounts/{accountId}', { path: { accountId: job.data.account_id }, workspaceId }) : null), [s.api, job.data, workspaceId]);
  const title = t('app.job.title');
  const attemptColumns: Column<Attempt>[] = [
    { key: 'no', header: t('app.job.attempt'), rowHeader: true, align: 'end', cell: (a) => fmt.number(a.attempt_no) },
    { key: 'started', header: t('app.job.started'), cell: (a) => fmt.dateTime(a.started_at, 'medium', 'medium') },
    { key: 'finished', header: t('app.job.finished'), cell: (a) => (a.finished_at ? fmt.dateTime(a.finished_at, 'medium', 'medium') : '—') },
    { key: 'outcome', header: t('app.job.outcome'), cell: (a) => (a.outcome ? <StatusTag status={a.outcome === 'succeeded' ? 'completed' : a.outcome} /> : '—') },
    { key: 'error', header: t('app.job.error'), cell: (a) => (a.error_code ? <code dir="ltr">{a.error_code}</code> : a.error ?? '—') },
  ];
  return (
    <Page title={title}>
      <Breadcrumbs items={[{ label: t('app.nav.calendar'), href: '/calendar' }, { label: title }]} />
      {job.loading ? <Loading /> : job.error ? <SectionProblem error={job.error} onRetry={job.reload} /> : job.data === null ? <Notice>{t('app.job.notPermitted')}</Notice> : (() => {
        const j = job.data!;
        return (
          <div className="app-grid">
            <Card title={t('app.job.overview')}>
              <DefinitionList items={[
                [t('app.job.status'), <StatusTag status={j.status} />],
                [t('app.job.workspace'), s.workspaceName(j.workspace_id)],
                [t('app.job.account'), account.data?.account_name ?? <code dir="ltr">{j.account_id}</code>],
                [t('app.job.scheduled'), j.scheduled_at ? fmt.dateTime(j.scheduled_at, 'full', 'short') : t('app.calendar.notScheduled')],
                [t('app.job.queued'), fmt.dateTime(j.created_at)],
                [t('app.job.attempts'), fmt.number(j.attempts_made)],
                [t('app.job.nextAttempt'), j.next_attempt_at ? fmt.dateTime(j.next_attempt_at) : '—'],
                [t('app.job.lastError'), j.last_error ?? '—'],
                [t('app.job.version'), <code dir="ltr">{j.version_id}</code>],
                [t('app.job.approval'), <code dir="ltr">{j.approval_id}</code>],
                ...(j.cancelled_at ? [[t('app.job.cancelled'), fmt.dateTime(j.cancelled_at)] as [string, string]] : []),
              ]} />
            </Card>
            <Card title={t('app.job.receipt')}>
              {j.receipt ? (
                <DefinitionList items={[
                  [t('app.job.published'), fmt.dateTime(j.receipt.published_at)],
                  [t('app.job.externalPost'), <code dir="ltr">{j.receipt.external_post_id}</code>],
                  [t('app.job.link'), j.receipt.external_url ? <a className="thy-link" href={j.receipt.external_url} target="_blank" rel="noreferrer noopener">{t('app.job.openPost')}</a> : '—'],
                  [t('app.job.takedown'), <StatusTag status={j.receipt.takedown_status} />],
                ]} />
              ) : <p>{t('app.job.noReceipt')}</p>}
            </Card>
            <Card title={t('app.job.attemptsTitle')}>
              <Table caption={t('app.job.attemptsCaption')} columns={attemptColumns} rows={j.attempts ?? []} rowKey={(a) => String(a.attempt_no)}
                empty={<EmptyState title={t('app.job.noAttempts')} headingLevel={3} />} />
              {(j.reconciliations ?? []).length > 0 && (
                <ul className="app-list" aria-label={t('app.job.reconciliations')}>
                  {j.reconciliations!.map((r) => <li key={`${r.attempt_no}-${r.checked_at}`}>{t('app.job.reconciliation', { attempt: fmt.number(r.attempt_no), result: t(`app.reconciliation.${r.result}`), when: fmt.dateTime(r.checked_at) })}</li>)}
                </ul>
              )}
            </Card>
          </div>
        );
      })()}
    </Page>
  );
}
