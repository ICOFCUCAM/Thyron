import { Button, useI18n } from '@thyron/ui';
import { AccessNotice, DataCard } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { collect, useQuery } from '../../lib/async.js';
import { listOf } from '../../lib/list.js';
import type { ItemContext } from '../ContentDetail.js';
import { JobList, PublishForm, useAccounts } from '../publishing-parts.js';
import { PlatformResults } from './PlatformResults.js';

/** How many jobs are read to find this item's: the API has no filter by item yet (README, gap G-4). */
const JOB_SCAN_LIMIT = 500;

/** Publishing of this item: the form for the approved version, and the item's jobs. */
export function PublishTab({ ctx }: { ctx: ItemContext }) {
  const { t, fmt } = useI18n();
  const { api, can, access } = useSession();
  const { item } = ctx;
  const versionIds = new Set(ctx.versions.map((v) => v.id));
  const accounts = useAccounts();
  const approvals = useQuery(async (signal) => listOf(await api.get('/content/{contentId}/approvals', { path: { contentId: item.id }, signal })), [item.id, ctx.revision]);
  const jobs = useQuery(async (signal) => (await collect(api.paginate('/publishing/jobs', { query: { limit: 100 }, signal }), JOB_SCAN_LIMIT))
    .filter((j) => versionIds.has(j.version_id)).sort((a, b) => b.created_at.localeCompare(a.created_at)), [item.id, ctx.revision], can('listPublishingJobs'));

  const current = item.current_version;
  const approval = current ? (approvals.data ?? []).find((a) => a.version_id === current.id && a.decision === 'approved') : undefined;
  const publishable = item.status === 'approved' || item.status === 'published';
  const versionNo = (id: string) => ctx.versions.find((v) => v.id === id)?.version_number;

  return (
    <div className="cp-stack">
      {can('createPublishingJobs') ? (
        publishable && approval ? <PublishForm item={item} approvalId={approval.id} onQueued={ctx.refresh} />
          : <p className="cp-muted">{t('app.publishing.needsApproval')}</p>
      ) : <AccessNotice access={access('createPublishingJobs')} />}
      {can('listPlatformResults') && <PlatformResults ctx={ctx} />}
      {can('listPublishingJobs') && (
        <DataCard title={t('app.publishing.itemJobs')} query={jobs} actions={<Button size="small" onClick={ctx.refresh}>{t('app.common.refresh')}</Button>}>
          {(list) => <JobList jobs={list} accounts={accounts.data} onChanged={ctx.refresh}
            describe={(j) => t('app.publishing.ofVersion', { version: fmt.number(versionNo(j.version_id) ?? 0) })} />}
        </DataCard>
      )}
    </div>
  );
}
