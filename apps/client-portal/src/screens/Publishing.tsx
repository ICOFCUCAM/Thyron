import { Button, Select, useCursorPagination, useI18n } from '@thyron/ui';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { AccessNotice, Page, ProblemNotice } from '../app/components.js';
import { useSession } from '../app/session.js';
import { filterFrom } from '../lib/list.js';
import { JOB_STATUSES } from '../lib/vocabulary.js';
import { JobList, useAccounts } from './publishing-parts.js';

type JobStatus = (typeof JOB_STATUSES)[number];

/** Publishing: every job of the workspace with its status, attempts, receipts and links (GET /publishing/jobs). Publishing itself starts from an approved item. */
export function PublishingScreen() {
  const { t } = useI18n();
  const { api, can, access } = useSession();
  const [params] = useSearchParams();
  const [status, setStatus] = useState<JobStatus | ''>(() => filterFrom(params, 'status', JOB_STATUSES, ''));
  const accounts = useAccounts();
  const jobs = useCursorPagination((cursor) => api.page('/publishing/jobs', { query: { limit: 20, ...(cursor ? { cursor } : {}), ...(status ? { status } : {}) } }), [status]);
  if (!can('listPublishingJobs')) return <Page title={t('app.publishing.title')}><AccessNotice access={access('listPublishingJobs')} /></Page>;
  const p = jobs.pagination;
  return (
    <Page title={t('app.publishing.title')} intro={t('app.publishing.intro')} actions={<Button size="small" onClick={jobs.reload}>{t('app.common.refresh')}</Button>}>
      <div className="cp-filters">
        <Select label={t('app.common.status')} value={status} onChange={(e) => setStatus(e.target.value as JobStatus | '')}
          options={[{ value: '', label: t('app.common.all') }, ...JOB_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))]} />
      </div>
      {jobs.error ? <ProblemNotice error={jobs.error} /> : (
        <div aria-busy={jobs.loading || undefined}>
          <JobList jobs={jobs.items} accounts={accounts.data} onChanged={jobs.reload} />
          {(p.hasNext || p.hasPrevious) && (
            <nav className="thy-pagination" aria-label={t('ui.pagination.label')}>
              <Button size="small" onClick={p.onPrevious} disabled={!p.hasPrevious}>{t('ui.pagination.previous')}</Button>
              <Button size="small" onClick={p.onNext} disabled={!p.hasNext}>{t('ui.pagination.next')}</Button>
            </nav>
          )}
        </div>
      )}
    </Page>
  );
}
