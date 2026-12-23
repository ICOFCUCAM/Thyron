import { DateField, Select, Table, TextField, useI18n, useToast } from '@thyron/ui';
import { isApiError } from '@thyron/web-core';
import { useState, type ReactNode } from 'react';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Facts, Loading, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, useLoad } from '../lib/load.js';
import { isCurrency, pct, toMinor } from '../lib/money.js';
import type { FinanceSettings, FinancialMetrics, FinancialScenario } from '../lib/types.js';

type Figure = FinancialMetrics['arr'];
type Fmt = ReturnType<typeof useI18n>['fmt'];

/** A figure: in the reporting currency when there is one (with what had no rate), else each currency on its own. */
function FigureValue({ f, reporting, fmt, t }: { f: Figure; reporting: string | null; fmt: Fmt; t: ReturnType<typeof useI18n>['t'] }): ReactNode {
  const by = Object.entries(f.by_currency ?? {});
  if (by.length === 0) return null;
  const each = by.map(([c, v]) => fmt.moneyMinor(v, c)).join(' · ');
  const unconverted = Object.entries(f.reporting?.unconverted ?? {});
  if (!reporting || f.reporting?.amount_minor === null || f.reporting?.amount_minor === undefined) return each;
  return (
    <>
      {fmt.moneyMinor(f.reporting.amount_minor, reporting)}
      {by.length > 1 && <span className="ga-muted"> ({each})</span>}
      {unconverted.length > 0 && <span className="ga-muted"> {t('ga.finance.unconverted', { list: unconverted.map(([c, v]) => fmt.moneyMinor(v, c)).join(' · ') })}</span>}
    </>
  );
}

function ReportingCurrency({ settings, onDone }: { settings: FinanceSettings; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const [cur, setCur] = useState('');
  return (
    <ActionForm triggerLabel={t('ga.finance.chooseCurrency')} title={t('ga.finance.chooseCurrency')} description={t('ga.finance.chooseCurrencyHint')}
      submitLabel={t('ga.finance.chooseCurrencySubmit')} fields={{ reporting_currency: 'ga-fin-cur' }} onOpen={() => setCur(settings.reporting_currency ?? '')}
      validate={() => ({ reporting_currency: isCurrency(cur.trim().toUpperCase()) ? undefined : t('ga.money.currencyHint') })}
      onSubmit={async (reason) => {
        await api.put('/global/finance/settings', { body: { reporting_currency: cur.trim().toUpperCase(), reason } });
        toast.show({ message: t('ga.finance.currencyChosen'), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => <TextField id="ga-fin-cur" label={t('ga.finance.reportingCurrency')} hint={t('ga.money.currencyHint')} required dir="ltr" value={cur}
        onChange={(e) => setCur(e.target.value)} error={errors.fieldError('reporting_currency')} />}
    </ActionForm>
  );
}

function AddRate({ onDone }: { onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const empty = { base: '', quote: '', rate: '', on: '', source: '' };
  const [f, setF] = useState(empty);
  const ids = { base_currency: 'ga-fx-base', quote_currency: 'ga-fx-quote', rate: 'ga-fx-rate', effective_on: 'ga-fx-on', source: 'ga-fx-src' };
  return (
    <ActionForm triggerLabel={t('ga.finance.addRate')} title={t('ga.finance.addRate')} description={t('ga.finance.addRateHint')} submitLabel={t('ga.finance.addRateSubmit')} reason="none"
      fields={ids} onOpen={() => setF(empty)}
      validate={() => ({ base_currency: isCurrency(f.base.trim().toUpperCase()) ? undefined : t('ga.money.currencyHint'),
        quote_currency: !isCurrency(f.quote.trim().toUpperCase()) ? t('ga.money.currencyHint') : f.quote.trim().toUpperCase() === f.base.trim().toUpperCase() ? t('ga.finance.sameCurrency') : undefined,
        rate: /^\d+([.,]\d+)?$/.test(f.rate.trim()) && Number(f.rate.replace(',', '.')) > 0 ? undefined : t('ga.finance.rateInvalid'),
        effective_on: f.on ? undefined : t('ga.form.required'), source: f.source.trim().length >= 2 ? undefined : t('ga.form.required') })}
      onSubmit={async () => {
        await api.post('/global/finance/exchange-rates', { body: { base_currency: f.base.trim().toUpperCase(), quote_currency: f.quote.trim().toUpperCase(),
          rate: Number(f.rate.replace(',', '.')), effective_on: f.on, source: f.source.trim() } });
        toast.show({ message: t('ga.finance.rateAdded'), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.base_currency} label={t('ga.finance.base')} required dir="ltr" value={f.base} onChange={(e) => setF({ ...f, base: e.target.value })} error={errors.fieldError('base_currency')} />
          <TextField id={ids.quote_currency} label={t('ga.finance.quote')} required dir="ltr" value={f.quote} onChange={(e) => setF({ ...f, quote: e.target.value })} error={errors.fieldError('quote_currency')} />
          <TextField id={ids.rate} label={t('ga.finance.rate')} hint={t('ga.finance.rateHint')} required inputMode="decimal" dir="ltr" value={f.rate}
            onChange={(e) => setF({ ...f, rate: e.target.value })} error={errors.fieldError('rate')} />
          <DateField id={ids.effective_on} label={t('ga.finance.effectiveOn')} required value={f.on} onChange={(v) => setF({ ...f, on: v })} error={errors.fieldError('effective_on')} />
          <TextField id={ids.source} label={t('ga.finance.source')} required value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} error={errors.fieldError('source')} />
        </>
      )}
    </ActionForm>
  );
}

function EditYear({ scenario, onDone }: { scenario: FinancialScenario; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const empty = { year: '', recurring: '', implementation: '', managed: '', margin: '', opex: '' };
  const [f, setF] = useState(empty);
  const cur = scenario.currency ?? '';
  const amount = (s: string) => (s.trim() === '' ? undefined : toMinor(s, cur));
  const ids = { year: `ga-sc-year-${scenario.code}`, recurring_licensing_minor: `ga-sc-rec-${scenario.code}`, implementation_minor: `ga-sc-impl-${scenario.code}`,
    managed_operations_minor: `ga-sc-ms-${scenario.code}`, gross_margin_pct: `ga-sc-gm-${scenario.code}`, operating_expenses_minor: `ga-sc-ox-${scenario.code}` };
  const bad = (s: string) => (s.trim() !== '' && toMinor(s, cur) === null ? t('ga.money.amountInvalid') : undefined);
  return (
    <ActionForm triggerLabel={t('ga.scenarios.edit')} triggerVariant="secondary" title={t('ga.scenarios.editTitle', { name: scenario.name ?? scenario.code })}
      description={t('ga.scenarios.editHint', { currency: cur })} submitLabel={t('ga.scenarios.editSubmit')} fields={ids} onOpen={() => setF(empty)}
      validate={() => ({ year: f.year ? undefined : t('ga.form.required'), recurring_licensing_minor: bad(f.recurring), implementation_minor: bad(f.implementation),
        managed_operations_minor: bad(f.managed), operating_expenses_minor: bad(f.opex),
        gross_margin_pct: f.margin.trim() !== '' && !(Number(f.margin) >= -100 && Number(f.margin) <= 100) ? t('ga.scenarios.marginInvalid') : undefined })}
      onSubmit={async (reason) => {
        await api.put('/global/finance/scenarios/{scenarioCode}/years/{year}', { path: { scenarioCode: scenario.code, year: Number(f.year) as never },
          body: { reason, ...(amount(f.recurring) !== undefined ? { recurring_licensing_minor: amount(f.recurring)! } : {}),
            ...(amount(f.implementation) !== undefined ? { implementation_minor: amount(f.implementation)! } : {}),
            ...(amount(f.managed) !== undefined ? { managed_operations_minor: amount(f.managed)! } : {}),
            ...(amount(f.opex) !== undefined ? { operating_expenses_minor: amount(f.opex)! } : {}),
            ...(f.margin.trim() !== '' ? { gross_margin_pct: Number(f.margin) } : {}) } });
        toast.show({ message: t('ga.scenarios.edited'), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.year} label={t('ga.scenarios.year')} required value={f.year} onChange={(e) => setF({ ...f, year: e.target.value })} placeholder={t('ga.form.choose')}
            options={scenario.years.map((y) => ({ value: String(y.year), label: t('ga.scenarios.yearN', { year: String(y.year) }) }))} error={errors.fieldError('year')} />
          <TextField id={ids.recurring_licensing_minor} label={t('ga.scenarios.recurring')} inputMode="decimal" dir="ltr" value={f.recurring} onChange={(e) => setF({ ...f, recurring: e.target.value })} error={errors.fieldError('recurring_licensing_minor')} />
          <TextField id={ids.implementation_minor} label={t('ga.scenarios.implementation')} inputMode="decimal" dir="ltr" value={f.implementation} onChange={(e) => setF({ ...f, implementation: e.target.value })} error={errors.fieldError('implementation_minor')} />
          <TextField id={ids.managed_operations_minor} label={t('ga.scenarios.managed')} inputMode="decimal" dir="ltr" value={f.managed} onChange={(e) => setF({ ...f, managed: e.target.value })} error={errors.fieldError('managed_operations_minor')} />
          <TextField id={ids.gross_margin_pct} label={t('ga.scenarios.margin')} inputMode="decimal" dir="ltr" value={f.margin} onChange={(e) => setF({ ...f, margin: e.target.value })} error={errors.fieldError('gross_margin_pct')} />
          <TextField id={ids.operating_expenses_minor} label={t('ga.scenarios.opex')} inputMode="decimal" dir="ltr" value={f.opex} onChange={(e) => setF({ ...f, opex: e.target.value })} error={errors.fieldError('operating_expenses_minor')} />
        </>
      )}
    </ActionForm>
  );
}

/**
 * The finance dashboard for THYRON commercial administrators (M18):
 * metrics worked out from the commercial records, receivables, currency
 * exposure against the deployment's reporting currency, exchange rates, and
 * the illustrative §12 scenario model.
 */
export function Finance() {
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const loaded = useLoad(async () => {
    const [settings, metrics, rates, scenarios] = await Promise.all([
      api.get('/global/finance/settings'), api.get('/global/finance/metrics'), all(api.paginate('/global/finance/exchange-rates')), all(api.paginate('/global/finance/scenarios')),
    ]);
    const exposure = settings.reporting_currency ? await api.get('/global/finance/currency-exposure').catch((e: unknown) => {
      if (isApiError(e) && e.code === 'finance.reporting_currency_not_set') return null;
      throw e;
    }) : null;
    return { settings, metrics, rates, scenarios, exposure };
  });
  const d = loaded.data;
  const header = <PageHeader title={t('ga.finance.title')} intro={t('ga.finance.intro')} />;
  if (loaded.loading && !d) return <>{header}<Loading /></>;
  if (loaded.error !== null || !d) return <>{header}<LoadError error={loaded.error} onRetry={loaded.reload} /></>;
  const m = d.metrics;
  const rc = d.settings.reporting_currency ?? null;
  const fig = (f: Figure) => <FigureValue f={f} reporting={rc} fmt={fmt} t={t} />;
  const share = (v: number | null | undefined) => (pct(v) === null ? null : `${fmt.number(pct(v)!)} %`);
  const margin = (x: unknown) => {
    const v = (x as { margin_pct?: number | null } | null)?.margin_pct;
    return v === null || v === undefined ? t('ga.finance.noCosts') : `${fmt.number(Math.round(v * 10) / 10)} %`;
  };
  const renewal = m.renewal as { due: number; renewed: number; rate: number | null };
  const attach = m.maintenance_attachment as { perpetual_licences: number; with_maintenance: number; rate: number | null };
  const conc = m.concentration as { top1_share: number; top5_share: number; hhi: number; customers: number } | null;
  const recv = m.receivables as { outstanding: Figure; overdue: Figure; ageing: Record<string, Figure> };
  return (
    <>
      {header}
      <Section id="ga-fin-settings" title={t('ga.finance.settings')} actions={<ReportingCurrency settings={d.settings} onDone={loaded.reload} />}>
        <Facts items={[
          { label: t('ga.finance.reportingCurrency'), value: rc ? <><Code>{rc}</Code> {fmt.displayName(rc, 'currency')}</> : t('ga.finance.noReportingCurrency') },
          { label: t('ga.finance.guidance'), value: (d.settings.pricing_guidance ?? []).map((g) => t(`ga.finance.guidance_${g.code}`, { low: fmt.number(g.low), high: fmt.number(g.high) })).join(' · ') },
        ]} />
        <Table caption={t('ga.finance.streamsCaption')} rows={d.settings.revenue_streams ?? []} rowKey={(r) => r.category}
          columns={[
            { key: 'cat', header: t('ga.field.category'), rowHeader: true, cell: (r) => t(`ga.valueCategory.${r.category}`) },
            { key: 'rec', header: t('ga.money.recognition'), cell: (r) => t(`ga.recognition.${r.recognition}`) },
            { key: 'note', header: t('ga.finance.reviewNote'), cell: (r) => r.review_note },
          ]} />
      </Section>
      <Section id="ga-fin-metrics" title={t('ga.finance.metrics')}>
        <p className="ga-muted">{t('ga.finance.metricsHint', { date: fmt.calendarDate(m.as_of) })}</p>
        <Facts items={[
          { label: t('ga.finance.arr'), value: fig(m.arr) }, { label: t('ga.finance.acv'), value: fig(m.acv) }, { label: t('ga.finance.tcv'), value: fig(m.tcv) },
          { label: t('ga.money.backlog'), value: fig(m.backlog) }, { label: t('ga.money.recognised'), value: fig(m.recognised) },
          { label: t('ga.money.invoiced'), value: fig(m.invoiced) }, { label: t('ga.money.collected'), value: fig(m.collected) },
          { label: t('ga.finance.recurringShare'), value: fig(m.recurring_contracted) }, { label: t('ga.finance.perpetualRevenue'), value: fig(m.perpetual_licence_revenue) },
          { label: t('ga.finance.renewalRate'), value: renewal.rate === null ? t('ga.finance.noneDue') : t('ga.finance.ofCount', { value: share(renewal.rate)!, n: fmt.number(renewal.renewed), of: fmt.number(renewal.due) }) },
          { label: t('ga.finance.attachment'), value: attach.rate === null ? t('ga.finance.noPerpetual') : t('ga.finance.ofCount', { value: share(attach.rate)!, n: fmt.number(attach.with_maintenance), of: fmt.number(attach.perpetual_licences) }) },
          { label: t('ga.finance.concentration'), value: conc ? t('ga.finance.concentrationValue', { top1: share(conc.top1_share)!, top5: share(conc.top5_share)!, n: fmt.number(conc.customers) }) : t('ga.finance.needsCurrency') },
          { label: t('ga.finance.implMargin'), value: margin(m.implementation_margin) }, { label: t('ga.finance.msMargin'), value: margin(m.managed_services_margin) },
        ]} />
        <p className="ga-muted">{t('ga.finance.contractedNote')}</p>
      </Section>
      <Section id="ga-fin-receivables" title={t('ga.finance.receivables')}>
        <Facts items={[
          { label: t('ga.money.outstanding'), value: fig(recv.outstanding) }, { label: t('ga.finance.overdue'), value: fig(recv.overdue) },
          ...Object.entries(recv.ageing).map(([k, v]) => ({ label: t(`ga.finance.ageing.${k}`), value: fig(v) })),
        ]} />
      </Section>
      <Section id="ga-fin-exposure" title={t('ga.finance.exposure')}>
        {!d.exposure ? <p>{t('ga.finance.exposureNeedsCurrency')}</p> : (
          <Table caption={t('ga.finance.exposureCaption', { currency: rc ?? '' })} rows={d.exposure.currencies as Array<Record<string, unknown> & { currency: string }>} rowKey={(r) => r.currency}
            columns={[
              { key: 'cur', header: t('ga.field.currency'), rowHeader: true, cell: (r) => <Code>{r.currency}</Code> },
              { key: 'backlog', header: t('ga.money.backlog'), align: 'end', cell: (r) => fmt.moneyMinor(r.backlog_minor as number, r.currency) },
              { key: 'arr', header: t('ga.finance.arr'), align: 'end', cell: (r) => fmt.moneyMinor(r.arr_minor as number, r.currency) },
              { key: 'out', header: t('ga.money.outstanding'), align: 'end', cell: (r) => fmt.moneyMinor(r.outstanding_minor as number, r.currency) },
              { key: 'rep', header: t('ga.finance.inReporting'), align: 'end', cell: (r) => {
                const rep = (r.reporting as { backlog_minor: number | null }).backlog_minor;
                return rep === null ? t('ga.finance.noRate') : fmt.moneyMinor(rep, rc!);
              } },
              { key: 'share', header: t('ga.finance.share'), align: 'end', cell: (r) => share(r.backlog_share as number | null) ?? '—' },
            ]} />
        )}
      </Section>
      <Section id="ga-fin-rates" title={t('ga.finance.rates')} actions={<AddRate onDone={loaded.reload} />}>
        <Table caption={t('ga.finance.ratesCaption')} rows={d.rates} rowKey={(r) => r.id!} empty={t('ga.finance.noRates')}
          columns={[
            { key: 'pair', header: t('ga.finance.pair'), rowHeader: true, cell: (r) => <Code>{`${r.base_currency}/${r.quote_currency}`}</Code> },
            { key: 'rate', header: t('ga.finance.rate'), align: 'end', cell: (r) => fmt.number(r.rate) },
            { key: 'on', header: t('ga.finance.effectiveOn'), cell: (r) => fmt.calendarDate(r.effective_on) },
            { key: 'src', header: t('ga.finance.source'), cell: (r) => r.source },
          ]} />
      </Section>
      <Section id="ga-fin-scenarios" title={t('ga.scenarios.title')}>
        <p className="ga-callout ga-callout--warning" role="note">{t('ga.scenarios.illustrative')}</p>
        {d.scenarios.map((s) => (
          <div key={s.code} className="ga-scenario" data-scenario={s.code}>
            <div className="ga-section__head">
              <h3 className="ga-subtitle">{s.name ?? s.code}</h3>
              <div className="ga-actions"><EditYear scenario={s} onDone={loaded.reload} /></div>
            </div>
            {s.label && <p className="ga-muted">{s.label}</p>}
            {s.notes && <p className="ga-muted">{s.notes}</p>}
            <Table caption={t('ga.scenarios.caption', { name: s.name ?? s.code, total: fmt.moneyMinor(s.total_revenue_minor, s.currency ?? '') })} rows={s.years} rowKey={(r) => String(r.year)}
              columns={[
                { key: 'year', header: t('ga.scenarios.year'), rowHeader: true, cell: (r) => t('ga.scenarios.yearN', { year: String(r.year) }) },
                { key: 'rev', header: t('ga.scenarios.revenue'), align: 'end', cell: (r) => fmt.moneyMinor(r.revenue_minor, s.currency ?? '') },
                { key: 'gm', header: t('ga.scenarios.margin'), align: 'end', cell: (r) => (r.gross_margin_pct === null || r.gross_margin_pct === undefined ? '—' : `${fmt.number(r.gross_margin_pct)} %`) },
                { key: 'gp', header: t('ga.scenarios.grossProfit'), align: 'end', cell: (r) => (r.gross_profit_minor === null || r.gross_profit_minor === undefined ? '—' : fmt.moneyMinor(r.gross_profit_minor, s.currency ?? '')) },
                { key: 'eb', header: t('ga.scenarios.ebitda'), align: 'end', cell: (r) => (r.ebitda_minor === null || r.ebitda_minor === undefined ? '—' : fmt.moneyMinor(r.ebitda_minor, s.currency ?? '')) },
                { key: 'cum', header: t('ga.scenarios.cumulative'), align: 'end', cell: (r) => fmt.moneyMinor(r.cumulative_revenue_minor ?? 0, s.currency ?? '') },
              ]} />
          </div>
        ))}
      </Section>
    </>
  );
}
