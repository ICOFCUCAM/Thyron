import { Badge, BarChart, Button, Form, KpiRow, KpiTile, Select, StatusTag, Table, Tabs, TextField, useI18n, type TabItem } from '@thyron/ui';
import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { DataCard, Facts, Loading, Page, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { BillingInvoice, BusinessReview, MyPilot, MyPilotCriterion } from '../../lib/types.js';
import { When } from '../shared.js';
import { savePdf } from './pdf.js';

/** The languages the documents (PDF) are written in: the standard PDF fonts cover Latin scripts only. */
const DOC_LANGUAGES = ['en', 'fr'] as const;

/** The day `n` days before today, as `YYYY-MM-DD` (UTC calendar). */
function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}
const tomorrow = () => daysAgo(-1);

/** The language of a document: the reader's when the PDF fonts can write it; otherwise the reader chooses. */
function DocumentLanguage({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const { t, fmt } = useI18n();
  return (
    <Select id={id} label={t('app.commercial.docLanguage')} hint={t('app.commercial.docLanguageHint')} value={value} placeholder={t('app.commercial.choose')}
      onChange={(e) => onChange(e.target.value)} options={DOC_LANGUAGES.map((l) => ({ value: l, label: fmt.displayName(l, 'language') }))} />
  );
}
function useDocLanguage(): [string, (v: string) => void] {
  const { fmt } = useI18n();
  const mine = fmt.language.split('-')[0]!;
  return useState<string>((DOC_LANGUAGES as readonly string[]).includes(mine) ? mine : '');
}

/**
 * The customer's commercial view (M22): its guided pilot (review item 231),
 * business reviews from its own records (item 237) and its billing (item
 * 240). Each part only for the roles the API allows; no catalogue prices and
 * no benchmarks.
 */
export function CommercialScreen() {
  const { t } = useI18n();
  const { can } = useSession();
  const [search, setSearch] = useSearchParams();
  const tabs: TabItem[] = ([
    can('listMyPilots') && { id: 'pilot', label: t('app.commercial.pilot'), content: <Pilots /> },
    can('getBusinessReview') && { id: 'review', label: t('app.commercial.review'), content: <Review /> },
    can('listBillingInvoices') && { id: 'billing', label: t('app.commercial.billing'), content: <Billing /> },
  ] as (TabItem | false)[]).filter((x): x is TabItem => !!x);
  const selected = tabs.find((x) => x.id === search.get('tab'))?.id ?? tabs[0]?.id;
  return (
    <Page title={t('app.commercial.title')} intro={t('app.commercial.intro')}>
      {tabs.length === 0 ? <p className="cp-muted">{t('app.access.roleMissing')}</p>
        : <Tabs label={t('app.commercial.sections')} tabs={tabs} selectedId={selected} onChange={(id) => setSearch({ tab: id }, { replace: true })} />}
    </Page>
  );
}

// ------------------------------------------------------------ pilot

function Pilots() {
  const { t } = useI18n();
  const { api } = useSession();
  const q = useQuery((signal) => api.get('/commercial/pilots', { signal }), []);
  return (
    <DataCard title={t('app.commercial.pilots')} query={q}>
      {(rows) => rows.length === 0 ? <p className="cp-muted">{t('app.commercial.noPilot')}</p> : <div className="cp-stack">{rows.map((p) => <Pilot key={p.id} pilot={p} />)}</div>}
    </DataCard>
  );
}

function Pilot({ pilot: p }: { pilot: MyPilot }) {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const [language, setLanguage] = useDocLanguage();
  const [error, setError] = useState<unknown>(null);
  async function report() {
    setError(null);
    try { savePdf(await api.get('/commercial/pilots/{pilotId}/report', { path: { pilotId: p.id }, query: { language } }), `pilot-review-${p.period_start}.pdf`); }
    catch (e) { setError(e); }
  }
  const metric = (c: MyPilotCriterion) => (c.metric ? t(`app.metric.${c.metric}`) : c.measure);
  return (
    <section className="cp-panel" aria-labelledby={`cp-pilot-${p.id}`}>
      <h3 id={`cp-pilot-${p.id}`}>{t('app.commercial.pilotPeriod', { from: fmt.calendarDate(p.period_start), to: fmt.calendarDate(p.period_end) })}</h3>
      <Facts items={[
        [t('app.commercial.status'), <StatusTag status={p.status} />],
        p.result ? [t('app.commercial.result'), t(`app.commercial.results.${p.result}`)] : null,
        [t('app.commercial.progress'), t('app.commercial.progressValue', { met: fmt.number(p.summary.met), measured: fmt.number(p.summary.measured), total: fmt.number(p.summary.total) })],
        (p.use_cases ?? []).length > 0 ? [t('app.commercial.useCases'), fmt.list(p.use_cases ?? [])] : null,
      ]} />
      <Table caption={t('app.commercial.criteria')} rows={p.criteria} rowKey={(c) => c.id} empty={t('app.commercial.noCriteria')}
        columns={[
          { key: 'criterion', header: t('app.commercial.criterion'), rowHeader: true, cell: (c) => c.criterion },
          { key: 'metric', header: t('app.commercial.metric'), cell: metric },
          { key: 'target', header: t('app.commercial.target'), cell: (c) => (c.target_value !== null && c.target_value !== undefined ? fmt.number(c.target_value) : c.target) },
          { key: 'owner', header: t('app.commercial.owner'), cell: (c) => (c.owner_party ? `${t(`app.commercial.party.${c.owner_party}`)}${c.owner_name ? ` · ${c.owner_name}` : ''}` : '—') },
          { key: 'due', header: t('app.commercial.due'), cell: (c) => (c.due_on ? fmt.calendarDate(c.due_on) : '—') },
          { key: 'measured', header: t('app.commercial.measured'), align: 'end', cell: (c) => (c.measured_value !== null && c.measured_value !== undefined ? fmt.number(c.measured_value) : c.measured_result ?? t('app.commercial.notYet')) },
          { key: 'from', header: t('app.commercial.source'), cell: (c) => (c.measured_from ? t(`app.commercial.from.${c.measured_from}`) : '—') },
          { key: 'met', header: t('app.commercial.met'), cell: (c) => (c.met === null || c.met === undefined ? <Badge tone="neutral">{t('app.commercial.notYet')}</Badge> : c.met ? <Badge tone="success">{t('app.commercial.yes')}</Badge> : <Badge tone="danger">{t('app.commercial.no')}</Badge>) },
        ]} />
      <div className="cp-filters">
        <DocumentLanguage id={`cp-pilot-lang-${p.id}`} value={language} onChange={setLanguage} />
        <Button variant="secondary" disabled={!language} onClick={() => void report()}>{t('app.commercial.pilotReport')}</Button>
      </div>
      {error !== null && <ProblemNotice error={error} />}
    </section>
  );
}

// ------------------------------------------------------------ business review

const REVIEW_METRICS = ['alerts_triaged', 'publications', 'incidents_handled', 'active_people'] as const;
const HOURS_METRICS = ['alert_triage_hours_median', 'approval_hours_median', 'incident_resolution_hours_median'] as const;

function Review() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const [from, setFrom] = useState(daysAgo(90));
  const [to, setTo] = useState(tomorrow());
  const [applied, setApplied] = useState({ from, to });
  const [language, setLanguage] = useDocLanguage();
  const [error, setError] = useState<unknown>(null);
  const q = useQuery((signal) => api.get('/commercial/business-review', { query: applied, signal }), [applied.from, applied.to]);
  async function pdf() {
    setError(null);
    try { savePdf(await api.get('/commercial/business-review/pdf', { query: { ...applied, language } }), `business-review-${applied.from}.pdf`); } catch (e) { setError(e); }
  }
  return (
    <div className="cp-stack">
      <Form onSubmit={() => setApplied({ from, to })} className="cp-filters" aria-label={t('app.commercial.period')}>
        <TextField id="cp-qbr-from" type="date" label={t('app.commercial.from')} value={from} onChange={(e) => setFrom(e.target.value)} />
        <TextField id="cp-qbr-to" type="date" label={t('app.commercial.to')} hint={t('app.commercial.toHint')} value={to} onChange={(e) => setTo(e.target.value)} />
        <Button type="submit" variant="secondary">{t('app.commercial.show')}</Button>
      </Form>
      <DataCard title={t('app.commercial.reviewTitle')} query={q}>
        {(r: BusinessReview) => {
          const totals = r.totals as Record<string, number | null>;
          const prev = r.previous_period.totals as Record<string, number | null>;
          const months = r.months as unknown as (Record<string, number | null> & { month: string })[];
          return (
            <div className="cp-stack">
              <p className="cp-muted">{t('app.commercial.reviewNote')}</p>
              <KpiRow label={t('app.commercial.keyFigures')}>
                {REVIEW_METRICS.map((m, i) => (
                  <KpiTile key={m} label={t(`app.metric.${m}`)} value={totals[m] ?? null} previous={prev[m] ?? null} goodDirection="none" slot={i}
                    comparison={t('app.commercial.againstPrevious')} />
                ))}
              </KpiRow>
              <BarChart title={t('app.commercial.byMonth')} description={t('app.commercial.byMonthHint')} headingLevel={3} integer
                categories={months.map((m) => m.month)} categoryKind="label"
                series={REVIEW_METRICS.slice(0, 3).map((m, i) => ({ id: m, label: t(`app.metric.${m}`), slot: i, values: months.map((x) => x[m] ?? null) }))}
                emptyTitle={t('app.commercial.noActivity')} tableCaption={t('app.commercial.byMonth')} />
              <Facts items={HOURS_METRICS.map((m) => [t(`app.metric.${m}`), totals[m] === null || totals[m] === undefined ? t('app.commercial.noData') : t('app.commercial.hours', { n: fmt.number(totals[m]!, { maximumFractionDigits: 1 }) })] as const)} />
              <p className="cp-muted">{t('app.commercial.noBenchmarks')}</p>
            </div>
          );
        }}
      </DataCard>
      <div className="cp-filters">
        <DocumentLanguage id="cp-qbr-lang" value={language} onChange={setLanguage} />
        <Button variant="secondary" disabled={!language} onClick={() => void pdf()}>{t('app.commercial.reviewPdf')}</Button>
      </div>
      {error !== null && <ProblemNotice error={error} />}
    </div>
  );
}

// ------------------------------------------------------------ billing

/** A query's result, its wait or its problem, without a card of its own (the table's caption names it). */
function Loaded<T>({ query, children }: { query: { data: T | undefined; error: unknown }; children: (d: T) => ReactNode }) {
  return query.error ? <ProblemNotice error={query.error} /> : query.data === undefined ? <Loading /> : <>{children(query.data)}</>;
}

function Billing() {
  const { t, fmt } = useI18n();
  const { api, can } = useSession();
  const invoices = useQuery((signal) => api.get('/billing/invoices', { signal }), []);
  const payments = useQuery((signal) => api.get('/billing/payments', { signal }), [], can('listBillingPayments'));
  const [from, setFrom] = useState(daysAgo(365));
  const [to, setTo] = useState(tomorrow());
  const [applied, setApplied] = useState({ from, to });
  const statement = useQuery((signal) => api.get('/billing/statement', { query: applied, signal }), [applied.from, applied.to], can('getBillingStatement'));
  const [language, setLanguage] = useDocLanguage();
  const [error, setError] = useState<unknown>(null);
  const money = (minor: number, cur: string) => fmt.moneyMinor(minor, cur);
  async function invoicePdf(i: BillingInvoice) {
    setError(null);
    try { savePdf(await api.get('/billing/invoices/{invoiceId}/pdf', { path: { invoiceId: i.id } }), `invoice-${i.invoice_number ?? i.id}.pdf`); } catch (e) { setError(e); }
  }
  async function statementPdf() {
    setError(null);
    try { savePdf(await api.get('/billing/statement/pdf', { query: { ...applied, language } }), `statement-${applied.from}.pdf`); } catch (e) { setError(e); }
  }
  return (
    <div className="cp-stack">
      <p className="cp-muted">{t('app.commercial.billingNote')}</p>
      {error !== null && <ProblemNotice error={error} />}
      <Loaded query={invoices}>
        {(rows) => (
          <Table caption={t('app.commercial.invoices')} rows={rows} rowKey={(i) => i.id} empty={t('app.commercial.noInvoices')}
            columns={[
              { key: 'number', header: t('app.commercial.invoiceNumber'), rowHeader: true, cell: (i) => <span dir="ltr">{i.invoice_number ?? '—'}</span> },
              { key: 'issued', header: t('app.commercial.issued'), cell: (i) => <When value={i.issued_at ?? null} /> },
              { key: 'due', header: t('app.commercial.due'), cell: (i) => fmt.calendarDate(i.due_at) },
              { key: 'total', header: t('app.commercial.total'), align: 'end', cell: (i) => money(i.total_minor, i.currency) },
              { key: 'balance', header: t('app.commercial.balance'), align: 'end', cell: (i) => money(i.balance_minor, i.currency) },
              { key: 'standing', header: t('app.commercial.standing'), cell: (i) => <StatusTag status={i.standing} /> },
              { key: 'pdf', header: t('app.commercial.pdf'), cell: (i) => <Button size="small" variant="secondary" onClick={() => void invoicePdf(i)}>{t('app.commercial.downloadPdf')}</Button> },
            ]} />
        )}
      </Loaded>
      {can('listBillingPayments') && (
        <Loaded query={payments}>
          {(p) => (
            <div className="cp-stack">
              <Table caption={t('app.commercial.payments')} rows={p.payments} rowKey={(x) => x.id} empty={t('app.commercial.noPayments')}
                columns={[
                  { key: 'invoice', header: t('app.commercial.invoiceNumber'), rowHeader: true, cell: (x) => <span dir="ltr">{x.invoice_number ?? '—'}</span> },
                  { key: 'received', header: t('app.commercial.received'), cell: (x) => <When value={x.received_at ?? null} /> },
                  { key: 'amount', header: t('app.commercial.amount'), align: 'end', cell: (x) => money(x.amount_minor, x.currency) },
                  { key: 'reference', header: t('app.commercial.reference'), cell: (x) => <span dir="ltr">{x.reference ?? '—'}</span> },
                ]} />
              <Table caption={t('app.commercial.creditNotes')} rows={p.credit_notes} rowKey={(x) => x.id} empty={t('app.commercial.noCreditNotes')}
                columns={[
                  { key: 'number', header: t('app.commercial.creditNote'), rowHeader: true, cell: (x) => <span dir="ltr">{x.credit_note_number ?? '—'}</span> },
                  { key: 'invoice', header: t('app.commercial.invoiceNumber'), cell: (x) => <span dir="ltr">{x.invoice_number ?? '—'}</span> },
                  { key: 'amount', header: t('app.commercial.amount'), align: 'end', cell: (x) => money(x.amount_minor, x.currency) },
                  { key: 'reason', header: t('app.commercial.reason'), cell: (x) => x.reason ?? '—' },
                ]} />
            </div>
          )}
        </Loaded>
      )}
      {can('getBillingStatement') && (
        <section className="cp-panel" aria-labelledby="cp-statement">
          <h3 id="cp-statement">{t('app.commercial.statement')}</h3>
          <Form onSubmit={() => setApplied({ from, to })} className="cp-filters" aria-label={t('app.commercial.period')}>
            <TextField id="cp-st-from" type="date" label={t('app.commercial.from')} value={from} onChange={(e) => setFrom(e.target.value)} />
            <TextField id="cp-st-to" type="date" label={t('app.commercial.to')} hint={t('app.commercial.toHint')} value={to} onChange={(e) => setTo(e.target.value)} />
            <Button type="submit" variant="secondary">{t('app.commercial.show')}</Button>
          </Form>
          {statement.error ? <ProblemNotice error={statement.error} /> : statement.data && (
            <Table caption={t('app.commercial.totalsByCurrency')} rows={Object.entries(statement.data.totals_by_currency)} rowKey={([c]) => c} empty={t('app.commercial.noInvoices')}
              columns={[
                { key: 'cur', header: t('app.commercial.currency'), rowHeader: true, cell: ([c]) => <span dir="ltr">{c}</span> },
                { key: 'inv', header: t('app.commercial.invoiced'), align: 'end', cell: ([c, v]) => money(v.invoiced_minor ?? 0, c) },
                { key: 'col', header: t('app.commercial.collected'), align: 'end', cell: ([c, v]) => money(v.collected_minor ?? 0, c) },
                { key: 'cred', header: t('app.commercial.credited'), align: 'end', cell: ([c, v]) => money(v.credited_minor ?? 0, c) },
                { key: 'bal', header: t('app.commercial.balance'), align: 'end', cell: ([c, v]) => money(v.balance_minor ?? 0, c) },
              ]} />
          )}
          <div className="cp-filters">
            <DocumentLanguage id="cp-bill-lang" value={language} onChange={setLanguage} />
            <Button variant="secondary" disabled={!language} onClick={() => void statementPdf()}>{t('app.commercial.statementPdf')}</Button>
          </div>
        </section>
      )}
    </div>
  );
}
