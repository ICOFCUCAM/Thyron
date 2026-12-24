import { Badge, BarChart, Button, DateField, Form, KpiRow, KpiTile, Select, Table, TextField, useI18n, useToast } from '@thyron/ui';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useSession } from '../../app/session.js';
import { ActionForm } from '../../components/ActionForm.js';
import { Facts, Loading, PageHeader, Section } from '../../components/Layout.js';
import { LoadError } from '../../components/Problem.js';
import { all, useLoad } from '../../lib/load.js';
import type { BusinessReview, CustomerHealth, Pilot, PilotCriterion, Tenant } from '../../lib/types.js';
import { daysAgo, DOC_LANGUAGES, savePdf } from './pdf.js';

const METRICS = ['alerts_triaged', 'alert_triage_hours_median', 'approval_hours_median', 'publications', 'incidents_handled',
  'incident_resolution_hours_median', 'active_people', 'sources_registered', 'connected_accounts'] as const;
const BAND_TONE = { healthy: 'success', watch: 'warning', at_risk: 'danger', no_data: 'neutral' } as const;

function DocLanguage({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const { t, fmt } = useI18n();
  return (
    <Select id={id} label={t('ga.success.docLanguage')} value={value} placeholder={t('ga.form.choose')} onChange={(e) => onChange(e.target.value)}
      options={DOC_LANGUAGES.map((l) => ({ value: l, label: fmt.displayName(l, 'language') }))} />
  );
}

/**
 * A customer's success for THYRON commercial administrators (M22): its health
 * score with every component explained (review item 236), its guided pilot
 * with criteria measured from product data (item 231), and its business
 * review from its own records (item 237). Reading them is audited.
 */
export function TenantSuccessPage() {
  const { tenantId = '' } = useParams();
  const { api } = useSession();
  const { t } = useI18n();
  const loaded = useLoad(async () => (await all(api.paginate('/global/tenants'))).find((x) => x.id === tenantId), [tenantId]);
  const tenant = loaded.data as Tenant | undefined;
  const name = tenant?.legal_name ?? t('ga.tenants.one');
  useEffect(() => { document.title = `${t('ga.success.tenantTitle', { name })} · ${t('ga.brand.title')}`; }, [name, t]);
  return (
    <div className="ga-page" aria-busy={loaded.loading}>
      <PageHeader title={t('ga.success.tenantTitle', { name })} intro={t('ga.success.tenantIntro')}
        crumbs={[{ label: t('ga.nav.tenants'), href: '/tenants' }, { label: name, href: `/tenants/${tenantId}` }, { label: t('ga.nav.success') }]} />
      {loaded.loading && !loaded.data && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {tenant && (
        <>
          <Health tenant={tenant} />
          <PilotCriteria tenant={tenant} />
          <Review tenant={tenant} />
        </>
      )}
    </div>
  );
}

function Health({ tenant }: { tenant: Tenant }) {
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const q = useLoad(async () => api.get('/global/tenants/{tenantId}/health', { path: { tenantId: tenant.id } }), [tenant.id]);
  const h = q.data as CustomerHealth | undefined;
  return (
    <Section id="ga-health" title={t('ga.health.title')}>
      {q.error !== null ? <LoadError error={q.error} onRetry={q.reload} /> : !h ? <Loading /> : (
        <>
          <p>
            <Badge tone={BAND_TONE[h.band]}>{t(`ga.health.band.${h.band}`)}</Badge>{' '}
            {h.score !== null && h.score !== undefined ? t('ga.health.score', { n: fmt.number(h.score, { maximumFractionDigits: 0 }) }) : t('ga.health.noScore')}
          </p>
          <p className="ga-muted">{h.explanation}</p>
          <Table caption={t('ga.health.components')} rows={h.components} rowKey={(c) => c.code}
            columns={[
              { key: 'code', header: t('ga.health.component'), rowHeader: true, cell: (c) => t(`ga.health.code.${c.code}`) },
              { key: 'score', header: t('ga.health.componentScore'), align: 'end', cell: (c) => (c.score === null ? t('ga.health.noData') : fmt.number(c.score, { maximumFractionDigits: 0 })) },
              { key: 'weight', header: t('ga.health.weight'), align: 'end', cell: (c) => fmt.number(c.weight) },
              { key: 'why', header: t('ga.health.why'), cell: (c) => c.explanation },
            ]} />
          <p className="ga-muted">{t('ga.health.staffOnly')}</p>
        </>
      )}
    </Section>
  );
}

function PilotCriteria({ tenant }: { tenant: Tenant }) {
  const { api } = useSession();
  const { t } = useI18n();
  const q = useLoad(async () => {
    const pilots = await all(api.paginate('/global/pilots', { query: { tenant_id: tenant.id } }));
    return Promise.all((pilots as Pilot[]).map((p) => api.get('/global/pilots/{pilotId}', { path: { pilotId: p.id } })));
  }, [tenant.id]);
  return (
    <Section id="ga-pilot-criteria" title={t('ga.success.pilotCriteria')}>
      {q.error !== null ? <LoadError error={q.error} onRetry={q.reload} /> : !q.data ? <Loading /> : q.data.length === 0 ? <p>{t('ga.pilots.none')}</p>
        : q.data.map((p) => <OnePilot key={p.id} pilot={p as Pilot} onChanged={q.reload} />)}
    </Section>
  );
}

function OnePilot({ pilot: p, onChanged }: { pilot: Pilot; onChanged: () => void }) {
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const toast = useToast();
  const [language, setLanguage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const criteria = ((p as { criteria?: PilotCriterion[] }).criteria ?? []);
  async function measure() {
    setBusy(true); setError(null);
    try {
      const r = await api.post('/global/pilots/{pilotId}/measure', { path: { pilotId: p.id } });
      toast.show({ message: t('ga.success.measured', { n: fmt.number(r.criteria_measured) }), tone: 'success' });
      onChanged();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  async function report() {
    setError(null);
    try { savePdf(await api.get('/global/pilots/{pilotId}/report', { path: { pilotId: p.id }, query: { language } }), `pilot-review-${p.period_start}.pdf`); } catch (e) { setError(e); }
  }
  return (
    <div className="ga-stack">
      <h3>{t('ga.success.pilotPeriod', { from: fmt.calendarDate(p.period_start), to: fmt.calendarDate(p.period_end) })}</h3>
      <Table caption={t('ga.success.criteria')} rows={criteria} rowKey={(c) => c.id} empty={t('ga.success.noCriteria')}
        columns={[
          { key: 'criterion', header: t('ga.success.criterion'), rowHeader: true, cell: (c) => c.criterion },
          { key: 'metric', header: t('ga.success.metric'), cell: (c) => (c.metric ? t(`ga.successMetric.${c.metric}`) : t('ga.success.manual')) },
          { key: 'target', header: t('ga.success.target'), align: 'end', cell: (c) => (c.target_value !== null && c.target_value !== undefined ? fmt.number(c.target_value) : c.target) },
          { key: 'owner', header: t('ga.success.owner'), cell: (c) => (c.owner_party ? `${t(`ga.success.party.${c.owner_party}`)}${c.owner_name ? ` · ${c.owner_name}` : ''}` : '—') },
          { key: 'due', header: t('ga.success.due'), cell: (c) => (c.due_on ? fmt.calendarDate(c.due_on) : '—') },
          { key: 'measured', header: t('ga.success.measuredValue'), align: 'end', cell: (c) => (c.measured_value !== null && c.measured_value !== undefined ? fmt.number(c.measured_value) : c.measured_result ?? '—') },
          { key: 'met', header: t('ga.success.met'), cell: (c) => (c.met === null || c.met === undefined ? '—' : c.met ? <Badge tone="success">{t('ga.common.yes')}</Badge> : <Badge tone="danger">{t('ga.common.no')}</Badge>) },
        ]} />
      <div className="ga-actions">
        <AddCriterion pilot={p} onDone={onChanged} />
        <Button variant="secondary" loading={busy} onClick={() => void measure()}>{t('ga.success.measure')}</Button>
        <DocLanguage id={`ga-pilot-lang-${p.id}`} value={language} onChange={setLanguage} />
        <Button variant="secondary" disabled={!language} onClick={() => void report()}>{t('ga.success.pilotReport')}</Button>
      </div>
      {error !== null && <LoadError error={error} />}
    </div>
  );
}

function AddCriterion({ pilot, onDone }: { pilot: Pilot; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const empty = { criterion: '', measure: '', target: '', metric: '', value: '', party: '', owner: '', due: '' };
  const [f, setF] = useState(empty);
  const b = `ga-crit-${pilot.id.slice(0, 8)}`;
  const ids = { criterion: `${b}-c`, measure: `${b}-m`, target: `${b}-t`, metric: `${b}-k`, target_value: `${b}-v`, owner_party: `${b}-p`, owner_name: `${b}-o`, due_on: `${b}-d` };
  return (
    <ActionForm triggerLabel={t('ga.success.addCriterion')} title={t('ga.success.addCriterion')} description={t('ga.success.addCriterionHint')} submitLabel={t('ga.success.addCriterion')}
      reason="none" fields={ids} onOpen={() => setF(empty)} onDone={onDone}
      validate={() => ({
        criterion: f.criterion.trim().length >= 2 ? undefined : t('ga.form.required'), measure: f.measure.trim().length >= 2 ? undefined : t('ga.form.required'),
        target: f.target.trim() ? undefined : t('ga.form.required'), target_value: !f.metric || f.value.trim() !== '' ? undefined : t('ga.success.valueRequired'),
        owner_name: !f.party || f.owner.trim().length >= 2 ? undefined : t('ga.success.ownerRequired'),
      })}
      onSubmit={async () => {
        await api.post('/global/pilots/{pilotId}/criteria', { path: { pilotId: pilot.id }, body: {
          criterion: f.criterion.trim(), measure: f.measure.trim(), target: f.target.trim(),
          ...(f.metric ? { metric: f.metric as (typeof METRICS)[number], target_value: Number(f.value) } : {}),
          ...(f.party ? { owner_party: f.party as 'customer' | 'thyron', owner_name: f.owner.trim() } : {}), ...(f.due ? { due_on: f.due } : {}) } });
      }}>
      {(errors) => (
        <>
          <TextField id={ids.criterion} label={t('ga.success.criterion')} required value={f.criterion} onChange={(e) => setF({ ...f, criterion: e.target.value })} error={errors.fieldError('criterion')} />
          <TextField id={ids.measure} label={t('ga.success.measureText')} required value={f.measure} onChange={(e) => setF({ ...f, measure: e.target.value })} error={errors.fieldError('measure')} />
          <TextField id={ids.target} label={t('ga.success.targetText')} required value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })} error={errors.fieldError('target')} />
          <Select id={ids.metric} label={t('ga.success.metric')} hint={t('ga.success.metricHint')} value={f.metric} placeholder={t('ga.success.manual')} onChange={(e) => setF({ ...f, metric: e.target.value })}
            options={METRICS.map((m) => ({ value: m, label: t(`ga.successMetric.${m}`) }))} error={errors.fieldError('metric')} />
          {f.metric && <TextField id={ids.target_value} type="number" inputMode="decimal" label={t('ga.success.targetValue')} required value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} error={errors.fieldError('target_value')} />}
          <Select id={ids.owner_party} label={t('ga.success.owner')} value={f.party} placeholder={t('ga.form.choose')} onChange={(e) => setF({ ...f, party: e.target.value })}
            options={(['customer', 'thyron'] as const).map((x) => ({ value: x, label: t(`ga.success.party.${x}`) }))} error={errors.fieldError('owner_party')} />
          {f.party && <TextField id={ids.owner_name} label={t('ga.success.ownerName')} required value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })} error={errors.fieldError('owner_name')} />}
          <DateField id={ids.due_on} label={t('ga.success.due')} value={f.due} onChange={(v) => setF({ ...f, due: v })} error={errors.fieldError('due_on')} />
        </>
      )}
    </ActionForm>
  );
}

const REVIEW = ['alerts_triaged', 'publications', 'incidents_handled', 'active_people'] as const;

function Review({ tenant }: { tenant: Tenant }) {
  const { api } = useSession();
  const { t } = useI18n();
  const [from, setFrom] = useState(daysAgo(90));
  const [to, setTo] = useState(daysAgo(-1));
  const [applied, setApplied] = useState({ from, to });
  const [language, setLanguage] = useState('');
  const [error, setError] = useState<unknown>(null);
  const q = useLoad(async () => api.get('/global/tenants/{tenantId}/business-review', { path: { tenantId: tenant.id }, query: applied }), [tenant.id, applied.from, applied.to]);
  const r = q.data as BusinessReview | undefined;
  async function pdf() {
    setError(null);
    try { savePdf(await api.get('/global/tenants/{tenantId}/business-review/pdf', { path: { tenantId: tenant.id }, query: { ...applied, language } }), `business-review-${applied.from}.pdf`); }
    catch (e) { setError(e); }
  }
  const totals = (r?.totals ?? {}) as Record<string, number | null>;
  const prev = (r?.previous_period.totals ?? {}) as Record<string, number | null>;
  const months = (r?.months ?? []) as unknown as (Record<string, number | null> & { month: string })[];
  return (
    <Section id="ga-review" title={t('ga.success.review')}>
      <Form onSubmit={() => setApplied({ from, to })} className="ga-actions" aria-label={t('ga.success.period')}>
        <DateField id="ga-qbr-from" label={t('ga.success.from')} value={from} onChange={setFrom} />
        <DateField id="ga-qbr-to" label={t('ga.success.to')} hint={t('ga.success.toHint')} value={to} onChange={setTo} />
        <Button type="submit" variant="secondary">{t('ga.success.show')}</Button>
      </Form>
      {q.error !== null ? <LoadError error={q.error} onRetry={q.reload} /> : !r ? <Loading /> : (
        <>
          <KpiRow label={t('ga.success.keyFigures')}>
            {REVIEW.map((m, i) => <KpiTile key={m} label={t(`ga.successMetric.${m}`)} value={totals[m] ?? null} previous={prev[m] ?? null} goodDirection="none" slot={i} comparison={t('ga.success.againstPrevious')} />)}
          </KpiRow>
          <BarChart title={t('ga.success.byMonth')} headingLevel={3} integer categories={months.map((m) => m.month)} categoryKind="label"
            series={REVIEW.slice(0, 3).map((m, i) => ({ id: m, label: t(`ga.successMetric.${m}`), slot: i, values: months.map((x) => x[m] ?? null) }))}
            emptyTitle={t('ga.success.noActivity')} tableCaption={t('ga.success.byMonth')} />
          <Facts items={[{ label: t('ga.success.benchmarks'), value: t('ga.success.noBenchmarks') }]} />
        </>
      )}
      <div className="ga-actions">
        <DocLanguage id="ga-qbr-lang" value={language} onChange={setLanguage} />
        <Button variant="secondary" disabled={!language} onClick={() => void pdf()}>{t('ga.success.reviewPdf')}</Button>
      </div>
      {error !== null && <LoadError error={error} />}
    </Section>
  );
}
