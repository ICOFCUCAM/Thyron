import { Badge, Button, Form, Table, TextField, useCursorPagination, useFormErrors, useI18n, useToast, WorldMap, type Column } from '@thyron/ui';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { AccessNotice, DataCard, Facts, Page, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { Observation } from '../../lib/types.js';
import { When } from '../shared.js';
import { IntelNav, useAction } from './common.js';
import { StoredIn } from '../trust/explain.js';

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
      {can('listObservationPlaces') && <ObservationPlaces />}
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
            [t('app.trust.residency.storedIn'), <StoredIn type="observation" id={open.id} />],
          ]} />
          <Enrichment observation={open} />
          <Button onClick={() => setOpen(null)}>{t('app.intel.obs.closeItem')}</Button>
        </section>
      )}
    </section>
  );
}

/**
 * Observations by place (M21): the places the enrichment worker found,
 * by ISO 3166-1 country, on the map and in its table. Aggregates only;
 * people are never placed.
 */
function ObservationPlaces() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const places = useQuery((signal) => api.get('/intelligence/observation-places', { signal }), []);
  const byCountry = new Map<string, number>();
  for (const p of places.data ?? []) byCountry.set(p.country_code, (byCountry.get(p.country_code) ?? 0) + p.observations);
  return (
    <WorldMap title={t('app.intel.obs.places')} description={t('app.intel.obs.placesHelp')} valueLabel={t('app.intel.obs.placesValue')}
      loading={places.loading && !places.data} error={places.error} onRetry={places.reload} emptyTitle={t('app.intel.obs.placesEmpty')}
      regions={[...byCountry].map(([code, value]) => ({ code, value }))} formatValue={(v) => fmt.number(v)} tableCaption={t('app.intel.obs.places')} />
  );
}

/**
 * What enrichment found in one item (M21): the people, organisations and
 * places it names (people are personal data, shown to analysts and case
 * investigators only, and the read is audited), its near duplicates, and
 * machine translations, which are off unless the tenant switched them on
 * and are always marked as machine-made beside the untouched original.
 */
function Enrichment({ observation }: { observation: { id: string; language?: string | null } }) {
  const { t, locale } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const entities = useQuery((signal) => api.get('/intelligence/observations/{observationId}/entities', { path: { observationId: observation.id }, signal }), [observation.id], can('listObservationEntities'));
  const dups = useQuery((signal) => api.get('/intelligence/observations/{observationId}/duplicates', { path: { observationId: observation.id }, signal }), [observation.id], can('getObservationDuplicates'));
  const translations = useQuery((signal) => api.get('/intelligence/observations/{observationId}/translations', { path: { observationId: observation.id }, signal }), [observation.id, nonce], can('listObservationTranslations'));
  const [target, setTarget] = useState(locale.language);
  const act = useAction();
  const errors = useFormErrors(act.error, { target_language: 'cp-obs-target' });
  async function translate() {
    if (await act.run(async () => {
      await api.post('/intelligence/observations/{observationId}/translations', { path: { observationId: observation.id }, body: { target_language: target.trim() } });
    })) { toast.show({ message: t('app.intel.obs.translationAsked'), tone: 'success' }); setNonce((n) => n + 1); }
  }
  return (
    <div className="cp-stack">
      {can('listObservationEntities') && (
        <DataCard title={t('app.intel.obs.entities')} headingLevel={4} query={entities} empty={(d) => d.length === 0}>
          {(d) => (
            <Table caption={t('app.intel.obs.entities')} rows={d} rowKey={(e) => e.id} columns={[
              { key: 'value', header: t('app.intel.obs.entity'), rowHeader: true, cell: (e) => e.value },
              { key: 'type', header: t('app.intel.obs.entityType'), cell: (e) => t(`app.intel.obs.entityKind.${e.entity_type}`) },
              { key: 'place', header: t('app.intel.obs.country'), cell: (e) => (e.country_code ? <code dir="ltr">{e.jurisdiction_code ?? e.country_code}</code> : '') },
              { key: 'flags', header: t('app.intel.obs.found'), cell: (e) => <>
                {e.personal_data && <Badge tone="warning">{t('app.intel.obs.personalData')}</Badge>} {t(`app.intel.obs.method.${e.method}`)}
              </> },
            ]} />
          )}
        </DataCard>
      )}
      {can('getObservationDuplicates') && (
        <DataCard title={t('app.intel.obs.duplicates')} headingLevel={4} query={dups}>
          {(d) => (
            <div className="cp-stack">
              <p>{d.duplicate_of ? t('app.intel.obs.copyOf', { bits: d.distance ?? 0 }) : t('app.intel.obs.original')}</p>
              {(d.terms ?? []).length > 0 && <p className="cp-muted">{t('app.intel.obs.terms', { terms: (d.terms ?? []).join(' · ') })}</p>}
              {d.duplicates.length > 0 && (
                <Table caption={t('app.intel.obs.copies')} rows={d.duplicates} rowKey={(x) => x.observation_id} columns={[
                  { key: 'source', header: t('app.intel.obs.source'), rowHeader: true, cell: (x) => x.source_name },
                  { key: 'when', header: t('app.intel.obs.observed'), cell: (x) => <When value={x.observed_at} /> },
                ]} />
              )}
            </div>
          )}
        </DataCard>
      )}
      {can('listObservationTranslations') && (
        <DataCard title={t('app.intel.obs.translations')} headingLevel={4} query={translations}>
          {(d) => (
            <div className="cp-stack">
              {d.map((x) => (
                <figure key={x.id} className="cp-panel" lang={x.target_language}>
                  <figcaption><Badge tone="info">{t('app.intel.obs.machineTranslation')}</Badge> <code dir="ltr">{x.target_language}</code>{' '}
                    {x.status === 'done' ? t('app.intel.obs.translatedBy', { provider: x.provider ?? '', region: x.region ?? '' })
                      : x.status === 'failed' ? t('app.intel.obs.translationFailed', { reason: x.failure ?? '' }) : t('app.intel.obs.translationWaiting')}</figcaption>
                  {x.text && <blockquote>{x.text}</blockquote>}
                </figure>
              ))}
              {d.length === 0 && <p className="cp-muted">{t('app.intel.obs.noTranslations')}</p>}
              {can('requestObservationTranslation') && (
                <Form onSubmit={() => void translate()} errors={errors} aria-label={t('app.intel.obs.translate')}>
                  <TextField id="cp-obs-target" label={t('app.intel.obs.targetLanguage')} hint={t('app.intel.obs.translateHint')} required dir="ltr" value={target}
                    error={errors.fieldError('target_language')} onChange={(e) => setTarget(e.target.value)} />
                  <Button type="submit" loading={act.busy}>{t('app.intel.obs.translate')}</Button>
                  {act.error !== null && !errors.summary.length && <ProblemNotice error={act.error} />}
                </Form>
              )}
            </div>
          )}
        </DataCard>
      )}
    </div>
  );
}
