import { Badge, Select, StatusTag, Table, TextField, useI18n } from '@thyron/ui';
import { FALLBACK_LANGUAGE } from '@thyron/web-core';
import { useState } from 'react';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { useLoad } from '../lib/load.js';
import type { EditionServiceLevel, ReliabilityRun } from '../lib/types.js';

export const RUN_KINDS = ['restore_test', 'chaos', 'synthetic', 'canary'] as const;
export const EDITIONS = ['institutional', 'enterprise', 'agency', 'national', 'sovereign'] as const;
const PRIORITIES = ['sev1', 'sev2', 'sev3', 'sev4'] as const;
const COVERAGE = ['business_hours', 'extended_hours', '24x7'] as const;
type Kind = (typeof RUN_KINDS)[number];

/**
 * Reliability (M22): the latest result of every scheduled check (restore
 * tests, chaos experiments, synthetic journeys, canary analyses), their
 * history, the service levels per edition (placeholders until the owner
 * approves them, two-person rule) and the customers' monthly reports.
 */
export function Reliability() {
  const { t } = useI18n();
  return (
    <div className="ga-page">
      <PageHeader title={t('ga.rel.title')} intro={t('ga.rel.intro')} />
      <Checks />
      <Runs />
      <ServiceLevels />
      <Reports />
    </div>
  );
}

function ratio(passed: number, runs: number, fmt: ReturnType<typeof useI18n>['fmt']) {
  return runs > 0 ? fmt.percent(passed / runs, 1) : '—';
}

function Checks() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const loaded = useLoad(() => api.get('/global/reliability/summary'));
  return (
    <Section id="ga-rel-checks" title={t('ga.rel.checks')}>
      <p>{t('ga.rel.checksIntro')}</p>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.rel.checks')} rows={loaded.data ?? []} rowKey={(c) => `${c.kind}/${c.check_name}/${c.environment}`} loading={loaded.loading} empty={t('ga.rel.noChecks')}
        columns={[
          { key: 'check', header: t('ga.rel.check'), rowHeader: true, cell: (c) => <><Code>{c.check_name}</Code> <span className="ga-muted">{t(`ga.rel.kind.${c.kind}`)}</span></> },
          { key: 'env', header: t('ga.rel.environment'), cell: (c) => t(`ga.rel.env.${c.environment}`) },
          { key: 'result', header: t('ga.rel.lastResult'), cell: (c) => <StatusTag status={c.last_result} /> },
          { key: 'at', header: t('ga.rel.lastRun'), cell: (c) => fmt.dateTime(c.last_finished_at, 'medium', 'short') },
          { key: 'success', header: t('ga.rel.lastSuccess'), cell: (c) => (c.last_success_at ? fmt.dateTime(c.last_success_at, 'medium', 'short') : '—') },
          { key: 'rate', header: t('ga.rel.passRate'), cell: (c) => t('ga.rel.passOf', { rate: ratio(c.passed_30d, c.runs_30d, fmt), runs: fmt.number(c.runs_30d) }) },
        ]} />
    </Section>
  );
}

function measures(r: ReliabilityRun, fmt: ReturnType<typeof useI18n>['fmt']) {
  const m = Object.entries(r.measurements ?? {}).filter(([, v]) => typeof v === 'number');
  return m.length ? m.map(([k, v]) => `${k} ${fmt.number(v as number)}`).join(' · ') : '—';
}

function Runs() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const [kind, setKind] = useState<Kind | ''>('restore_test');
  const loaded = useLoad(async () => {
    const out: ReliabilityRun[] = [];
    for await (const r of api.paginate('/global/reliability/runs', { query: kind ? { kind } : {} })) { out.push(r); if (out.length >= 100) break; }
    return out;
  }, [kind]);
  return (
    <Section id="ga-rel-runs" title={t('ga.rel.runs')}>
      <p>{t('ga.rel.runsIntro')}</p>
      <Select id="ga-rel-kind" label={t('ga.rel.kindLabel')} value={kind} onChange={(e) => setKind(e.target.value as Kind | '')} placeholder={t('ga.rules.filterAll')}
        options={RUN_KINDS.map((k) => ({ value: k, label: t(`ga.rel.kind.${k}`) }))} />
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.rel.runs')} rows={loaded.data ?? []} rowKey={(r) => r.id} loading={loaded.loading} empty={t('ga.rel.noRuns')}
        columns={[
          { key: 'at', header: t('ga.rel.finished'), rowHeader: true, cell: (r) => fmt.dateTime(r.finished_at, 'medium', 'short') },
          { key: 'check', header: t('ga.rel.check'), cell: (r) => <Code>{r.check_name}</Code> },
          { key: 'env', header: t('ga.rel.environment'), cell: (r) => t(`ga.rel.env.${r.environment}`) },
          { key: 'result', header: t('ga.rel.result'), cell: (r) => <StatusTag status={r.result} /> },
          { key: 'duration', header: t('ga.rel.duration'), cell: (r) => t('ga.rel.seconds', { n: fmt.number(Math.round((r.duration_ms ?? 0) / 100) / 10) }) },
          { key: 'measures', header: t('ga.rel.measurements'), cell: (r) => <span dir="ltr" className="ga-code">{measures(r, fmt)}</span> },
          { key: 'detail', header: t('ga.rel.detail'), cell: (r) => (r.detail ? <span lang={FALLBACK_LANGUAGE} dir="ltr">{r.detail}</span> : '—') },
        ]} />
    </Section>
  );
}

function minutes(m: Record<string, number> | undefined, fmt: ReturnType<typeof useI18n>['fmt'], t: ReturnType<typeof useI18n>['t']) {
  if (!m) return '—';
  return PRIORITIES.filter((p) => typeof m[p] === 'number').map((p) => `${t(`ga.sup.priority.${p}`)} ${t('ga.rel.min', { n: fmt.number(m[p]!) })}`).join(' · ') || '—';
}

function ServiceLevels() {
  const { t, fmt } = useI18n();
  const { api, role } = useSession();
  const loaded = useLoad(() => api.get('/global/service-levels'));
  const rows = (loaded.data ?? []).filter((l) => l.status !== 'superseded' && l.status !== 'withdrawn');
  return (
    <Section id="ga-rel-levels" title={t('ga.rel.levels')} actions={can.superOnly(role) && loaded.data && <Propose onDone={loaded.reload} />}>
      <p>{t('ga.rel.levelsIntro')}</p>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.rel.levels')} rows={rows} rowKey={(l) => l.id} loading={loaded.loading} empty={t('ga.rel.noLevels')}
        columns={[
          { key: 'edition', header: t('ga.rel.edition'), rowHeader: true, cell: (l) => t(`ga.rel.editionName.${l.edition}`) },
          { key: 'status', header: t('ga.field.status'), cell: (l) => <><StatusTag status={l.status} />{l.status === 'placeholder' && <> <Badge tone="neutral">{t('ga.rel.notPublished')}</Badge></>}</> },
          { key: 'objective', header: t('ga.rel.objective'), cell: (l) => fmt.percent(l.availability_objective, 3) },
          { key: 'response', header: t('ga.rel.response'), cell: (l) => minutes(l.response_minutes as Record<string, number>, fmt, t) },
          { key: 'coverage', header: t('ga.rel.coverage'), cell: (l) => (l.support_coverage ? t(`ga.rel.cov.${l.support_coverage}`) : '—') },
          { key: 'version', header: t('ga.rel.version'), cell: (l) => fmt.number(l.version) },
          { key: 'actions', header: t('ga.ops.actions'), cell: (l) => (l.status === 'proposed' && can.superOnly(role) ? <DecideLevel level={l} onDone={loaded.reload} /> : null) },
        ]} />
    </Section>
  );
}

function Propose({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [edition, setEdition] = useState('');
  const [objective, setObjective] = useState('');
  const [response, setResponse] = useState<Record<string, string>>({ sev1: '', sev2: '', sev3: '', sev4: '' });
  const [coverage, setCoverage] = useState('');
  const objectiveValue = Number(objective) / 100;
  return (
    <ActionForm triggerLabel={t('ga.rel.propose')} title={t('ga.rel.proposeTitle')} description={t('ga.rel.proposeHint')} submitLabel={t('ga.rel.propose')}
      fields={{ edition: 'ga-sl-edition', availability_objective: 'ga-sl-objective', response_minutes: 'ga-sl-sev1', support_coverage: 'ga-sl-coverage' }}
      onOpen={() => { setEdition(''); setObjective(''); setResponse({ sev1: '', sev2: '', sev3: '', sev4: '' }); setCoverage(''); }}
      validate={() => ({
        edition: edition ? undefined : t('ga.form.required'),
        availability_objective: objectiveValue > 0.9 && objectiveValue < 1 ? undefined : t('ga.rel.objectiveRange'),
        response_minutes: PRIORITIES.every((p) => Number(response[p]) >= 1) ? undefined : t('ga.form.required'),
        support_coverage: coverage ? undefined : t('ga.form.required'),
      })}
      onSubmit={async (reason) => {
        await api.post('/global/service-levels', { body: {
          edition: edition as (typeof EDITIONS)[number], availability_objective: objectiveValue, support_coverage: coverage as (typeof COVERAGE)[number], reason,
          response_minutes: { sev1: Number(response.sev1), sev2: Number(response.sev2), sev3: Number(response.sev3), sev4: Number(response.sev4) },
        } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id="ga-sl-edition" label={t('ga.rel.edition')} required value={edition} onChange={(e) => setEdition(e.target.value)} placeholder={t('ga.form.choose')}
            options={EDITIONS.map((e) => ({ value: e, label: t(`ga.rel.editionName.${e}`) }))} error={errors.fieldError('edition')} />
          <TextField id="ga-sl-objective" label={t('ga.rel.objectivePercent')} hint={t('ga.rel.objectiveHint')} required inputMode="decimal" dir="ltr" value={objective}
            onChange={(e) => setObjective(e.target.value)} error={errors.fieldError('availability_objective')} />
          <fieldset className="ga-fieldset">
            <legend>{t('ga.rel.response')}</legend>
            {PRIORITIES.map((p) => (
              <TextField key={p} id={`ga-sl-${p}`} label={t('ga.rel.responseFor', { priority: t(`ga.sup.priority.${p}`) })} required inputMode="numeric" dir="ltr" value={response[p]}
                onChange={(e) => setResponse((cur) => ({ ...cur, [p]: e.target.value }))} error={p === 'sev1' ? errors.fieldError('response_minutes') : undefined} />
            ))}
          </fieldset>
          <Select id="ga-sl-coverage" label={t('ga.rel.coverage')} required value={coverage} onChange={(e) => setCoverage(e.target.value)} placeholder={t('ga.form.choose')}
            options={COVERAGE.map((c) => ({ value: c, label: t(`ga.rel.cov.${c}`) }))} error={errors.fieldError('support_coverage')} />
        </>
      )}
    </ActionForm>
  );
}

function DecideLevel({ level, onDone }: { level: EditionServiceLevel; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [approve, setApprove] = useState('approve');
  return (
    <ActionForm triggerLabel={t('ga.ops.decide')} title={t('ga.rel.decideTitle', { edition: t(`ga.rel.editionName.${level.edition}`) })} description={t('ga.rel.decideHint')}
      submitLabel={t('ga.action.save')} fields={{ approve: 'ga-sl-approve' }} onOpen={() => setApprove('approve')}
      onSubmit={async (reason) => { await api.post('/global/service-levels/{levelId}/decision', { path: { levelId: level.id }, body: { approve: approve === 'approve', reason } }); }}
      onDone={onDone}>
      {() => (
        <Select id="ga-sl-approve" label={t('ga.ops.decision')} value={approve} onChange={(e) => setApprove(e.target.value)}
          options={[{ value: 'approve', label: t('ga.ops.approve') }, { value: 'withdraw', label: t('ga.rel.withdraw') }]} />
      )}
    </ActionForm>
  );
}

function Reports() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const loaded = useLoad(async () => {
    const out = [];
    for await (const r of api.paginate('/global/service-level-reports')) { out.push(r); if (out.length >= 200) break; }
    return out;
  });
  return (
    <Section id="ga-rel-reports" title={t('ga.rel.reports')}>
      <p>{t('ga.rel.reportsIntro')}</p>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.rel.reports')} rows={loaded.data ?? []} rowKey={(r) => r.id} loading={loaded.loading} empty={t('ga.rel.noReports')}
        columns={[
          { key: 'tenant', header: t('ga.ops.tenant'), rowHeader: true, cell: (r) => r.tenant_name ?? <Code>{r.tenant_id.slice(0, 8)}</Code> },
          { key: 'period', header: t('ga.rel.period'), cell: (r) => fmt.calendarDate(r.period_start, 'medium') },
          { key: 'edition', header: t('ga.rel.edition'), cell: (r) => t(`ga.rel.editionName.${r.edition}`) },
          { key: 'objective', header: t('ga.rel.objective'), cell: (r) => (r.availability_objective != null ? <>{fmt.percent(r.availability_objective, 3)} <StatusTag status={r.objective_status} /></> : '—') },
          { key: 'measured', header: t('ga.rel.measured'), cell: (r) => (r.measured_availability != null ? fmt.percent(r.measured_availability, 3) : t('ga.rel.notMeasured')) },
          { key: 'tickets', header: t('ga.rel.tickets'), cell: (r) => t('ga.rel.ticketsMet', { met: fmt.number(r.tickets_response_met ?? 0), responded: fmt.number(r.tickets_responded ?? 0), opened: fmt.number(r.tickets_opened ?? 0) }) },
          { key: 'incidents', header: t('ga.rel.incidents'), cell: (r) => fmt.number(r.status_incidents ?? 0) },
        ]} />
    </Section>
  );
}
