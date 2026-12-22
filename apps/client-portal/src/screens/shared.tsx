import { StatusTag, useI18n } from '@thyron/ui';
import type { ContentAsset, PublishingJob } from '../lib/types.js';
import { AppLink, useLabel } from '../app/components.js';
import { useSession } from '../app/session.js';
import { useQuery } from '../lib/async.js';

/** The title of an item (its current version's), or a placeholder for an untitled one. */
export function ContentTitle({ item, link = true }: { item: ContentAsset; link?: boolean }) {
  const { t } = useI18n();
  const title = item.current_version?.title?.trim() || t('app.content.untitled');
  return link ? <AppLink to={`/content/${item.id}`}>{title}</AppLink> : <>{title}</>;
}

/** A content item named by its id only (analytics rows): its title when it can be read, else the start of its id. */
export function ContentRef({ id }: { id: string }) {
  const { api, can } = useSession();
  const item = useQuery((signal) => api.get('/content/{contentId}', { path: { contentId: id }, signal }), [id], can('getContent'));
  return item.data ? <ContentTitle item={item.data} /> : <AppLink to={`/content/${id}`}><span className="cp-id">{id.slice(0, 8)}</span></AppLink>;
}

export function ContentTypeLabel({ type }: { type: string }) {
  const label = useLabel();
  return <>{label('contentType', type)}</>;
}

/** When a date-time is present, formatted in the session's time zone; else a dash for "not yet". */
export function When({ value, style = 'medium' }: { value: string | null | undefined; style?: 'short' | 'medium' | 'long' }) {
  const { fmt, t } = useI18n();
  if (!value) return <span className="cp-muted">{t('app.common.none')}</span>;
  return <time dateTime={value}>{fmt.dateTime(value, style, 'short')}</time>;
}

/** What went wrong with a publishing job, in words: failed (nothing published) or ambiguous (maybe published, being checked). */
export function JobExplanation({ job }: { job: PublishingJob }) {
  const { t } = useI18n();
  if (job.status === 'failed') return <p className="cp-explain">{t('app.publishing.explainFailed')}{job.last_error ? ` ${t('app.publishing.platformSaid', { detail: job.last_error })}` : ''}</p>;
  if (job.status === 'ambiguous') return <p className="cp-explain">{t('app.publishing.explainAmbiguous')}</p>;
  if (job.status === 'queued' && job.next_attempt_at && job.attempts_made > 0) return <p className="cp-explain">{t('app.publishing.explainRetry')}</p>;
  return null;
}

export function JobStatus({ job }: { job: PublishingJob }) {
  return <StatusTag status={job.status} />;
}

/** A number the platform may not report: null is "not reported", never zero. */
export function Metric({ value }: { value: number | null | undefined }) {
  const { fmt, t } = useI18n();
  if (value === null || value === undefined) return <span className="cp-muted">{t('app.analytics.notReported')}</span>;
  return <>{fmt.number(value)}</>;
}
