import { Badge, Button, Table, useCursorPagination, useI18n, type Column } from '@thyron/ui';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { AccessNotice, DataCard, Facts, Page, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { Observation } from '../../lib/types.js';
import { When } from '../shared.js';
import { IntelNav, useAction } from './common.js';

/**
 * Observations (specification 19 §2 controls): counts by day, language and
 * credibility for everyone who oversees collection; the list of items for
 * analysts, investigators and compliance officers, where the summary of an
 * item holding personal data is withheld; reading one item in full is a
 * deliberate, audited drill-down.
 */
export function ObservationsScreen() {
  const { t } = useI18n();
  const { can, access } = useSession();
  const [params] = useSearchParams();
  const task = params.get('task') ?? '';
  if (!can('getObservationSummary')) return <Page title={t('app.intel.obs.title')}><IntelNav /><AccessNotice access={access('getObservationSummary')} /></Page>;
  return (
    <Page title={t('app.intel.obs.title')} intro={t('app.intel.obs.intro')}>
      <IntelNav />
      <ObservationSummary task={task} />
      {can('listObservations') && <ObservationList task={task} />}
    </Page>
  );
}

export function ObservationSummary({ task, headingLevel = 2 }: { task?: string; headingLevel?: 2 | 3 }) {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const summary = useQuery((signal) => api.get('/intelligence/observations/summary', { query: task ? { collection_task_id: task } : {}, signal }), [task]);
  return (
    <DataCard title={t('app.intel.obs.summary')} headingLevel={headingLevel} query={summary} empty={(d) => d.total === 0}>
      {(d) => (
        <div className="cp-stack">
          <Facts items={[
            [t('app.intel.obs.total'), fmt.number(d.total)],
            [t('app.intel.obs.withPersonal'), fmt.number(d.with_personal_data)],
            [t('app.intel.obs.byLanguage'), Object.entries(d.by_language).map(([k, v]) => `${k}: ${fmt.number(v)}`).join(' · ')],
            [t('app.intel.obs.byCredibility'), Object.entries(d.by_credibility).map(([k, v]) => `${k}: ${fmt.number(v)}`).join(' · ')],
          ]} />
          <Table caption={t('app.intel.obs.byDay')} columns={[
            { key: 'day', header: t('app.intel.obs.day'), rowHeader: true, cell: (r) => r.day },
            { key: 'count', header: t('app.intel.obs.count'), cell: (r) => fmt.number(r.count) },
          ]} rows={d.by_day} rowKey={(r) => r.day} />
        </div>
      )}
    </DataCard>
  );
}

function ObservationList({ task }: { task: string }) {
  const { t, fmt } = useI18n();
  const { api, can } = useSession();
  const [open, setOpen] = useState<Observation | null>(null);
  const act = useAction();
  const list = useCursorPagination((cursor) => api.page('/intelligence/observations', { query: { limit: 20, ...(cursor ? { cursor } : {}), ...(task ? { collection_task_id: task } : {}) } }), [task]);
  async function read(o: Observation) {
    await act.run(async () => { setOpen(await api.get('/intelligence/observations/{observationId}', { path: { observationId: o.id } })); });
  }
  const columns: Column<Observation>[] = [
    { key: 'observed', header: t('app.intel.obs.observed'), rowHeader: true, cell: (o) => <When value={o.observed_at} /> },
    { key: 'source', header: t('app.intel.obs.source'), cell: (o) => o.source_name },
    { key: 'language', header: t('app.intel.obs.language'), cell: (o) => o.language ?? '' },
    { key: 'credibility', header: t('app.intel.obs.credibility'), cell: (o) => (o.credibility == null ? '' : fmt.number(o.credibility)) },
    { key: 'summary', header: t('app.intel.obs.summaryCol'), cell: (o) => (o.contains_personal_data
      ? <Badge tone="warning">{t('app.intel.obs.personalWithheld')}</Badge> : o.summary ?? '') },
    ...(can('getObservation') ? [{ key: 'read', header: t('app.common.actions'), cell: (o: Observation) => (
      <Button size="small" variant="secondary" loading={act.busy} onClick={() => void read(o)}>{t('app.intel.obs.read')}</Button>) }] : []),
  ];
  return (
    <section className="cp-stack" aria-labelledby="cp-obs-list">
      <h2 id="cp-obs-list">{t('app.intel.obs.items')}</h2>
      {can('getObservation') && <p className="cp-muted">{t('app.intel.obs.auditedHint')}</p>}
      {act.error !== null && <ProblemNotice error={act.error} />}
      {list.error ? <ProblemNotice error={list.error} /> : (
        <Table caption={t('app.intel.obs.items')} columns={columns} rows={list.items} rowKey={(o) => o.id} loading={list.loading} pagination={list.pagination} empty={t('app.intel.obs.empty')} />
      )}
      {open && (
        <section className="cp-panel" aria-labelledby="cp-obs-one">
          <h3 id="cp-obs-one">{t('app.intel.obs.item')}</h3>
          <Facts items={[
            [t('app.intel.obs.observed'), <When value={open.observed_at} />],
            [t('app.intel.obs.source'), open.source_name],
            [t('app.intel.obs.summaryCol'), open.summary ?? ''],
            !!open.content_sha256 && [t('app.intel.obs.fingerprint'), <code dir="ltr">{open.content_sha256}</code>],
            [t('app.intel.obs.retention'), open.retention_until],
          ]} />
          <Button onClick={() => setOpen(null)}>{t('app.intel.obs.closeItem')}</Button>
        </section>
      )}
    </section>
  );
}
