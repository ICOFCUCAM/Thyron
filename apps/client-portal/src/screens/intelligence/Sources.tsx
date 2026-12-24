import { Button, Form, Select, StatusTag, Switch, Table, TextArea, TextField, useCursorPagination, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { AccessNotice, DataCard, Facts, Page, ProblemNotice, useLabel } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { collect, useQuery } from '../../lib/async.js';
import type { CollectionRun, IntelSource } from '../../lib/types.js';
import { RELIABILITY, SOURCE_TYPES } from '../../lib/vocabulary.js';
import { When } from '../shared.js';
import { IntelNav, useAction } from './common.js';

type SourceType = (typeof SOURCE_TYPES)[number];
type Reliability = (typeof RELIABILITY)[number];

/**
 * The workspace's sources (specification 19 §2; ADR-0038): administrators
 * register one, link it once to an approved entry of the national registry
 * of public sources, and switch automated collection on or off with a
 * reason. Analysts and compliance officers read the collection runs.
 */
export function SourcesScreen() {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can, access } = useSession();
  const [registering, setRegistering] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const list = useCursorPagination((cursor) => api.page('/intelligence/sources', { query: { limit: 20, ...(cursor ? { cursor } : {}) } }), []);
  if (!can('listSources')) return <Page title={t('app.intel.sources.title')}><IntelNav /><AccessNotice access={access('listSources')} /></Page>;
  const columns: Column<IntelSource>[] = [
    { key: 'name', header: t('app.intel.sources.name'), rowHeader: true, cell: (s) => (
      <Button variant="ghost" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}>{s.name}</Button>) },
    { key: 'type', header: t('app.intel.sources.type'), cell: (s) => label('sourceType', s.source_type) },
    { key: 'reliability', header: t('app.intel.sources.reliability'), cell: (s) => label('reliability', s.reliability) },
    { key: 'collection', header: t('app.intel.sources.collection'), cell: (s) => t(!s.public_source_id ? 'app.intel.sources.notLinked' : s.collection_enabled ? 'app.intel.sources.collecting' : 'app.intel.sources.off') },
    { key: 'status', header: t('app.common.status'), cell: (s) => <StatusTag status={s.status} /> },
  ];
  const selected = list.items.find((s) => s.id === open) ?? null;
  return (
    <Page title={t('app.intel.sources.title')} intro={t('app.intel.sources.intro')}
      actions={can('registerSource') && !registering ? <Button variant="primary" onClick={() => setRegistering(true)}>{t('app.intel.sources.register')}</Button> : undefined}>
      <IntelNav />
      {registering && <RegisterForm onDone={() => { setRegistering(false); list.reload(); }} />}
      {list.error ? <ProblemNotice error={list.error} /> : (
        <Table caption={t('app.intel.sources.caption')} columns={columns} rows={list.items} rowKey={(s) => s.id} loading={list.loading} pagination={list.pagination} empty={t('app.intel.sources.empty')} />
      )}
      {selected && <SourceDetail source={selected} onChanged={() => list.reload()} />}
    </Page>
  );
}

function SourceDetail({ source, onChanged }: { source: IntelSource; onChanged: () => void }) {
  const { t, fmt } = useI18n();
  const label = useLabel();
  const { api, can } = useSession();
  const toast = useToast();
  const registry = useQuery((signal) => collect(api.paginate('/intelligence/public-sources', { signal })), [], can('setSourceCollector') && !source.public_source_id);
  const runs = useQuery((signal) => api.page('/intelligence/sources/{sourceId}/collection-runs', { path: { sourceId: source.id }, query: { limit: 20 }, signal }), [source.id], can('listCollectionRuns'));
  const [entry, setEntry] = useState('');
  const [enable, setEnable] = useState(!source.collection_enabled);
  const [reason, setReason] = useState('');
  const act = useAction();
  const errors = useFormErrors(act.error, { public_source_id: 'cp-src-entry', reason: 'cp-src-reason' });
  async function save() {
    if (await act.run(async () => {
      await api.put('/intelligence/sources/{sourceId}/collector', { path: { sourceId: source.id }, body: {
        ...(source.public_source_id ? {} : { public_source_id: entry }), enabled: enable, reason: reason.trim() } });
    })) { toast.show({ message: t(enable ? 'app.intel.sources.enabledToast' : 'app.intel.sources.disabledToast'), tone: 'success' }); setReason(''); onChanged(); }
  }
  const runColumns: Column<CollectionRun>[] = [
    { key: 'started', header: t('app.intel.sources.runStarted'), rowHeader: true, cell: (r) => <When value={r.started_at} /> },
    { key: 'outcome', header: t('app.intel.sources.outcome'), cell: (r) => <><StatusTag status={r.outcome} />{r.reason_code ? <> <code dir="ltr">{r.reason_code}</code></> : null}</> },
    { key: 'items', header: t('app.intel.sources.items'), cell: (r) => t('app.intel.sources.itemCounts', { seen: fmt.number(r.items_seen ?? 0), fresh: fmt.number(r.items_new ?? 0) }) },
    { key: 'alerts', header: t('app.intel.sources.alerts'), cell: (r) => fmt.number(r.alerts_raised ?? 0) },
  ];
  return (
    <section className="cp-panel" aria-labelledby="cp-src-detail">
      <h2 id="cp-src-detail">{source.name}</h2>
      <Facts items={[
        [t('app.intel.sources.type'), label('sourceType', source.source_type)],
        [t('app.intel.sources.terms'), source.access_terms],
        [t('app.intel.sources.collection'), t(!source.public_source_id ? 'app.intel.sources.notLinked' : source.collection_enabled ? 'app.intel.sources.collecting' : 'app.intel.sources.off')],
        !!source.collection_enabled_at && [t('app.intel.sources.changedAt'), <When value={source.collection_enabled_at} />],
      ]} />
      {can('getSourceCredibility') && <Credibility sourceId={source.id} />}
      {can('setSourceCollector') && source.status === 'active' && (
        <Form onSubmit={() => void save()} errors={errors} aria-labelledby="cp-src-collector">
          <h3 id="cp-src-collector">{t('app.intel.sources.collector')}</h3>
          {!source.public_source_id && (
            registry.error ? <ProblemNotice error={registry.error} /> : (
              <Select id="cp-src-entry" label={t('app.intel.sources.registryEntry')} hint={t('app.intel.sources.registryHint')} required value={entry}
                placeholder={t('app.intel.sources.chooseEntry')} error={errors.fieldError('public_source_id')} onChange={(e) => setEntry(e.target.value)}
                options={(registry.data ?? []).map((r) => ({ value: r.id, label: `${r.name} · ${r.publisher}` }))} />
            ))}
          <Switch id="cp-src-enabled" label={t('app.intel.sources.collect')} hint={t('app.intel.sources.collectHint')} checked={enable} onChange={setEnable} />
          <TextArea id="cp-src-reason" label={t('ui.confirm.reasonLabel')} required rows={2} value={reason} error={errors.fieldError('reason')} onChange={(e) => setReason(e.target.value)} />
          <Button type="submit" loading={act.busy}>{t('app.intel.sources.saveCollector')}</Button>
        </Form>
      )}
      {can('listCollectionRuns') && (
        <DataCard title={t('app.intel.sources.runs')} headingLevel={3} query={runs} empty={(d) => d.items.length === 0}>
          {(d) => <Table caption={t('app.intel.sources.runs')} columns={runColumns} rows={d.items} rowKey={(r) => r.id} />}
        </DataCard>
      )}
    </section>
  );
}

function RegisterForm({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api, workspaceId } = useSession();
  const toast = useToast();
  const [name, setName] = useState('');
  const [type, setType] = useState<SourceType | ''>('');
  const [terms, setTerms] = useState('');
  const [reliability, setReliability] = useState<Reliability | ''>('');
  const act = useAction();
  const errors = useFormErrors(act.error, { name: 'cp-src-name', source_type: 'cp-src-type', access_terms: 'cp-src-terms', reliability: 'cp-src-rel' });
  async function submit() {
    if (await act.run(async () => {
      await api.post('/intelligence/sources', { body: { workspace_id: workspaceId!, name: name.trim(), source_type: type as SourceType, access_terms: terms.trim(), reliability: reliability as Reliability } });
    })) { toast.show({ message: t('app.intel.sources.registered'), tone: 'success' }); onDone(); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-src-new" className="cp-panel">
      <h2 id="cp-src-new">{t('app.intel.sources.registerTitle')}</h2>
      <TextField id="cp-src-name" label={t('app.intel.sources.name')} required value={name} error={errors.fieldError('name')} onChange={(e) => setName(e.target.value)} />
      <Select id="cp-src-type" label={t('app.intel.sources.type')} required value={type} placeholder={t('app.intel.sources.chooseType')} error={errors.fieldError('source_type')}
        onChange={(e) => setType(e.target.value as SourceType)} options={SOURCE_TYPES.map((s) => ({ value: s, label: label('sourceType', s) }))} />
      <TextArea id="cp-src-terms" label={t('app.intel.sources.terms')} hint={t('app.intel.sources.termsHint')} required rows={2} value={terms} error={errors.fieldError('access_terms')} onChange={(e) => setTerms(e.target.value)} />
      <Select id="cp-src-rel" label={t('app.intel.sources.reliability')} required value={reliability} placeholder={t('app.intel.sources.chooseReliability')} error={errors.fieldError('reliability')}
        onChange={(e) => setReliability(e.target.value as Reliability)} options={RELIABILITY.map((r) => ({ value: r, label: label('reliability', r) }))} />
      <div className="cp-row">
        <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.sources.register')}</Button>
        <Button onClick={onDone} disabled={act.busy}>{t('app.common.cancel')}</Button>
      </div>
    </Form>
  );
}

/**
 * A source's credibility over time (M21): the score from 0 to 100 with the
 * reasons that make it, and an analyst's override with its reason. The
 * computed score is kept beside an override, and every change is recorded.
 */
function Credibility({ sourceId }: { sourceId: string }) {
  const { t, fmt } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const q = useQuery((signal) => api.get('/intelligence/sources/{sourceId}/credibility', { path: { sourceId }, signal }), [sourceId, nonce]);
  const [score, setScore] = useState('');
  const [reason, setReason] = useState('');
  const act = useAction();
  const errors = useFormErrors(act.error, { score: 'cp-cred-score', reason: 'cp-cred-reason' });
  async function override(clear: boolean) {
    if (await act.run(async () => {
      await api.post('/intelligence/sources/{sourceId}/credibility-override', { path: { sourceId }, body: { score: clear ? null : Number(score), reason: reason.trim() } });
    })) { toast.show({ message: t(clear ? 'app.intel.credibility.cleared' : 'app.intel.credibility.overridden'), tone: 'success' }); setScore(''); setReason(''); setNonce((n) => n + 1); }
  }
  return (
    <DataCard title={t('app.intel.credibility.title')} headingLevel={3} query={q}>
      {(c) => (
        <div className="cp-stack">
          <Facts items={[
            [t('app.intel.credibility.score'), c.score === null || c.score === undefined ? t('app.intel.credibility.notScored')
              : t('app.intel.credibility.scoreValue', { score: fmt.number(c.score) })],
            [t('app.intel.credibility.method'), c.method ? t(`app.intel.credibility.method.${c.method}`) : '—'],
            c.method === 'override' && [t('app.intel.credibility.computed'), c.computed_score === null || c.computed_score === undefined ? '—' : fmt.number(c.computed_score)],
            !!c.reason && [t('app.common.reason'), c.reason],
            !!c.scored_at && [t('app.intel.credibility.scoredAt'), <When value={c.scored_at} />],
          ]} />
          {(c.reasons ?? []).length > 0 && (
            <ul className="cp-list" aria-label={t('app.intel.credibility.reasons')}>
              {(c.reasons as { code: string; value: string | number | null; effect: number }[]).map((r) => (
                <li key={r.code}>{t(`app.intel.credibility.reason.${r.code}`, { value: r.value ?? '—', effect: r.effect })}</li>
              ))}
            </ul>
          )}
          {can('overrideSourceCredibility') && (
            <Form onSubmit={() => void override(false)} errors={errors} aria-labelledby="cp-cred-override">
              <h4 id="cp-cred-override">{t('app.intel.credibility.override')}</h4>
              <TextField id="cp-cred-score" label={t('app.intel.credibility.score')} type="number" min={0} max={100} required value={score}
                error={errors.fieldError('score')} onChange={(e) => setScore(e.target.value)} />
              <TextArea id="cp-cred-reason" label={t('app.common.reason')} required rows={2} value={reason} error={errors.fieldError('reason')} onChange={(e) => setReason(e.target.value)} />
              <div className="cp-row">
                <Button type="submit" loading={act.busy}>{t('app.intel.credibility.override')}</Button>
                {c.method === 'override' && <Button variant="secondary" loading={act.busy} onClick={() => void override(true)}>{t('app.intel.credibility.clear')}</Button>}
              </div>
            </Form>
          )}
        </div>
      )}
    </DataCard>
  );
}
