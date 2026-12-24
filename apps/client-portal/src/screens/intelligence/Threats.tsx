import { BarChart, Button, ConfirmAction, Form, lastDays, RadioGroup, Select, StatusTag, Table, TextArea, TextField, useCursorPagination, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { isApiError, type components } from '@thyron/web-core';
import { useState } from 'react';
import { useParams } from 'react-router';
import { AccessNotice, AppLink, DataCard, Facts, Id, Loading, Page, ProblemNotice, useLabel } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { ThreatIndicator, ThreatRule } from '../../lib/types.js';
import { ALERT_SEVERITIES, INDICATOR_STATUSES, INDICATOR_TYPES, RULE_STATUSES, TLP } from '../../lib/vocabulary.js';
import { NotFoundScreenBody } from '../NotFound.js';
import { When } from '../shared.js';
import { SeverityBadge } from './Alerts.js';
import { downloadJson, IntelNav, terms, useAction } from './common.js';

type IndicatorType = (typeof INDICATOR_TYPES)[number];
type IndicatorStatus = (typeof INDICATOR_STATUSES)[number];
type Tlp = (typeof TLP)[number];

/**
 * The threat board (specification 19 §3; migration 0037): the indicators
 * the detection rules raised or analysts added, their status and sightings;
 * the rules themselves (data, drafted then activated, never edited); and
 * the STIX 2.1 export of the observable indicators under a TLP marking.
 */
export function ThreatBoardScreen() {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can, access } = useSession();
  const [status, setStatus] = useState<IndicatorStatus | ''>('active');
  const [type, setType] = useState<IndicatorType | ''>('');
  const [adding, setAdding] = useState(false);
  const list = useCursorPagination((cursor) => api.page('/intelligence/threat-indicators', { query: { limit: 20, ...(cursor ? { cursor } : {}), ...(status ? { status } : {}), ...(type ? { indicator_type: type } : {}) } }), [status, type]);
  if (!can('listThreatIndicators')) return <Page title={t('app.intel.threats.title')}><IntelNav /><AccessNotice access={access('listThreatIndicators')} /></Page>;
  const columns: Column<ThreatIndicator>[] = [
    { key: 'value', header: t('app.intel.threats.value'), rowHeader: true, cell: (i) => <AppLink to={`/intelligence/threats/${i.id}`}><span dir="auto">{i.value}</span></AppLink> },
    { key: 'type', header: t('app.intel.threats.type'), cell: (i) => label('indicatorType', i.indicator_type) },
    { key: 'confidence', header: t('app.intel.threats.confidence'), cell: (i) => `${i.confidence}` },
    { key: 'sightings', header: t('app.intel.threats.sightings'), cell: (i) => `${i.sightings}` },
    { key: 'origin', header: t('app.intel.threats.origin'), cell: (i) => label('indicatorOrigin', i.origin) },
    { key: 'last', header: t('app.intel.threats.lastSeen'), cell: (i) => <When value={i.last_seen} /> },
    { key: 'status', header: t('app.common.status'), cell: (i) => <><StatusTag status={i.status} />{i.open_alerts ? <> {t('app.intel.threats.openAlerts', { count: i.open_alerts })}</> : null}</> },
  ];
  return (
    <Page title={t('app.intel.threats.title')} intro={t('app.intel.threats.intro')}
      actions={can('addThreatIndicator') && !adding ? <Button variant="primary" onClick={() => setAdding(true)}>{t('app.intel.threats.add')}</Button> : undefined}>
      <IntelNav />
      {adding && <AddIndicator onDone={() => { setAdding(false); list.reload(); }} />}
      <div className="cp-filters">
        <Select label={t('app.common.status')} value={status} onChange={(e) => setStatus(e.target.value as IndicatorStatus | '')}
          options={[{ value: '', label: t('app.common.all') }, ...INDICATOR_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))]} />
        <Select label={t('app.intel.threats.type')} value={type} onChange={(e) => setType(e.target.value as IndicatorType | '')}
          options={[{ value: '', label: t('app.common.all') }, ...INDICATOR_TYPES.map((s) => ({ value: s, label: label('indicatorType', s) }))]} />
      </div>
      {list.error ? <ProblemNotice error={list.error} /> : (
        <Table caption={t('app.intel.threats.caption')} columns={columns} rows={list.items} rowKey={(i) => i.id} loading={list.loading} pagination={list.pagination} empty={t('app.intel.threats.empty')} />
      )}
      {can('exportThreatIndicatorsStix') && <StixExport />}
      {can('listThreatRules') && <Rules />}
    </Page>
  );
}

function StixExport() {
  const { t, fmt } = useI18n();
  const { api, workspaceId } = useSession();
  const toast = useToast();
  const [tlp, setTlp] = useState<Tlp>('amber');
  const act = useAction();
  async function run() {
    await act.run(async () => {
      const x = await api.get('/intelligence/threat-indicators/stix', { query: { tlp } });
      downloadJson(`indicators-${workspaceId ?? 'workspace'}-tlp-${tlp}.stix.json`, x.bundle);
      toast.show({ message: t('app.intel.threats.exported', { count: fmt.number(x.exported), skipped: fmt.number(x.not_observable ?? 0) }), tone: 'success' });
    });
  }
  return (
    <section className="cp-panel" aria-labelledby="cp-stix">
      <h2 id="cp-stix">{t('app.intel.threats.stix')}</h2>
      <p className="cp-muted">{t('app.intel.threats.stixHelp')}</p>
      <RadioGroup id="cp-stix-tlp" label={t('app.intel.threats.tlp')} inline value={tlp} onChange={(v) => setTlp(v as Tlp)}
        options={TLP.map((x) => ({ value: x, label: t(`app.intel.tlp.${x}`) }))} />
      <Button loading={act.busy} onClick={() => void run()}>{t('app.intel.threats.download')}</Button>
      {act.error !== null && <ProblemNotice error={act.error} />}
    </section>
  );
}

function AddIndicator({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api, workspaceId } = useSession();
  const toast = useToast();
  const [type, setType] = useState<IndicatorType | ''>('');
  const [value, setValue] = useState('');
  const [confidence, setConfidence] = useState('50');
  const [description, setDescription] = useState('');
  const act = useAction();
  const errors = useFormErrors(act.error, { indicator_type: 'cp-ind-type', value: 'cp-ind-value', confidence: 'cp-ind-conf', description: 'cp-ind-desc' });
  async function submit() {
    if (await act.run(async () => {
      await api.post('/intelligence/threat-indicators', { body: { workspace_id: workspaceId!, indicator_type: type as IndicatorType, value: value.trim(), confidence: Number(confidence),
        ...(description.trim() ? { description: description.trim() } : {}) } });
    })) { toast.show({ message: t('app.intel.threats.added'), tone: 'success' }); onDone(); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-ind-new" className="cp-panel">
      <h2 id="cp-ind-new">{t('app.intel.threats.addTitle')}</h2>
      <Select id="cp-ind-type" label={t('app.intel.threats.type')} required value={type} placeholder={t('app.intel.threats.chooseType')} error={errors.fieldError('indicator_type')}
        onChange={(e) => setType(e.target.value as IndicatorType)} options={INDICATOR_TYPES.map((s) => ({ value: s, label: label('indicatorType', s) }))} />
      <TextField id="cp-ind-value" label={t('app.intel.threats.value')} hint={t('app.intel.threats.valueHint')} required dir="auto" value={value} error={errors.fieldError('value')} onChange={(e) => setValue(e.target.value)} />
      <TextField id="cp-ind-conf" label={t('app.intel.threats.confidence')} hint={t('app.intel.threats.confidenceHint')} required type="number" min={0} max={100} value={confidence} error={errors.fieldError('confidence')} onChange={(e) => setConfidence(e.target.value)} />
      <TextArea id="cp-ind-desc" label={t('app.intel.threats.description')} rows={2} value={description} error={errors.fieldError('description')} onChange={(e) => setDescription(e.target.value)} />
      <div className="cp-row">
        <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.threats.add')}</Button>
        <Button onClick={onDone} disabled={act.busy}>{t('app.common.cancel')}</Button>
      </div>
    </Form>
  );
}

function Rules() {
  const { t, fmt } = useI18n();
  const { api, can, me } = useSession();
  const toast = useToast();
  const [status, setStatus] = useState<(typeof RULE_STATUSES)[number] | ''>('');
  const [drafting, setDrafting] = useState(false);
  const act = useAction();
  const list = useCursorPagination((cursor) => api.page('/intelligence/threat-rules', { query: { limit: 20, ...(cursor ? { cursor } : {}), ...(status ? { status } : {}) } }), [status]);
  async function activate(r: ThreatRule) {
    if (await act.run(async () => { await api.post('/intelligence/threat-rules/{ruleId}/activation', { path: { ruleId: r.id } }); })) {
      toast.show({ message: t('app.intel.rules.activated', { code: r.rule_code }), tone: 'success' }); list.reload();
    }
  }
  const write = can('createThreatRule');
  const columns: Column<ThreatRule>[] = [
    { key: 'code', header: t('app.intel.rules.code'), rowHeader: true, cell: (r) => <code dir="ltr">{r.rule_code}</code> },
    { key: 'name', header: t('app.intel.rules.name'), cell: (r) => r.name },
    { key: 'match', header: t('app.intel.rules.match'), cell: (r) => (r.match_kind === 'keywords' ? (r.keywords ?? []).join(', ') : <code dir="ltr">{r.pattern}</code>) },
    { key: 'threshold', header: t('app.intel.rules.threshold'), cell: (r) => t('app.intel.rules.thresholdValue', { count: r.min_sightings, minutes: fmt.number(r.window_minutes) }) },
    { key: 'severity', header: t('app.intel.alerts.severity'), cell: (r) => <SeverityBadge severity={r.severity} /> },
    { key: 'status', header: t('app.common.status'), cell: (r) => <StatusTag status={r.status} /> },
    ...(write ? [{ key: 'actions', header: t('app.common.actions'), cell: (r: ThreatRule) => (
      <div className="cp-row">
        {r.status === 'draft' && <Button size="small" loading={act.busy} onClick={() => void activate(r)}>{t('app.intel.rules.activate')}</Button>}
        {r.status !== 'retired' && (
          <ConfirmAction triggerLabel={t('app.intel.rules.retire')} triggerVariant="secondary" tone="danger" title={t('app.intel.rules.retireTitle', { code: r.rule_code })}
            description={t('app.intel.rules.retireHelp')} confirmLabel={t('app.intel.rules.retire')}
            onConfirm={async (reason) => {
              await api.post('/intelligence/threat-rules/{ruleId}/retirement', { path: { ruleId: r.id }, body: { reason } });
              toast.show({ message: t('app.intel.rules.retired', { code: r.rule_code }), tone: 'success' }); list.reload();
            }} />
        )}
        {r.status === 'draft' && r.created_by === me.user.id && <span className="cp-muted">{t('app.intel.rules.yours')}</span>}
      </div>) }] : []),
  ];
  return (
    <section className="cp-stack" aria-labelledby="cp-rules">
      <div className="cp-page__header">
        <h2 id="cp-rules">{t('app.intel.rules.title')}</h2>
        {write && !drafting && <Button onClick={() => setDrafting(true)}>{t('app.intel.rules.draft')}</Button>}
      </div>
      <p className="cp-muted">{t('app.intel.rules.intro')}</p>
      {drafting && <RuleForm onDone={() => { setDrafting(false); list.reload(); }} />}
      <Select label={t('app.common.status')} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}
        options={[{ value: '', label: t('app.common.all') }, ...RULE_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))]} />
      {act.error !== null && <ProblemNotice error={act.error} />}
      {list.error ? <ProblemNotice error={list.error} /> : (
        <Table caption={t('app.intel.rules.title')} columns={columns} rows={list.items} rowKey={(r) => r.id} loading={list.loading} pagination={list.pagination} empty={t('app.intel.rules.empty')} />
      )}
    </section>
  );
}

function RuleForm({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api, workspaceId } = useSession();
  const toast = useToast();
  const [f, setF] = useState({ rule_code: '', name: '', keywords: '', pattern: '', max_credibility: '', min_sightings: '1', window_minutes: '1440', confidence: '50' });
  const [kind, setKind] = useState<'keywords' | 'pattern'>('keywords');
  const [type, setType] = useState<IndicatorType | ''>('');
  const [severity, setSeverity] = useState<(typeof ALERT_SEVERITIES)[number]>('medium');
  const act = useAction();
  const ids = { rule_code: 'cp-rule-code', name: 'cp-rule-name', indicator_type: 'cp-rule-type', keywords: 'cp-rule-keywords', pattern: 'cp-rule-pattern',
    max_credibility: 'cp-rule-cred', min_sightings: 'cp-rule-min', window_minutes: 'cp-rule-window', confidence: 'cp-rule-conf', severity: 'cp-rule-sev' };
  const errors = useFormErrors(act.error, ids);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const [dry, setDry] = useState<DryRunResult | null>(null);
  const trial = useAction();
  const trialErrors = useFormErrors(trial.error, ids);
  async function tryIt() {
    setDry(null);
    await trial.run(async () => {
      setDry(await api.post('/intelligence/threat-rules/dry-run', { body: {
        match_kind: kind, ...(kind === 'keywords' ? { keywords: terms(f.keywords) } : { pattern: f.pattern }),
        ...(f.max_credibility ? { max_credibility: Number(f.max_credibility) } : {}),
        min_sightings: Number(f.min_sightings), window_minutes: Number(f.window_minutes), days: 30,
      } }));
    });
  }
  async function submit() {
    if (await act.run(async () => {
      await api.post('/intelligence/threat-rules', { body: {
        workspace_id: workspaceId!, rule_code: f.rule_code.trim().toUpperCase(), name: f.name.trim(), indicator_type: type as IndicatorType, match_kind: kind,
        ...(kind === 'keywords' ? { keywords: terms(f.keywords) } : { pattern: f.pattern }),
        ...(f.max_credibility ? { max_credibility: Number(f.max_credibility) } : {}),
        min_sightings: Number(f.min_sightings), window_minutes: Number(f.window_minutes), confidence: Number(f.confidence), severity,
      } });
    })) { toast.show({ message: t('app.intel.rules.drafted'), tone: 'success' }); onDone(); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-rule-new" className="cp-panel">
      <h3 id="cp-rule-new">{t('app.intel.rules.draftTitle')}</h3>
      <TextField id={ids.rule_code} label={t('app.intel.rules.code')} hint={t('app.intel.rules.codeHint')} required dir="ltr" value={f.rule_code} error={errors.fieldError('rule_code')} onChange={set('rule_code')} />
      <TextField id={ids.name} label={t('app.intel.rules.name')} required value={f.name} error={errors.fieldError('name')} onChange={set('name')} />
      <Select id={ids.indicator_type} label={t('app.intel.threats.type')} required value={type} placeholder={t('app.intel.threats.chooseType')} error={errors.fieldError('indicator_type')}
        onChange={(e) => setType(e.target.value as IndicatorType)} options={INDICATOR_TYPES.map((s) => ({ value: s, label: label('indicatorType', s) }))} />
      <RadioGroup id="cp-rule-kind" label={t('app.intel.rules.match')} inline value={kind} onChange={(v) => setKind(v as typeof kind)}
        options={[{ value: 'keywords', label: t('app.intel.rules.byKeywords') }, { value: 'pattern', label: t('app.intel.rules.byPattern') }]} />
      {kind === 'keywords'
        ? <TextArea id={ids.keywords} label={t('app.intel.rules.keywords')} hint={t('app.intel.rules.keywordsHint')} required rows={2} value={f.keywords} error={errors.fieldError('keywords')} onChange={set('keywords')} />
        : <TextField id={ids.pattern} label={t('app.intel.rules.pattern')} hint={t('app.intel.rules.patternHint')} required dir="ltr" value={f.pattern} error={errors.fieldError('pattern')} onChange={set('pattern')} />}
      <TextField id={ids.max_credibility} label={t('app.intel.rules.maxCredibility')} hint={t('app.intel.rules.maxCredibilityHint')} type="number" min={1} max={6} value={f.max_credibility} error={errors.fieldError('max_credibility')} onChange={set('max_credibility')} />
      <TextField id={ids.min_sightings} label={t('app.intel.rules.minSightings')} required type="number" min={1} value={f.min_sightings} error={errors.fieldError('min_sightings')} onChange={set('min_sightings')} />
      <TextField id={ids.window_minutes} label={t('app.intel.rules.window')} required type="number" min={5} max={43200} value={f.window_minutes} error={errors.fieldError('window_minutes')} onChange={set('window_minutes')} />
      <TextField id={ids.confidence} label={t('app.intel.threats.confidence')} required type="number" min={0} max={100} value={f.confidence} error={errors.fieldError('confidence')} onChange={set('confidence')} />
      <Select id={ids.severity} label={t('app.intel.alerts.severity')} value={severity} onChange={(e) => setSeverity(e.target.value as typeof severity)}
        options={ALERT_SEVERITIES.map((s) => ({ value: s, label: label('alertSeverity', s) }))} />
      <div className="cp-row">
        <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.rules.draft')}</Button>
        <Button variant="secondary" loading={trial.busy} onClick={() => void tryIt()}>{t('app.intel.rules.dryRun')}</Button>
        <Button onClick={onDone} disabled={act.busy}>{t('app.common.cancel')}</Button>
      </div>
      {trial.error !== null && <ProblemNotice error={trial.error} title={t(trialErrors.summary.length ? 'app.intel.rules.dryRunInvalid' : 'app.intel.rules.dryRunFailed')} />}
      {dry && <DryRunPanel result={dry} />}
    </Form>
  );
}

type DryRunResult = components['schemas']['ThreatRuleDryRunResult'];

/** What the draft would have raised over the last 30 days: counts, a chart by day with its table, and whether the scan was cut short. */
function DryRunPanel({ result }: { result: DryRunResult }) {
  const { t, fmt } = useI18n();
  const today = fmt.dayKey(Date.now());
  const days = lastDays(today, result.days);
  const byDay = new Map(result.alerts_by_day.map((d) => [d.day, d.alerts]));
  return (
    <section className="cp-stack" aria-labelledby="cp-rule-dry">
      <h4 id="cp-rule-dry">{t('app.intel.rules.dryRunTitle', { days: result.days })}</h4>
      <p role="status">{t('app.intel.rules.dryRunSummary', { scanned: fmt.number(result.observations_scanned), matched: fmt.number(result.observations_matched), alerts: result.alerts })}</p>
      {result.capped && <p className="cp-muted">{t('app.intel.rules.dryRunCapped')}</p>}
      <BarChart title={t('app.intel.rules.dryRunChart')} categories={days} categoryKind="day" integer
        series={[{ id: 'alerts', label: t('app.intel.rules.dryRunAlerts'), values: days.map((d) => byDay.get(d) ?? 0) }]}
        tableCaption={t('app.intel.rules.dryRunChart')} />
      <p className="cp-muted">{t('app.intel.rules.dryRunNote')}</p>
    </section>
  );
}

/** One indicator: its sightings and alerts; analysts and incident coordinators change its status (with a reason) or confidence. */
export function IndicatorDetailScreen() {
  const { t } = useI18n();
  const label = useLabel();
  const { indicatorId = '' } = useParams();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const q = useQuery((signal) => api.get('/intelligence/threat-indicators/{indicatorId}', { path: { indicatorId }, signal }), [indicatorId, nonce]);
  const [next, setNext] = useState<IndicatorStatus | ''>('');
  const [reason, setReason] = useState('');
  const act = useAction();
  const errors = useFormErrors(act.error, { status: 'cp-ind-status', reason: 'cp-ind-reason' });
  if (q.error) return isApiError(q.error) && q.error.status === 404 ? <NotFoundScreenBody /> : <Page title={t('app.intel.threats.title')}><ProblemNotice error={q.error} /></Page>;
  if (!q.data) return <Page title={t('app.intel.threats.title')}><Loading /></Page>;
  const i = q.data;
  async function change() {
    if (await act.run(async () => {
      await api.patch('/intelligence/threat-indicators/{indicatorId}', { path: { indicatorId }, body: { status: next as IndicatorStatus, reason: reason.trim() } });
    })) { toast.show({ message: t('app.intel.threats.changed'), tone: 'success' }); setReason(''); setNext(''); setNonce((n) => n + 1); }
  }
  return (
    <Page title={i.value}>
      <p className="cp-breadcrumb"><AppLink to="/intelligence/threats">{t('app.intel.threats.back')}</AppLink></p>
      <Facts items={[
        [t('app.common.status'), <StatusTag status={i.status} />],
        [t('app.intel.threats.type'), label('indicatorType', i.indicator_type)],
        [t('app.intel.threats.origin'), label('indicatorOrigin', i.origin)],
        [t('app.intel.threats.confidence'), `${i.confidence}`],
        [t('app.intel.threats.sightings'), `${i.sightings}`],
        [t('app.intel.threats.firstSeen'), <When value={i.first_seen} />],
        [t('app.intel.threats.lastSeen'), <When value={i.last_seen} />],
        !!i.description && [t('app.intel.threats.description'), i.description],
        !!i.status_reason && [t('app.intel.threats.statusReason'), <>{i.status_reason} · <Id value={i.status_changed_by} /> <When value={i.status_changed_at} /></>],
      ]} />
      <DataCard title={t('app.intel.threats.alerts')} query={{ ...q, data: i.alerts }} empty={(d) => d.length === 0}>
        {(d) => (
          <ul className="cp-list">
            {d.map((a) => (
              <li key={a.id}>
                <SeverityBadge severity={a.severity} /> {a.title} <StatusTag status={a.status} /> <When value={a.created_at} />
                {a.escalated_incident_id && <> <AppLink to={`/incidents/${a.escalated_incident_id}`}>{t('app.intel.alerts.incident')}</AppLink></>}
                {a.escalated_case_id && <> <AppLink to={`/intelligence/cases/${a.escalated_case_id}`}>{t('app.intel.alerts.case')}</AppLink></>}
              </li>
            ))}
          </ul>
        )}
      </DataCard>
      <DataCard title={t('app.intel.threats.recentSightings')} query={{ ...q, data: i.recent_sightings }} empty={(d) => d.length === 0}>
        {(d) => (
          <ul className="cp-list">
            {d.map((s) => <li key={s.id}><When value={s.seen_at} /> <code dir="ltr">{s.rule_code}</code>{s.observation_id ? null : <> {t('app.intel.threats.removedByRetention')}</>}</li>)}
          </ul>
        )}
      </DataCard>
      {can('updateThreatIndicator') && i.status !== 'false_positive' && (
        <Form onSubmit={() => void change()} errors={errors} aria-labelledby="cp-ind-change" className="cp-panel">
          <h2 id="cp-ind-change">{t('app.intel.threats.changeStatus')}</h2>
          <Select id="cp-ind-status" label={t('app.common.status')} required value={next} placeholder={t('app.intel.threats.chooseStatus')} error={errors.fieldError('status')}
            onChange={(e) => setNext(e.target.value as IndicatorStatus)} options={INDICATOR_STATUSES.filter((s) => s !== i.status).map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} />
          {next === 'false_positive' && <p className="cp-explain">{t('app.intel.threats.falsePositiveFinal')}</p>}
          <TextArea id="cp-ind-reason" label={t('ui.confirm.reasonLabel')} required rows={2} value={reason} error={errors.fieldError('reason')} onChange={(e) => setReason(e.target.value)} />
          <Button type="submit" loading={act.busy}>{t('app.intel.threats.change')}</Button>
        </Form>
      )}
    </Page>
  );
}
