import { Badge, Button, ConfirmAction, Form, Select, Table, TextField, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { AccessNotice, DataCard, Id, Page, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { collect, useQuery } from '../../lib/async.js';
import type { EscalationPolicy, OnCallSchedule, OnCallShift } from '../../lib/types.js';
import { ALERT_SEVERITIES } from '../../lib/vocabulary.js';
import { When } from '../shared.js';
import { instant, IntelNav, useAction } from './common.js';

const TRIAGE_ROLES = ['analyst', 'case_investigator', 'incident_coordinator'];

/**
 * On call and escalation (M21): schedules with their shifts (each in a
 * stated time zone, never an assumed one), and the workspace's escalation
 * policy: after how many minutes an open, unsnoozed alert of at least a
 * severity pages the person on call of which schedule, through the
 * notifications they already receive.
 */
export function OnCallScreen() {
  const { t } = useI18n();
  const { api, can, access } = useSession();
  const [nonce, setNonce] = useState(0);
  const schedules = useQuery((signal) => api.get('/intelligence/on-call-schedules', { signal }), [nonce], can('listOnCallSchedules'));
  const policies = useQuery((signal) => api.get('/intelligence/escalation-policies', { signal }), [nonce], can('listEscalationPolicies'));
  const [open, setOpen] = useState<string | null>(null);
  if (!can('listOnCallSchedules')) return <Page title={t('app.intel.oncall.title')}><IntelNav /><AccessNotice access={access('listOnCallSchedules')} /></Page>;
  const reload = () => setNonce((n) => n + 1);
  const active = (schedules.data ?? []).filter((s) => s.status === 'active');
  return (
    <Page title={t('app.intel.oncall.title')} intro={t('app.intel.oncall.intro')}>
      <IntelNav />
      <DataCard title={t('app.intel.oncall.schedules')} query={schedules} empty={(d) => d.length === 0}>
        {(d) => <Schedules rows={d} open={open} setOpen={setOpen} onChanged={reload} />}
      </DataCard>
      {can('createOnCallSchedule') && <ScheduleForm onDone={reload} />}
      {open && <Shifts schedule={(schedules.data ?? []).find((s) => s.id === open)!} onChanged={reload} />}
      <DataCard title={t('app.intel.oncall.policies')} query={policies} empty={(d) => d.length === 0}>
        {(d) => <Policies rows={d} schedules={schedules.data ?? []} onChanged={reload} />}
      </DataCard>
      {can('createEscalationPolicy') && active.length > 0 && !(policies.data ?? []).some((p) => p.status === 'active') && <PolicyForm schedules={active} onDone={reload} />}
    </Page>
  );
}

function Schedules({ rows, open, setOpen, onChanged }: { rows: readonly OnCallSchedule[]; open: string | null; setOpen: (id: string | null) => void; onChanged: () => void }) {
  const { t } = useI18n();
  const { api, can, me } = useSession();
  const toast = useToast();
  const columns: Column<OnCallSchedule>[] = [
    { key: 'name', header: t('app.intel.oncall.name'), rowHeader: true, cell: (s) => (
      <Button variant="ghost" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}>{s.name}</Button>) },
    { key: 'tz', header: t('app.intel.oncall.timeZone'), cell: (s) => <code dir="ltr">{s.time_zone}</code> },
    { key: 'now', header: t('app.intel.oncall.onCallNow'), cell: (s) => (s.on_call_now ? (s.on_call_now === me.user.id ? t('app.intel.oncall.you') : <Id value={s.on_call_now} />) : t('app.intel.oncall.nobody')) },
    { key: 'status', header: t('app.common.status'), cell: (s) => <Badge tone={s.status === 'active' ? 'success' : 'neutral'}>{t(`app.intel.oncall.status.${s.status}`)}</Badge> },
    ...(can('retireOnCallSchedule') ? [{ key: 'actions', header: t('app.common.actions'), cell: (s: OnCallSchedule) => (s.status === 'active' ? (
      <ConfirmAction triggerLabel={t('app.intel.oncall.retire')} triggerVariant="secondary" title={t('app.intel.oncall.retireTitle', { name: s.name })} confirmLabel={t('app.intel.oncall.retire')}
        onConfirm={async (reason) => {
          await api.post('/intelligence/on-call-schedules/{scheduleId}/retirement', { path: { scheduleId: s.id }, body: { reason } });
          toast.show({ message: t('app.intel.oncall.retired'), tone: 'success' }); onChanged();
        }} />) : null) }] : []),
  ];
  return <Table caption={t('app.intel.oncall.schedules')} columns={columns} rows={rows} rowKey={(s) => s.id} />;
}

function ScheduleForm({ onDone }: { onDone: () => void }) {
  const { t, locale } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [name, setName] = useState('');
  // A schedule always states its time zone; the person's own is offered, never assumed.
  const [zone, setZone] = useState('');
  const act = useAction();
  const errors = useFormErrors(act.error, { name: 'cp-sched-name', time_zone: 'cp-sched-tz' });
  async function submit() {
    if (await act.run(async () => { await api.post('/intelligence/on-call-schedules', { body: { name: name.trim(), time_zone: zone } }); })) {
      toast.show({ message: t('app.intel.oncall.created'), tone: 'success' }); setName(''); setZone(''); onDone();
    }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-sched-new" className="cp-panel">
      <h2 id="cp-sched-new">{t('app.intel.oncall.create')}</h2>
      <TextField id="cp-sched-name" label={t('app.intel.oncall.name')} required value={name} error={errors.fieldError('name')} onChange={(e) => setName(e.target.value)} />
      <TextField id="cp-sched-tz" label={t('app.intel.oncall.timeZone')} hint={t('app.intel.oncall.zoneHint')} required dir="ltr" value={zone} error={errors.fieldError('time_zone')}
        onChange={(e) => setZone(e.target.value)} />
      {locale.timeZone && zone !== locale.timeZone && (
        <Button variant="ghost" size="small" onClick={() => setZone(locale.timeZone)}>{t('app.intel.oncall.useMyZone', { zone: locale.timeZone })}</Button>
      )}
      <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.oncall.create')}</Button>
    </Form>
  );
}

function Shifts({ schedule, onChanged }: { schedule: OnCallSchedule; onChanged: () => void }) {
  const { t } = useI18n();
  const { api, can, me } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const shifts = useQuery((signal) => api.get('/intelligence/on-call-schedules/{scheduleId}/shifts', { path: { scheduleId: schedule.id }, signal }), [schedule.id, nonce]);
  const members = useQuery(async (signal) => (await collect(api.paginate('/memberships', { signal })))
    .filter((m) => m.status === 'active' && TRIAGE_ROLES.includes(m.role_code) && (!m.workspace_id || m.workspace_id === schedule.workspace_id)), [], can('listMemberships'));
  const people = [...new Set([...(me.roles.some((r) => TRIAGE_ROLES.includes(r)) ? [me.user.id] : []), ...(members.data ?? []).map((m) => m.user_id)])];
  const [user, setUser] = useState('');
  const [starts, setStarts] = useState('');
  const [ends, setEnds] = useState('');
  const act = useAction();
  const errors = useFormErrors(act.error, { user_id: 'cp-shift-user', starts_at: 'cp-shift-start', ends_at: 'cp-shift-end' });
  const write = can('addOnCallShift') && schedule.status === 'active';
  async function add() {
    if (await act.run(async () => {
      await api.post('/intelligence/on-call-schedules/{scheduleId}/shifts', { path: { scheduleId: schedule.id }, body: { user_id: user, starts_at: instant(starts) ?? '', ends_at: instant(ends) ?? '' } });
    })) { toast.show({ message: t('app.intel.oncall.shiftAdded'), tone: 'success' }); setNonce((n) => n + 1); onChanged(); }
  }
  async function cancel(s: OnCallShift) {
    if (await act.run(async () => { await api.post('/intelligence/on-call-shifts/{shiftId}/cancellation', { path: { shiftId: s.id } }); })) {
      toast.show({ message: t('app.intel.oncall.shiftCancelled'), tone: 'success' }); setNonce((n) => n + 1); onChanged();
    }
  }
  const who = (id: string) => (id === me.user.id ? t('app.intel.oncall.you') : <Id value={id} />);
  return (
    <section className="cp-panel cp-stack" aria-labelledby="cp-shifts">
      <h2 id="cp-shifts">{t('app.intel.oncall.shiftsOf', { name: schedule.name })}</h2>
      <p className="cp-muted">{t('app.intel.oncall.shiftsZone', { zone: schedule.time_zone })}</p>
      {shifts.error ? <ProblemNotice error={shifts.error} /> : (
        <Table caption={t('app.intel.oncall.shifts')} rows={shifts.data ?? []} rowKey={(s) => s.id} loading={shifts.loading} empty={t('app.intel.oncall.noShifts')} columns={[
          { key: 'who', header: t('app.intel.oncall.person'), rowHeader: true, cell: (s) => who(s.user_id) },
          { key: 'from', header: t('app.common.from'), cell: (s) => <When value={s.starts_at} /> },
          { key: 'to', header: t('app.common.to'), cell: (s) => <When value={s.ends_at} /> },
          { key: 'state', header: t('app.common.status'), cell: (s) => (s.cancelled_at ? t('app.intel.oncall.cancelled') : '') },
          ...(write ? [{ key: 'actions', header: t('app.common.actions'), cell: (s: OnCallShift) => (!s.cancelled_at && Date.parse(s.ends_at) > Date.now()
            ? <Button size="small" variant="secondary" loading={act.busy} onClick={() => void cancel(s)}>{t('app.intel.oncall.cancel')}</Button> : null) }] : []),
        ]} />
      )}
      {write && (
        <Form onSubmit={() => void add()} errors={errors} aria-labelledby="cp-shift-new">
          <h3 id="cp-shift-new">{t('app.intel.oncall.addShift')}</h3>
          <Select id="cp-shift-user" label={t('app.intel.oncall.person')} required value={user} placeholder={t('app.intel.oncall.choosePerson')} error={errors.fieldError('user_id')}
            onChange={(e) => setUser(e.target.value)} options={people.map((p) => ({ value: p, label: p === me.user.id ? t('app.intel.oncall.you') : p.slice(0, 8) }))} />
          <TextField id="cp-shift-start" type="datetime-local" label={t('app.intel.oncall.starts')} required value={starts} error={errors.fieldError('starts_at')} onChange={(e) => setStarts(e.target.value)} />
          <TextField id="cp-shift-end" type="datetime-local" label={t('app.intel.oncall.ends')} hint={t('app.intel.oncall.endsHint')} required value={ends} error={errors.fieldError('ends_at')} onChange={(e) => setEnds(e.target.value)} />
          <Button type="submit" loading={act.busy}>{t('app.intel.oncall.addShift')}</Button>
        </Form>
      )}
    </section>
  );
}

function Policies({ rows, schedules, onChanged }: { rows: readonly EscalationPolicy[]; schedules: readonly OnCallSchedule[]; onChanged: () => void }) {
  const { t } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const name = (id: string) => schedules.find((s) => s.id === id)?.name ?? id.slice(0, 8);
  const columns: Column<EscalationPolicy>[] = [
    { key: 'name', header: t('app.intel.oncall.policyName'), rowHeader: true, cell: (p) => p.name },
    { key: 'severity', header: t('app.intel.oncall.minSeverity'), cell: (p) => t(`app.alertSeverity.${p.min_severity}`) },
    { key: 'steps', header: t('app.intel.oncall.steps'), cell: (p) => (
      <ol className="cp-list">{p.steps.map((s, i) => <li key={i}>{t('app.intel.oncall.step', { minutes: s.after_minutes, schedule: name(s.schedule_id) })}</li>)}</ol>) },
    { key: 'status', header: t('app.common.status'), cell: (p) => <Badge tone={p.status === 'active' ? 'success' : 'neutral'}>{t(`app.intel.oncall.status.${p.status}`)}</Badge> },
    ...(can('retireEscalationPolicy') ? [{ key: 'actions', header: t('app.common.actions'), cell: (p: EscalationPolicy) => (p.status === 'active' ? (
      <ConfirmAction triggerLabel={t('app.intel.oncall.retire')} triggerVariant="secondary" title={t('app.intel.oncall.retirePolicy', { name: p.name })} confirmLabel={t('app.intel.oncall.retire')}
        onConfirm={async (reason) => {
          await api.post('/intelligence/escalation-policies/{policyId}/retirement', { path: { policyId: p.id }, body: { reason } });
          toast.show({ message: t('app.intel.oncall.policyRetired'), tone: 'success' }); onChanged();
        }} />) : null) }] : []),
  ];
  return <Table caption={t('app.intel.oncall.policies')} columns={columns} rows={rows} rowKey={(p) => p.id} />;
}

function PolicyForm({ schedules, onDone }: { schedules: readonly OnCallSchedule[]; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [name, setName] = useState('');
  const [severity, setSeverity] = useState<(typeof ALERT_SEVERITIES)[number]>('high');
  const [steps, setSteps] = useState<{ after: string; schedule: string }[]>([{ after: '15', schedule: schedules[0]?.id ?? '' }]);
  const act = useAction();
  const errors = useFormErrors(act.error, { name: 'cp-pol-name', min_severity: 'cp-pol-sev', steps: 'cp-pol-step-0' });
  async function submit() {
    if (await act.run(async () => {
      await api.post('/intelligence/escalation-policies', { body: { name: name.trim(), min_severity: severity,
        steps: steps.map((s) => ({ after_minutes: Number(s.after), schedule_id: s.schedule })) } });
    })) { toast.show({ message: t('app.intel.oncall.policyCreated'), tone: 'success' }); onDone(); }
  }
  const set = (i: number, patch: Partial<{ after: string; schedule: string }>) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-pol-new" className="cp-panel">
      <h2 id="cp-pol-new">{t('app.intel.oncall.createPolicy')}</h2>
      <TextField id="cp-pol-name" label={t('app.intel.oncall.policyName')} required value={name} error={errors.fieldError('name')} onChange={(e) => setName(e.target.value)} />
      <Select id="cp-pol-sev" label={t('app.intel.oncall.minSeverity')} value={severity} onChange={(e) => setSeverity(e.target.value as typeof severity)}
        options={ALERT_SEVERITIES.map((s) => ({ value: s, label: t(`app.alertSeverity.${s}`) }))} />
      {steps.map((s, i) => (
        <fieldset key={i} className="cp-fieldset">
          <legend>{t('app.intel.oncall.stepN', { n: i + 1 })}</legend>
          <div className="cp-filters">
            <TextField id={`cp-pol-step-${i}`} type="number" min={1} max={10080} label={t('app.intel.oncall.afterMinutes')} required value={s.after}
              error={i === 0 ? errors.fieldError('steps') : undefined} onChange={(e) => set(i, { after: e.target.value })} />
            <Select id={`cp-pol-sched-${i}`} label={t('app.intel.oncall.pages')} value={s.schedule} onChange={(e) => set(i, { schedule: e.target.value })}
              options={schedules.map((x) => ({ value: x.id, label: x.name }))} />
          </div>
        </fieldset>
      ))}
      <div className="cp-row">
        {steps.length < 5 && <Button variant="secondary" onClick={() => setSteps([...steps, { after: String(Number(steps.at(-1)?.after ?? '0') + 15), schedule: schedules[0]?.id ?? '' }])}>{t('app.intel.oncall.addStep')}</Button>}
        {steps.length > 1 && <Button variant="secondary" onClick={() => setSteps(steps.slice(0, -1))}>{t('app.intel.oncall.removeStep')}</Button>}
        <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.oncall.createPolicy')}</Button>
      </div>
    </Form>
  );
}
