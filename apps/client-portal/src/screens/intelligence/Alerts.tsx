import { Badge, Button, Checkbox, Dialog, Form, RadioGroup, Select, StatusTag, Table, TextArea, TextField, useCursorPagination, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { AccessNotice, AppLink, Page, ProblemNotice, useLabel } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { filterFrom } from '../../lib/list.js';
import type { Alert } from '../../lib/types.js';
import { ALERT_SEVERITIES, ALERT_STATUSES, CASE_TYPES, INCIDENT_CATEGORIES, SEVERITIES } from '../../lib/vocabulary.js';
import { When } from '../shared.js';
import { IntelNav, useAction } from './common.js';

type AlertStatus = (typeof ALERT_STATUSES)[number];
type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

/** An alert's or a rule's severity, in words (the colour is never the only signal). */
export function SeverityBadge({ severity }: { severity: AlertSeverity }) {
  const label = useLabel();
  return <Badge tone={severity === 'critical' || severity === 'high' ? 'danger' : severity === 'medium' ? 'warning' : 'neutral'}>{label('alertSeverity', severity)}</Badge>;
}

/**
 * Alerts (specification 19 §3 step 2): raised by the monitoring worker's
 * rules, triaged by people. An analyst, investigator or incident
 * coordinator acknowledges, dismisses (with a reason, optionally as a false
 * positive) or escalates an alert to an incident and/or a case, and closes it.
 */
export function AlertsScreen() {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can, access } = useSession();
  const [params] = useSearchParams();
  const [status, setStatus] = useState<AlertStatus | ''>(() => filterFrom(params, 'status', ALERT_STATUSES, 'open'));
  const [severity, setSeverity] = useState<AlertSeverity | ''>(() => filterFrom(params, 'severity', ALERT_SEVERITIES, ''));
  const [working, setWorking] = useState<{ alert: Alert; mode: 'dismiss' | 'escalate' } | null>(null);
  const toast = useToast();
  const act = useAction();
  const list = useCursorPagination((cursor) => api.page('/intelligence/alerts', { query: { limit: 20, ...(cursor ? { cursor } : {}), ...(status ? { status } : {}), ...(severity ? { severity } : {}) } }), [status, severity]);
  if (!can('listAlerts')) return <Page title={t('app.intel.alerts.title')}><IntelNav /><AccessNotice access={access('listAlerts')} /></Page>;
  async function move(a: Alert, next: 'acknowledged' | 'closed') {
    if (await act.run(async () => { await api.patch('/intelligence/alerts/{alertId}', { path: { alertId: a.id }, body: { status: next } }); })) {
      toast.show({ message: t(`app.intel.alerts.moved.${next}`), tone: 'success' }); list.reload();
    }
  }
  const triage = can('updateAlert');
  const columns: Column<Alert>[] = [
    { key: 'title', header: t('app.intel.alerts.alertTitle'), rowHeader: true, cell: (a) => a.title },
    { key: 'severity', header: t('app.intel.alerts.severity'), cell: (a) => <SeverityBadge severity={a.severity} /> },
    { key: 'origin', header: t('app.intel.alerts.origin'), cell: (a) => <>{label('generatedBy', a.generated_by)}{a.rule_code ? <> <code dir="ltr">{a.rule_code}</code></> : null}</> },
    { key: 'raised', header: t('app.intel.alerts.raised'), cell: (a) => <When value={a.created_at} /> },
    { key: 'status', header: t('app.common.status'), cell: (a) => (
      <>
        <StatusTag status={a.status} />
        {a.escalated_incident_id && <> <AppLink to={`/incidents/${a.escalated_incident_id}`}>{t('app.intel.alerts.incident')}</AppLink></>}
        {a.escalated_case_id && <> <AppLink to={`/intelligence/cases/${a.escalated_case_id}`}>{t('app.intel.alerts.case')}</AppLink></>}
        {a.indicator_id && <> <AppLink to={`/intelligence/threats/${a.indicator_id}`}>{t('app.intel.alerts.indicator')}</AppLink></>}
      </>) },
    ...(triage ? [{ key: 'actions', header: t('app.common.actions'), cell: (a: Alert) => (
      <div className="cp-row">
        {a.status === 'open' && <Button size="small" loading={act.busy} onClick={() => void move(a, 'acknowledged')}>{t('app.intel.alerts.acknowledge')}</Button>}
        {(a.status === 'open' || a.status === 'acknowledged') && <Button size="small" onClick={() => setWorking({ alert: a, mode: 'escalate' })}>{t('app.intel.alerts.escalate')}</Button>}
        {(a.status === 'open' || a.status === 'acknowledged') && <Button size="small" variant="secondary" onClick={() => setWorking({ alert: a, mode: 'dismiss' })}>{t('app.intel.alerts.dismiss')}</Button>}
        {(a.status === 'acknowledged' || a.status === 'escalated') && <Button size="small" variant="secondary" loading={act.busy} onClick={() => void move(a, 'closed')}>{t('app.intel.alerts.close')}</Button>}
      </div>) }] : []),
  ];
  return (
    <Page title={t('app.intel.alerts.title')} intro={t('app.intel.alerts.intro')}>
      <IntelNav />
      <div className="cp-filters">
        <Select label={t('app.common.status')} value={status} onChange={(e) => setStatus(e.target.value as AlertStatus | '')}
          options={[{ value: '', label: t('app.common.all') }, ...ALERT_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))]} />
        <Select label={t('app.intel.alerts.severity')} value={severity} onChange={(e) => setSeverity(e.target.value as AlertSeverity | '')}
          options={[{ value: '', label: t('app.common.all') }, ...ALERT_SEVERITIES.map((s) => ({ value: s, label: label('alertSeverity', s) }))]} />
      </div>
      {act.error !== null && <ProblemNotice error={act.error} />}
      {list.error ? <ProblemNotice error={list.error} /> : (
        <Table caption={t('app.intel.alerts.caption')} columns={columns} rows={list.items} rowKey={(a) => a.id} loading={list.loading} pagination={list.pagination} empty={t('app.intel.alerts.empty')} />
      )}
      {working?.mode === 'dismiss' && <DismissDialog alert={working.alert} onClose={(done) => { setWorking(null); if (done) list.reload(); }} />}
      {working?.mode === 'escalate' && <EscalateDialog alert={working.alert} onClose={(done) => { setWorking(null); if (done) list.reload(); }} />}
    </Page>
  );
}

function DismissDialog({ alert, onClose }: { alert: Alert; onClose: (done: boolean) => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [fp, setFp] = useState(false);
  const act = useAction();
  const errors = useFormErrors(act.error, { note: 'cp-alert-note', false_positive: 'cp-alert-fp' });
  async function submit() {
    if (await act.run(async () => {
      await api.patch('/intelligence/alerts/{alertId}', { path: { alertId: alert.id }, body: { status: 'dismissed', note: note.trim(), ...(fp ? { false_positive: true } : {}) } });
    })) { toast.show({ message: t('app.intel.alerts.moved.dismissed'), tone: 'success' }); onClose(true); }
  }
  return (
    <Dialog open onClose={() => onClose(false)} title={t('app.intel.alerts.dismissTitle')} description={alert.title}>
      <Form onSubmit={() => void submit()} errors={errors} aria-label={t('app.intel.alerts.dismissTitle')}>
        <TextArea id="cp-alert-note" label={t('app.intel.alerts.note')} hint={t('app.intel.alerts.noteHint')} required rows={3} value={note} error={errors.fieldError('note')} onChange={(e) => setNote(e.target.value)} />
        {alert.indicator_id && <Checkbox id="cp-alert-fp" label={t('app.intel.alerts.falsePositive')} hint={t('app.intel.alerts.falsePositiveHint')} checked={fp} onChange={(e) => setFp(e.target.checked)} />}
        <div className="cp-row">
          <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.alerts.dismiss')}</Button>
          <Button onClick={() => onClose(false)} disabled={act.busy}>{t('app.common.cancel')}</Button>
        </div>
      </Form>
    </Dialog>
  );
}

/**
 * Escalation (POST /intelligence/alerts/{id}/escalation): in one
 * transaction, declares an incident (incident coordinators) and/or opens a
 * case (case investigators), each linked to the alert.
 */
function EscalateDialog({ alert, onClose }: { alert: Alert; onClose: (done: boolean) => void }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api, me } = useSession();
  const toast = useToast();
  const canIncident = me.roles.includes('incident_coordinator');
  const canCase = me.roles.includes('case_investigator');
  const [target, setTarget] = useState<'incident' | 'case' | 'note'>(canIncident ? 'incident' : canCase ? 'case' : 'note');
  const [note, setNote] = useState('');
  const [number, setNumber] = useState('');
  const [title, setTitle] = useState(alert.title.slice(0, 300));
  const [severity, setSeverity] = useState<(typeof SEVERITIES)[number]>(alert.severity === 'critical' ? 'SEV1' : alert.severity === 'high' ? 'SEV2' : 'SEV3');
  const [category, setCategory] = useState<(typeof INCIDENT_CATEGORIES)[number]>('disinformation');
  const [caseType, setCaseType] = useState<(typeof CASE_TYPES)[number]>('threat_assessment');
  const act = useAction();
  const errors = useFormErrors(act.error, { note: 'cp-esc-note', incident: 'cp-esc-number', case: 'cp-esc-number' });
  async function submit() {
    if (await act.run(async () => {
      await api.post('/intelligence/alerts/{alertId}/escalation', { path: { alertId: alert.id }, body: {
        note: note.trim(),
        ...(target === 'incident' ? { incident: { incident_number: number.trim(), title: title.trim(), severity, category, commander_id: me.user.id } } : {}),
        ...(target === 'case' ? { case: { case_number: number.trim(), case_type: caseType, title: title.trim() } } : {}),
      } });
    })) { toast.show({ message: t('app.intel.alerts.escalated'), tone: 'success' }); onClose(true); }
  }
  const options = [
    ...(canIncident ? [{ value: 'incident', label: t('app.intel.alerts.toIncident') }] : []),
    ...(canCase ? [{ value: 'case', label: t('app.intel.alerts.toCase') }] : []),
    { value: 'note', label: t('app.intel.alerts.toNote') },
  ];
  return (
    <Dialog open onClose={() => onClose(false)} title={t('app.intel.alerts.escalateTitle')} description={alert.title}>
      <Form onSubmit={() => void submit()} errors={errors} aria-label={t('app.intel.alerts.escalateTitle')}>
        <RadioGroup id="cp-esc-target" label={t('app.intel.alerts.escalateTo')} value={target} onChange={(v) => setTarget(v as typeof target)} options={options} />
        {target !== 'note' && <>
          <TextField id="cp-esc-number" label={t(target === 'incident' ? 'app.incidents.number' : 'app.intel.cases.number')} required dir="ltr" value={number} error={errors.fieldError(target)} onChange={(e) => setNumber(e.target.value)} />
          <TextField id="cp-esc-title" label={t('app.intel.alerts.newTitle')} required value={title} onChange={(e) => setTitle(e.target.value)} />
        </>}
        {target === 'incident' && <>
          <Select id="cp-esc-sev" label={t('app.incidents.severity')} value={severity} onChange={(e) => setSeverity(e.target.value as typeof severity)} options={SEVERITIES.map((s) => ({ value: s, label: label('severity', s) }))} />
          <Select id="cp-esc-cat" label={t('app.incidents.category')} value={category} onChange={(e) => setCategory(e.target.value as typeof category)} options={INCIDENT_CATEGORIES.map((c) => ({ value: c, label: label('incidentCategory', c) }))} />
          <p className="cp-muted">{t('app.intel.alerts.commanderIsYou')}</p>
        </>}
        {target === 'case' && <>
          <Select id="cp-esc-type" label={t('app.intel.cases.type')} value={caseType} onChange={(e) => setCaseType(e.target.value as typeof caseType)} options={CASE_TYPES.map((c) => ({ value: c, label: label('intelCaseType', c) }))} />
          <p className="cp-muted">{t('app.intel.alerts.leadIsYou')}</p>
        </>}
        <TextArea id="cp-esc-note" label={t('app.intel.alerts.note')} hint={t('app.intel.alerts.escalateNoteHint')} required rows={3} value={note} error={errors.fieldError('note')} onChange={(e) => setNote(e.target.value)} />
        <div className="cp-row">
          <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.alerts.escalate')}</Button>
          <Button onClick={() => onClose(false)} disabled={act.busy}>{t('app.common.cancel')}</Button>
        </div>
      </Form>
    </Dialog>
  );
}
