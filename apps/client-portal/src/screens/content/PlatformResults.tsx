import { Button, StatusTag, Table, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { DataCard, ProblemNotice, useLabel } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import { listOf } from '../../lib/list.js';
import type { ItemContext } from '../ContentDetail.js';
import { When } from '../shared.js';

type Result = { job_id: string; platform_code: string; display_name?: string | null; version_number?: number; job_status: string; takedown_status?: string | null;
  external_url?: string | null; published_at?: string | null; last_error?: string | null; takedown_error?: string | null };

/** Where the item stands at each platform (review item 169): every job with its post, and the post's takedown after a withdrawal or a correction. */
export function PlatformResults({ ctx }: { ctx: ItemContext }) {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const label = useLabel();
  const results = useQuery(async (signal) => listOf(await api.get('/content/{contentId}/platform-results', { path: { contentId: ctx.item.id }, signal })), [ctx.item.id, ctx.revision]);
  const columns: Column<Result>[] = [
    { key: 'platform', header: t('app.results.platform'), rowHeader: true, cell: (r) => `${label('platform', r.platform_code)}${r.display_name ? ` · ${r.display_name}` : ''}` },
    { key: 'version', header: t('app.content.version'), cell: (r) => fmt.number(r.version_number ?? 0) },
    { key: 'job', header: t('app.results.publication'), cell: (r) => <StatusTag status={r.job_status} /> },
    { key: 'post', header: t('app.results.post'), cell: (r) => (r.external_url ? <a className="thy-link" href={r.external_url} rel="noopener noreferrer" target="_blank">{t('app.results.open')}</a> : <When value={r.published_at} />) },
    { key: 'takedown', header: t('app.results.takedown'), cell: (r) => (r.takedown_status ? <StatusTag status={r.takedown_status} /> : t('app.common.none')) },
    { key: 'error', header: t('app.results.problem'), cell: (r) => r.takedown_error ?? r.last_error ?? '' },
  ];
  return (
    <DataCard title={t('app.results.title')} query={results} empty={(d) => d.length === 0}>
      {(d) => <Table caption={t('app.results.caption')} columns={columns} rows={d as Result[]} rowKey={(r) => r.job_id} />}
    </DataCard>
  );
}

/** Publishes an approved correction to every platform where the item was, in one action, with a result per platform. */
export function RepublishCorrection({ ctx, correctionId }: { ctx: ItemContext; correctionId: string }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [results, setResults] = useState<{ account_id: string; job: string; error?: string }[] | null>(null);
  async function go() {
    setBusy(true); setError(null);
    try {
      const r = await api.post('/content/{contentId}/corrections/{correctionId}/republish', { path: { contentId: ctx.item.id, correctionId }, body: {} });
      setResults(r.results as typeof results);
      toast.show({ message: t('app.results.republished', { count: r.results.filter((x) => x.job === 'queued' || x.job === 'existing').length }), tone: 'success' });
      ctx.refresh();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <div className="cp-stack">
      <Button variant="primary" loading={busy} onClick={() => void go()}>{t('app.results.republish')}</Button>
      <p className="cp-muted">{t('app.results.republishIntro')}</p>
      {error !== null && <ProblemNotice error={error} />}
      {results && (
        <ul className="cp-list" aria-label={t('app.results.perPlatform')}>
          {results.map((r) => <li key={r.account_id}><StatusTag status={r.job === 'refused' ? 'failed' : 'queued'} /> {t(`app.results.job.${r.job}`)} {r.error ? <span className="cp-muted">{r.error}</span> : null}</li>)}
        </ul>
      )}
    </div>
  );
}
