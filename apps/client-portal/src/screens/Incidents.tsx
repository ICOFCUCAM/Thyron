import { Badge, Button, Form, Select, StatusTag, Table, TextArea, TextField, useCursorPagination, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { isApiError } from '@thyron/web-core';
import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { AccessNotice, AppLink, DataCard, Facts, Id, Loading, Page, ProblemNotice, useLabel } from '../app/components.js';
import { LiveControl, useLive } from '../app/live.js';
import { useSession } from '../app/session.js';
import { collect, useQuery } from '../lib/async.js';
import { filterFrom } from '../lib/list.js';
import type { Incident } from '../lib/types.js';
import { INCIDENT_ACTION_TYPES, INCIDENT_CATEGORIES, INCIDENT_STATUSES, SEVERITIES } from '../lib/vocabulary.js';
import { NotFoundScreenBody } from './NotFound.js';
import { When } from './shared.js';
import { Meetings, TeamChannel } from './integrations/Collaboration.js';

type Severity = (typeof SEVERITIES)[number];
type Category = (typeof INCIDENT_CATEGORIES)[number];
type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

function Overdue({ incident }: { incident: Incident }) {
  const { t } = useI18n();
  return (
    <>
      {incident.acknowledge_overdue && <Badge tone="danger">{t('app.incidents.ackOverdue')}</Badge>}
      {incident.review_overdue && <Badge tone="warning">{t('app.incidents.reviewOverdue')}</Badge>}
    </>
  );
}

/** Incidents of the workspace (incident module): list, filters and declaration by an incident coordinator. */
export function IncidentsScreen() {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can, access } = useSession();
  const [params] = useSearchParams();
  const [status, setStatus] = useState<IncidentStatus | ''>(() => filterFrom(params, 'status', INCIDENT_STATUSES, ''));
  const [severity, setSeverity] = useState<Severity | ''>(() => filterFrom(params, 'severity', SEVERITIES, ''));
  const [declaring, setDeclaring] = useState(false);
  const list = useCursorPagination((cursor) => api.page('/intelligence/incidents', { query: { limit: 20, ...(cursor ? { cursor } : {}), ...(status ? { status } : {}), ...(severity ? { severity } : {}) } }), [status, severity]);
  if (!can('listIncidents')) return <Page title={t('app.incidents.title')}><AccessNotice access={access('listIncidents')} /></Page>;
  const columns: Column<Incident>[] = [
    { key: 'number', header: t('app.incidents.number'), rowHeader: true, cell: (i) => <AppLink to={`/incidents/${i.id}`}>{i.incident_number}</AppLink> },
    { key: 'title', header: t('app.incidents.incidentTitle'), cell: (i) => i.title },
    { key: 'severity', header: t('app.incidents.severity'), cell: (i) => label('severity', i.severity) },
    { key: 'category', header: t('app.incidents.category'), cell: (i) => label('incidentCategory', i.category) },
    { key: 'status', header: t('app.common.status'), cell: (i) => <><StatusTag status={i.status} /> <Overdue incident={i} /></> },
    { key: 'declared', header: t('app.incidents.declared'), cell: (i) => <When value={i.declared_at} /> },
  ];
  return (
    <Page title={t('app.incidents.title')} intro={t('app.incidents.intro')}
      actions={can('declareIncident') && !declaring ? <Button variant="primary" onClick={() => setDeclaring(true)}>{t('app.incidents.declare')}</Button> : undefined}>
      {declaring && <DeclareForm onDone={() => { setDeclaring(false); list.reload(); }} />}
      <div className="cp-filters">
        <Select label={t('app.common.status')} value={status} onChange={(e) => setStatus(e.target.value as IncidentStatus | '')}
          options={[{ value: '', label: t('app.common.all') }, ...INCIDENT_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))]} />
        <Select label={t('app.incidents.severity')} value={severity} onChange={(e) => setSeverity(e.target.value as Severity | '')}
          options={[{ value: '', label: t('app.common.all') }, ...SEVERITIES.map((s) => ({ value: s, label: label('severity', s) }))]} />
      </div>
      {list.error ? <ProblemNotice error={list.error} /> : (
        <Table caption={t('app.incidents.caption')} columns={columns} rows={list.items} rowKey={(i) => i.id} loading={list.loading} pagination={list.pagination} empty={t('app.incidents.empty')} />
      )}
    </Page>
  );
}

function DeclareForm({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api, me, workspaceId } = useSession();
  const toast = useToast();
  const navigate = useNavigate();
  const [number, setNumber] = useState('');
  const [title, setTitle] = useState('');
  const [severity, setSeverity] = useState<Severity>('SEV3');
  const [category, setCategory] = useState<Category | ''>('');
  const [commander, setCommander] = useState(me.user.id);
  const [error, setError] = useState<unknown>(null);
  const [local, setLocal] = useState<Record<string, string | undefined>>({});
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { incident_number: 'cp-inc-number', title: 'cp-inc-title', severity: 'cp-inc-severity', category: 'cp-inc-category', commander_id: 'cp-inc-commander' }, local);
  async function submit() {
    const p = { category: category ? undefined : t('app.incidents.chooseCategory') };
    setLocal(p);
    if (p.category) return;
    setBusy(true); setError(null);
    try {
      const i = await api.post('/intelligence/incidents', { body: { workspace_id: workspaceId!, incident_number: number.trim(), title: title.trim(), severity, category: category as Category, commander_id: commander.trim() } });
      toast.show({ message: t('app.incidents.declaredToast'), tone: 'success' });
      onDone();
      navigate(`/incidents/${i.id}`);
    } catch (e) { setError(e); setBusy(false); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-inc-new" className="cp-panel">
      <h2 id="cp-inc-new">{t('app.incidents.declareTitle')}</h2>
      <TextField id="cp-inc-number" label={t('app.incidents.number')} required value={number} dir="ltr" error={errors.fieldError('incident_number')} onChange={(e) => setNumber(e.target.value)} />
      <TextField id="cp-inc-title" label={t('app.incidents.incidentTitle')} required value={title} error={errors.fieldError('title')} onChange={(e) => setTitle(e.target.value)} />
      <Select id="cp-inc-severity" label={t('app.incidents.severity')} required value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}
        options={SEVERITIES.map((s) => ({ value: s, label: label('severity', s) }))} />
      <Select id="cp-inc-category" label={t('app.incidents.category')} required value={category} placeholder={t('app.incidents.chooseCategory')} error={errors.fieldError('category')}
        onChange={(e) => setCategory(e.target.value as Category)} options={INCIDENT_CATEGORIES.map((c) => ({ value: c, label: label('incidentCategory', c) }))} />
      <TextField id="cp-inc-commander" label={t('app.incidents.commander')} hint={t('app.incidents.commanderHint')} required value={commander} dir="ltr"
        error={errors.fieldError('commander_id')} onChange={(e) => setCommander(e.target.value)} />
      <div className="cp-row">
        <Button variant="primary" type="submit" loading={busy}>{t('app.incidents.declare')}</Button>
        <Button onClick={onDone} disabled={busy}>{t('app.common.cancel')}</Button>
      </div>
    </Form>
  );
}

/** One incident and its timeline (GET /intelligence/incidents/{id} and its actions); responders record actions and move its status with a reason. */
export function IncidentDetailScreen() {
  const { t } = useI18n();
  const label = useLabel();
  const { incidentId = '' } = useParams();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const incident = useQuery((signal) => api.get('/intelligence/incidents/{incidentId}', { path: { incidentId }, signal }), [incidentId, nonce]);
  const actions = useQuery((signal) => collect(api.paginate('/intelligence/incidents/{incidentId}/actions', { path: { incidentId }, signal })), [incidentId, nonce]);
  // The timeline follows this incident's live changes (M21): new log entries and status changes.
  const live = useLive(['incident'], () => setNonce((n) => n + 1), (c) => c.id === incidentId);
  const [type, setType] = useState<(typeof INCIDENT_ACTION_TYPES)[number]>('note');
  const [description, setDescription] = useState('');
  const [newStatus, setNewStatus] = useState<IncidentStatus | ''>('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [statusError, setStatusError] = useState<unknown>(null);
  const errors = useFormErrors(error, { action_type: 'cp-act-type', description: 'cp-act-text' });
  const statusErrors = useFormErrors(statusError, { status: 'cp-inc-status', reason: 'cp-inc-reason' });

  if (incident.error) return isApiError(incident.error) && incident.error.status === 404 ? <NotFoundScreenBody /> : <Page title={t('app.incidents.title')}><ProblemNotice error={incident.error} /></Page>;
  if (!incident.data) return <Page title={t('app.incidents.title')}><Loading /></Page>;
  const i = incident.data;

  async function record() {
    setError(null);
    try {
      await api.post('/intelligence/incidents/{incidentId}/actions', { path: { incidentId }, body: { action_type: type, description: description.trim() } });
      setDescription(''); setNonce((n) => n + 1);
      toast.show({ message: t('app.incidents.actionRecorded'), tone: 'success' });
    } catch (e) { setError(e); }
  }
  async function move() {
    setStatusError(null);
    try {
      await api.patch('/intelligence/incidents/{incidentId}', { path: { incidentId }, body: { ...(newStatus ? { status: newStatus } : {}), reason: reason.trim() } });
      setReason(''); setNewStatus(''); setNonce((n) => n + 1);
      toast.show({ message: t('app.incidents.updated'), tone: 'success' });
    } catch (e) { setStatusError(e); }
  }

  return (
    <Page title={`${i.incident_number} · ${i.title}`} actions={<LiveControl live={live} />}>
      <p className="cp-breadcrumb"><AppLink to="/incidents">{t('app.incidents.back')}</AppLink></p>
      <Facts items={[
        [t('app.common.status'), <><StatusTag status={i.status} /> <Overdue incident={i} /></>],
        [t('app.incidents.severity'), label('severity', i.severity)],
        [t('app.incidents.category'), label('incidentCategory', i.category)],
        [t('app.incidents.commander'), <Id value={i.commander_id} />],
        [t('app.incidents.declared'), <When value={i.declared_at} />],
        [t('app.incidents.acknowledgeBy'), <When value={i.acknowledge_by} />],
        [t('app.incidents.acknowledged'), <When value={i.acknowledged_at} />],
        [t('app.incidents.resolved'), <When value={i.resolved_at} />],
        !!i.review_due && [t('app.incidents.reviewDue'), i.review_due],
      ]} />
      <DataCard title={t('app.incidents.timeline')} query={actions} empty={(d) => d.length === 0}>
        {(d) => (
          <ol className="cp-timeline">
            {[...d].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)).map((a) => (
              <li key={a.id}><When value={a.occurred_at} /> <Badge>{label('incidentAction', a.action_type)}</Badge> {a.description}</li>
            ))}
          </ol>
        )}
      </DataCard>
      {can('recordIncidentAction') && i.status !== 'closed' && (
        <Form onSubmit={() => void record()} errors={errors} aria-labelledby="cp-act-new" className="cp-panel">
          <h2 id="cp-act-new">{t('app.incidents.recordAction')}</h2>
          <Select id="cp-act-type" label={t('app.incidents.actionType')} value={type} onChange={(e) => setType(e.target.value as typeof type)}
            options={INCIDENT_ACTION_TYPES.map((a) => ({ value: a, label: label('incidentAction', a) }))} />
          <TextArea id="cp-act-text" label={t('app.incidents.description')} required value={description} rows={3} error={errors.fieldError('description')} onChange={(e) => setDescription(e.target.value)} />
          <Button type="submit">{t('app.incidents.record')}</Button>
        </Form>
      )}
      {can('updateIncident') && (
        <Form onSubmit={() => void move()} errors={statusErrors} aria-labelledby="cp-inc-move" className="cp-panel">
          <h2 id="cp-inc-move">{t('app.incidents.changeStatus')}</h2>
          <Select id="cp-inc-status" label={t('app.common.status')} value={newStatus} placeholder={t('app.incidents.chooseStatus')} onChange={(e) => setNewStatus(e.target.value as IncidentStatus)}
            options={INCIDENT_STATUSES.filter((s) => s !== i.status).map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} />
          <TextArea id="cp-inc-reason" label={t('ui.confirm.reasonLabel')} required value={reason} rows={2} error={statusErrors.fieldError('reason')} onChange={(e) => setReason(e.target.value)} />
          <Button type="submit">{t('app.incidents.update')}</Button>
        </Form>
      )}
      {can('listIncidentChannelMessages') && <TeamChannel subject="incident" id={i.id} closed={i.status === 'closed'} />}
      {can('listIncidentMeetings') && <Meetings incidentId={i.id} closed={i.status === 'closed'} />}
    </Page>
  );
}
