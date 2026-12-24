import { Badge, Button, Checkbox, ConfirmAction, Form, RadioGroup, Select, Table, TextArea, TextField, useCursorPagination, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { isApiError } from '@thyron/web-core';
import { useState } from 'react';
import { useParams } from 'react-router';
import { AccessNotice, AppLink, Facts, Loading, Page, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { collect, useQuery } from '../../lib/async.js';
import type { CoordinationSignal, NarrativeCluster } from '../../lib/types.js';
import { NotFoundScreenBody } from '../NotFound.js';
import { When } from '../shared.js';
import { IntelNav, useAction } from './common.js';

const STATUSES = ['proposed', 'confirmed', 'rejected', 'merged'] as const;
type Status = (typeof STATUSES)[number];

/**
 * Narratives (M21): observations the worker grouped because they share
 * their words, each explained by those shared terms and its sources.
 * Analysts and case investigators confirm, rename, reject, merge or split a
 * cluster; every change is kept in its history and audited. Below, where a
 * tenant has switched it on and the country's law permits it, the signals
 * of coordinated activity between sources (never about private people).
 */
export function NarrativesScreen() {
  const { t } = useI18n();
  const { api, can, access } = useSession();
  const [status, setStatus] = useState<Status | ''>('proposed');
  const list = useCursorPagination((cursor) => api.page('/intelligence/narratives', { query: { limit: 20, ...(cursor ? { cursor } : {}), ...(status ? { status } : {}) } }), [status]);
  if (!can('listNarratives')) return <Page title={t('app.intel.narratives.title')}><IntelNav /><AccessNotice access={access('listNarratives')} /></Page>;
  const columns: Column<NarrativeCluster>[] = [
    { key: 'label', header: t('app.intel.narratives.label'), rowHeader: true, cell: (k) => <AppLink to={`/intelligence/narratives/${k.id}`}>{k.label}</AppLink> },
    { key: 'terms', header: t('app.intel.narratives.sharedTerms'), cell: (k) => k.shared_terms.join(' · ') },
    { key: 'size', header: t('app.intel.narratives.size'), cell: (k) => t('app.intel.narratives.sizeValue', { observations: k.observation_count, sources: k.source_count }) },
    { key: 'seen', header: t('app.intel.narratives.lastSeen'), cell: (k) => (k.last_seen ? <When value={k.last_seen} /> : '') },
    { key: 'status', header: t('app.common.status'), cell: (k) => <Badge tone={k.status === 'confirmed' ? 'success' : k.status === 'proposed' ? 'info' : 'neutral'}>{t(`app.intel.narratives.status.${k.status}`)}</Badge> },
  ];
  return (
    <Page title={t('app.intel.narratives.title')} intro={t('app.intel.narratives.intro')}>
      <IntelNav />
      <div className="cp-filters">
        <Select label={t('app.common.status')} value={status} onChange={(e) => setStatus(e.target.value as Status | '')}
          options={[{ value: '', label: t('app.common.all') }, ...STATUSES.map((s) => ({ value: s, label: t(`app.intel.narratives.status.${s}`) }))]} />
      </div>
      {list.error ? <ProblemNotice error={list.error} /> : (
        <Table caption={t('app.intel.narratives.caption')} columns={columns} rows={list.items} rowKey={(k) => k.id} loading={list.loading} pagination={list.pagination}
          empty={t('app.intel.narratives.empty')} />
      )}
      {can('listCoordinationSignals') && <Signals />}
    </Page>
  );
}

interface Detail extends NarrativeCluster {
  explanation: { shared_terms: string[]; sources: { source_id: string; name: string; observations: number }[]; rule: string };
  members: { observation_id: string; observed_at: string; source_name: string; summary: string | null; terms: string[] | null }[];
  changes: { id: number; change: string; detail: Record<string, unknown>; reason: string | null; actor_id: string | null; created_at: string }[];
}

export function NarrativeDetailScreen() {
  const { t } = useI18n();
  const { clusterId = '' } = useParams();
  const { api, can } = useSession();
  const [nonce, setNonce] = useState(0);
  const q = useQuery(async (signal) => (await api.get('/intelligence/narratives/{clusterId}', { path: { clusterId }, signal })) as unknown as Detail, [clusterId, nonce]);
  if (q.error) return isApiError(q.error) && q.error.status === 404 ? <NotFoundScreenBody /> : <Page title={t('app.intel.narratives.title')}><ProblemNotice error={q.error} /></Page>;
  if (!q.data) return <Page title={t('app.intel.narratives.title')}><Loading /></Page>;
  const k = q.data;
  return (
    <Page title={k.label} crumbs={[{ label: t('app.intel.narratives.title'), href: '/intelligence/narratives' }]}>
      <IntelNav />
      <section className="cp-panel" aria-labelledby="cp-narr-why">
        <h2 id="cp-narr-why">{t('app.intel.narratives.why')}</h2>
        <p>{t('app.intel.narratives.whyText', { terms: k.explanation.shared_terms.join(' · ') })}</p>
        <Facts items={[
          [t('app.common.status'), t(`app.intel.narratives.status.${k.status}`)],
          [t('app.intel.narratives.size'), t('app.intel.narratives.sizeValue', { observations: k.observation_count, sources: k.source_count })],
          !!k.first_seen && [t('app.intel.narratives.firstSeen'), <When value={k.first_seen} />],
          !!k.last_seen && [t('app.intel.narratives.lastSeen'), <When value={k.last_seen} />],
          [t('app.intel.narratives.madeBy'), t(k.created_by ? 'app.intel.narratives.byAnalyst' : 'app.intel.narratives.byWorker')],
        ]} />
        <Table caption={t('app.intel.narratives.sources')} rows={k.explanation.sources} rowKey={(s) => s.source_id} columns={[
          { key: 'name', header: t('app.intel.obs.source'), rowHeader: true, cell: (s) => s.name },
          { key: 'n', header: t('app.intel.obs.count'), cell: (s) => s.observations },
        ]} />
      </section>
      {can('reviewNarrative') && k.status !== 'merged' && <Review cluster={k} onDone={() => setNonce((n) => n + 1)} />}
      <section className="cp-stack" aria-labelledby="cp-narr-members">
        <h2 id="cp-narr-members">{t('app.intel.narratives.members')}</h2>
        <Table caption={t('app.intel.narratives.members')} rows={k.members} rowKey={(m) => m.observation_id} columns={[
          { key: 'when', header: t('app.intel.obs.observed'), rowHeader: true, cell: (m) => <When value={m.observed_at} /> },
          { key: 'source', header: t('app.intel.obs.source'), cell: (m) => m.source_name },
          { key: 'summary', header: t('app.intel.obs.summaryCol'), cell: (m) => (m.summary ?? <Badge tone="warning">{t('app.intel.obs.personalWithheld')}</Badge>) },
        ]} />
      </section>
      <section className="cp-stack" aria-labelledby="cp-narr-history">
        <h2 id="cp-narr-history">{t('app.intel.narratives.history')}</h2>
        <ol className="cp-list">
          {k.changes.map((c) => (
            <li key={c.id}><When value={c.created_at} /> · {t(`app.intel.narratives.change.${c.change}`)}{c.reason ? ` · ${c.reason}` : ''}</li>
          ))}
        </ol>
      </section>
    </Page>
  );
}

function Review({ cluster, onDone }: { cluster: Detail; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [action, setAction] = useState<'confirm' | 'rename' | 'reject' | 'merge' | 'split'>(cluster.status === 'proposed' ? 'confirm' : 'rename');
  const [label, setLabel] = useState(cluster.label);
  const [reason, setReason] = useState('');
  const [into, setInto] = useState('');
  const [moving, setMoving] = useState<readonly string[]>([]);
  const others = useQuery(async (signal) => (await collect(api.paginate('/intelligence/narratives', { signal }), 200)).filter((x) => x.id !== cluster.id && (x.status === 'proposed' || x.status === 'confirmed')),
    [cluster.id], action === 'merge');
  const act = useAction();
  const errors = useFormErrors(act.error, { label: 'cp-narr-label', reason: 'cp-narr-reason', into_cluster_id: 'cp-narr-into', observation_ids: 'cp-narr-split' });
  async function submit() {
    if (await act.run(async () => {
      await api.post('/intelligence/narratives/{clusterId}/review', { path: { clusterId: cluster.id }, body: {
        action, ...(reason.trim() ? { reason: reason.trim() } : {}),
        ...(action === 'rename' || action === 'split' ? { label: label.trim() } : {}),
        ...(action === 'merge' ? { into_cluster_id: into } : {}),
        ...(action === 'split' ? { observation_ids: [...moving] } : {}),
      } });
    })) { toast.show({ message: t(`app.intel.narratives.done.${action}`), tone: 'success' }); setReason(''); onDone(); }
  }
  const options = (['confirm', 'rename', 'reject', 'merge', 'split'] as const).filter((a) => a !== 'confirm' || cluster.status !== 'confirmed')
    .filter((a) => cluster.status !== 'rejected' || a === 'rename' || a === 'confirm');
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-narr-review" className="cp-panel">
      <h2 id="cp-narr-review">{t('app.intel.narratives.review')}</h2>
      <RadioGroup id="cp-narr-action" label={t('app.intel.narratives.action')} value={action} onChange={(v) => setAction(v as typeof action)}
        options={options.map((a) => ({ value: a, label: t(`app.intel.narratives.actions.${a}`) }))} />
      {(action === 'rename' || action === 'split') && (
        <TextField id="cp-narr-label" label={t(action === 'split' ? 'app.intel.narratives.newLabel' : 'app.intel.narratives.label')} required value={label}
          error={errors.fieldError('label')} onChange={(e) => setLabel(e.target.value)} />
      )}
      {action === 'merge' && (others.error ? <ProblemNotice error={others.error} /> : (
        <Select id="cp-narr-into" label={t('app.intel.narratives.into')} required value={into} placeholder={t('app.intel.narratives.chooseInto')} error={errors.fieldError('into_cluster_id')}
          onChange={(e) => setInto(e.target.value)} options={(others.data ?? []).map((o) => ({ value: o.id, label: o.label }))} />
      ))}
      {action === 'split' && (
        <fieldset className="cp-fieldset" id="cp-narr-split">
          <legend>{t('app.intel.narratives.moveWhich')}</legend>
          {cluster.members.map((m) => (
            <Checkbox key={m.observation_id} id={`cp-narr-m-${m.observation_id}`} label={`${m.source_name} · ${m.summary ?? t('app.intel.obs.personalWithheld')}`}
              checked={moving.includes(m.observation_id)}
              onChange={(e) => setMoving(e.target.checked ? [...moving, m.observation_id] : moving.filter((x) => x !== m.observation_id))} />
          ))}
        </fieldset>
      )}
      <TextArea id="cp-narr-reason" label={t('app.common.reason')} hint={t('app.intel.narratives.reasonHint')} required={action === 'reject' || action === 'merge' || action === 'split'}
        rows={2} value={reason} error={errors.fieldError('reason')} onChange={(e) => setReason(e.target.value)} />
      <Button variant="primary" type="submit" loading={act.busy}>{t(`app.intel.narratives.actions.${action}`)}</Button>
    </Form>
  );
}

/** Coordinated-activity signals: what was seen, between which sources, in which window; an analyst reviews or dismisses each (with a note). */
function Signals() {
  const { t } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const feature = useQuery(async (signal) => (await api.get('/intelligence/features', { signal })).find((f) => f.feature === 'coordinated_activity') ?? null, [], can('listIntelligenceFeatures'));
  const list = useCursorPagination((cursor) => api.page('/intelligence/coordination-signals', { query: { limit: 20, ...(cursor ? { cursor } : {}) } }), []);
  const act = useAction();
  async function review(g: CoordinationSignal) {
    if (await act.run(async () => {
      await api.post('/intelligence/coordination-signals/{signalId}/review', { path: { signalId: g.id }, body: { status: 'reviewed' } });
    })) { toast.show({ message: t('app.intel.signals.reviewed'), tone: 'success' }); list.reload(); }
  }
  const columns: Column<CoordinationSignal>[] = [
    { key: 'what', header: t('app.intel.signals.what'), rowHeader: true, cell: (g) => t(`app.intel.signals.type.${g.signal_type}`) },
    { key: 'explanation', header: t('app.intel.signals.explanation'), cell: (g) => g.explanation },
    { key: 'window', header: t('app.intel.signals.window'), cell: (g) => <><When value={g.window_start} /> – <When value={g.window_end} /></> },
    { key: 'status', header: t('app.common.status'), cell: (g) => t(`app.intel.signals.status.${g.status}`) },
    ...(can('reviewCoordinationSignal') ? [{ key: 'actions', header: t('app.common.actions'), cell: (g: CoordinationSignal) => (g.status === 'open' ? (
      <div className="cp-row">
        <Button size="small" loading={act.busy} onClick={() => void review(g)}>{t('app.intel.signals.review')}</Button>
        <ConfirmAction triggerLabel={t('app.intel.signals.dismiss')} triggerVariant="secondary" title={t('app.intel.signals.dismissTitle')}
          reasonLabel={t('app.intel.signals.dismissNote')} confirmLabel={t('app.intel.signals.dismiss')}
          onConfirm={async (note) => {
            await api.post('/intelligence/coordination-signals/{signalId}/review', { path: { signalId: g.id }, body: { status: 'dismissed', note } });
            toast.show({ message: t('app.intel.signals.dismissed'), tone: 'success' }); list.reload();
          }} />
      </div>) : null) }] : []),
  ];
  return (
    <section className="cp-stack" aria-labelledby="cp-signals">
      <h2 id="cp-signals">{t('app.intel.signals.title')}</h2>
      <p className="cp-muted">{t('app.intel.signals.explain')}</p>
      {feature.data && !feature.data.enabled && (
        <p className="cp-notice" role="note">{t(feature.data.country_permits === false ? 'app.intel.signals.notPermitted' : 'app.intel.signals.off')}</p>
      )}
      {act.error !== null && <ProblemNotice error={act.error} />}
      {list.error ? <ProblemNotice error={list.error} /> : (
        <Table caption={t('app.intel.signals.title')} columns={columns} rows={list.items} rowKey={(g) => g.id} loading={list.loading} pagination={list.pagination}
          empty={t('app.intel.signals.empty')} />
      )}
    </section>
  );
}
