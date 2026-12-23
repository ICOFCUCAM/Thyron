import { Checkbox, DateField, Select, StatusTag, Table, TextArea, TextField, useI18n, useToast } from '@thyron/ui';
import { useState } from 'react';
import { useSession } from '../../app/session.js';
import { ActionForm } from '../../components/ActionForm.js';
import { Code, Facts, Loading, Section } from '../../components/Layout.js';
import { LoadError } from '../../components/Problem.js';
import { all, splitList, useLoad } from '../../lib/load.js';
import { toMinor } from '../../lib/money.js';
import type { Contract, ContractFinancials, ContractValueLine, InvoiceBalance, Licence, Pilot, Tenant, UsageLimit } from '../../lib/types.js';

export const VALUE_CATEGORIES = ['subscription_licence', 'perpetual_licence', 'maintenance', 'module', 'implementation', 'managed_service', 'infrastructure', 'training'] as const;
const RECURRING = new Set(['subscription_licence', 'maintenance', 'module', 'managed_service', 'infrastructure']);
export const METERED = ['institutional_users', 'connected_accounts', 'storage_gb', 'ai_tokens', 'api_requests', 'images_generated', 'video_minutes', 'monitoring_items',
  'publishing_operations', 'private_infrastructure_hours'] as const;
const SNAPSHOT = new Set(['institutional_users', 'connected_accounts', 'storage_gb']);

/** Adds a value line; the §4.2 guidance and the catalogue band are checked first, and a line outside them needs a justification. */
function AddValueLine({ contract, lines, onDone }: { contract: Contract; lines: ContractValueLine[]; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const empty = { category: '', description: '', amount: '', start: '', end: '', equivalent: '', base: '', module: '', justification: '', amendment: '' };
  const [f, setF] = useState(empty);
  const [warnings, setWarnings] = useState<string[]>([]);
  const ids = { category: 'ga-vl-cat', description: 'ga-vl-desc', amount_minor: 'ga-vl-amount', service_start: 'ga-vl-start', service_end: 'ga-vl-end',
    equivalent_annual_subscription_minor: 'ga-vl-eq', base_line_id: 'ga-vl-base', module_code: 'ga-vl-mod', guidance_justification: 'ga-vl-just', amendment_id: 'ga-vl-amd' };
  const signed = !['draft', 'negotiation'].includes(contract.status);
  const body = () => ({
    category: f.category as ContractValueLine['category'], description: f.description.trim(), currency: contract.currency, amount_minor: toMinor(f.amount, contract.currency) ?? 0,
    ...(f.start ? { service_start: f.start } : {}), ...(f.end ? { service_end: f.end } : {}),
    ...(f.category === 'perpetual_licence' ? { equivalent_annual_subscription_minor: toMinor(f.equivalent, contract.currency) ?? 0 } : {}),
    ...(f.category === 'maintenance' ? { base_line_id: f.base } : {}), ...(f.category === 'module' ? { module_code: f.module.trim() } : {}),
    ...(f.justification.trim() ? { guidance_justification: f.justification.trim() } : {}), ...(f.amendment ? { amendment_id: f.amendment } : {}),
  });
  const perpetuals = lines.filter((l) => l.category === 'perpetual_licence' && l.status === 'active');
  return (
    <ActionForm triggerLabel={t('ga.money.addLine')} title={t('ga.money.addLineTitle', { reference: contract.reference })} description={t('ga.money.addLineHint', { currency: contract.currency })}
      submitLabel={t('ga.money.addLineSubmit')} reason="none" fields={ids} onOpen={() => { setF(empty); setWarnings([]); }}
      validate={() => ({
        category: f.category ? undefined : t('ga.form.required'), description: f.description.trim().length >= 2 ? undefined : t('ga.form.required'),
        amount_minor: toMinor(f.amount, contract.currency) === null ? t('ga.money.amountInvalid') : undefined,
        service_end: RECURRING.has(f.category) && (!f.start || !f.end) ? t('ga.money.periodRequired') : f.start && f.end && f.end <= f.start ? t('ga.rules.untilAfterFrom') : undefined,
        equivalent_annual_subscription_minor: f.category === 'perpetual_licence' && toMinor(f.equivalent, contract.currency) === null ? t('ga.money.amountInvalid') : undefined,
        base_line_id: f.category === 'maintenance' && !f.base ? t('ga.form.required') : undefined,
        module_code: f.category === 'module' && !/^[a-z][a-z0-9_]{1,40}$/.test(f.module.trim()) ? t('ga.form.required') : undefined,
        amendment_id: signed && !f.amendment.trim() ? t('ga.money.amendmentRequired') : undefined,
      })}
      onSubmit={async () => {
        const check = await api.post('/global/contracts/{contractId}/value-lines/check', { path: { contractId: contract.id }, body: body() });
        // The warnings stay in view; without a justification the API refuses the line (422 commercial.justification_required).
        setWarnings(check.guidance_warnings);
        await api.post('/global/contracts/{contractId}/value-lines', { path: { contractId: contract.id }, body: body() });
        toast.show({ message: t('ga.money.lineAdded'), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.category} label={t('ga.field.category')} required value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} placeholder={t('ga.form.choose')}
            options={VALUE_CATEGORIES.map((c) => ({ value: c, label: t(`ga.valueCategory.${c}`) }))} error={errors.fieldError('category')} />
          <TextField id={ids.description} label={t('ga.field.description')} required value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} error={errors.fieldError('description')} />
          <TextField id={ids.amount_minor} label={t('ga.money.amountIn', { currency: contract.currency })} required inputMode="decimal" dir="ltr" value={f.amount}
            onChange={(e) => setF({ ...f, amount: e.target.value })} error={errors.fieldError('amount_minor')} />
          <DateField id={ids.service_start} label={t('ga.field.serviceStart')} value={f.start} onChange={(v) => setF({ ...f, start: v })} error={errors.fieldError('service_start')} />
          <DateField id={ids.service_end} label={t('ga.field.serviceEnd')} hint={t('ga.money.periodHint')} value={f.end} onChange={(v) => setF({ ...f, end: v })} error={errors.fieldError('service_end')} />
          {f.category === 'perpetual_licence' && (
            <TextField id={ids.equivalent_annual_subscription_minor} label={t('ga.money.equivalentSubscription')} hint={t('ga.money.equivalentHint')} required inputMode="decimal" dir="ltr"
              value={f.equivalent} onChange={(e) => setF({ ...f, equivalent: e.target.value })} error={errors.fieldError('equivalent_annual_subscription_minor')} />
          )}
          {f.category === 'maintenance' && (
            <Select id={ids.base_line_id} label={t('ga.money.baseLine')} required value={f.base} onChange={(e) => setF({ ...f, base: e.target.value })} placeholder={t('ga.form.choose')}
              options={perpetuals.map((l) => ({ value: l.id, label: `${l.line_no} · ${l.description}` }))} error={errors.fieldError('base_line_id')} />
          )}
          {f.category === 'module' && (
            <TextField id={ids.module_code} label={t('ga.field.module')} required dir="ltr" value={f.module} onChange={(e) => setF({ ...f, module: e.target.value })} error={errors.fieldError('module_code')} />
          )}
          {signed && (
            <TextField id={ids.amendment_id} label={t('ga.money.amendment')} hint={t('ga.money.amendmentRequired')} required dir="ltr" value={f.amendment}
              onChange={(e) => setF({ ...f, amendment: e.target.value })} error={errors.fieldError('amendment_id')} />
          )}
          {warnings.length > 0 && (
            <div role="alert" className="ga-callout ga-callout--warning" data-guidance-warnings={warnings.join(' ')}>
              <p>{t('ga.money.warningsIntro')}</p>
              <ul>{warnings.map((w) => <li key={w}>{t(`ga.guidance.${w}`)}</li>)}</ul>
            </div>
          )}
          <TextArea id={ids.guidance_justification} label={t('ga.money.justification')} hint={t('ga.money.justificationHint')} value={f.justification}
            onChange={(e) => setF({ ...f, justification: e.target.value })} error={errors.fieldError('guidance_justification')} />
        </>
      )}
    </ActionForm>
  );
}

function IssueInvoice({ contract, lines, onDone }: { contract: Contract; lines: ContractValueLine[]; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const empty = { line: '', amount: '', tax: '', due: '' };
  const [f, setF] = useState(empty);
  const ids = { value_line_id: 'ga-inv-line', amount_minor: 'ga-inv-amount', tax_minor: 'ga-inv-tax', due_at: 'ga-inv-due' };
  return (
    <ActionForm triggerLabel={t('ga.money.issueInvoice')} title={t('ga.money.issueInvoice')} description={t('ga.money.issueHint')} submitLabel={t('ga.money.issueSubmit')} reason="none"
      fields={ids} onOpen={() => setF(empty)}
      validate={() => ({ value_line_id: f.line ? undefined : t('ga.form.required'), amount_minor: toMinor(f.amount, contract.currency) ? undefined : t('ga.money.amountInvalid'),
        tax_minor: f.tax && toMinor(f.tax, contract.currency) === null ? t('ga.money.amountInvalid') : undefined, due_at: f.due ? undefined : t('ga.form.required') })}
      onSubmit={async () => {
        const inv = await api.post('/global/invoices', { body: { contract_id: contract.id, value_line_id: f.line, amount_minor: toMinor(f.amount, contract.currency)!,
          tax_minor: f.tax ? toMinor(f.tax, contract.currency)! : 0, currency: contract.currency, due_at: f.due } });
        toast.show({ message: t('ga.money.issued', { number: inv.invoice_number ?? '' }), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.value_line_id} label={t('ga.money.valueLine')} required value={f.line} onChange={(e) => setF({ ...f, line: e.target.value })} placeholder={t('ga.form.choose')}
            options={lines.filter((l) => l.status === 'active').map((l) => ({ value: l.id, label: `${l.line_no} · ${l.description}` }))} error={errors.fieldError('value_line_id')} />
          <TextField id={ids.amount_minor} label={t('ga.money.amountIn', { currency: contract.currency })} required inputMode="decimal" dir="ltr" value={f.amount}
            onChange={(e) => setF({ ...f, amount: e.target.value })} error={errors.fieldError('amount_minor')} />
          <TextField id={ids.tax_minor} label={t('ga.money.tax')} inputMode="decimal" dir="ltr" value={f.tax} onChange={(e) => setF({ ...f, tax: e.target.value })} error={errors.fieldError('tax_minor')} />
          <DateField id={ids.due_at} label={t('ga.field.dueAt')} required value={f.due} onChange={(v) => setF({ ...f, due: v })} error={errors.fieldError('due_at')} />
        </>
      )}
    </ActionForm>
  );
}

/** A payment or a credit note against an open invoice. */
function Settle({ invoice, kind, onDone }: { invoice: InvoiceBalance; kind: 'payment' | 'credit'; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const ids = { amount_minor: `ga-st-${kind}-${invoice.id}`, reference: `ga-st-ref-${kind}-${invoice.id}` };
  return (
    <ActionForm triggerLabel={t(kind === 'payment' ? 'ga.money.recordPayment' : 'ga.money.creditNote')} triggerVariant="secondary"
      title={t(kind === 'payment' ? 'ga.money.recordPayment' : 'ga.money.creditNote')} description={t('ga.money.settleHint')}
      submitLabel={t(kind === 'payment' ? 'ga.money.recordPaymentSubmit' : 'ga.money.creditNoteSubmit')} reason={kind === 'credit' ? 'required' : 'none'} fields={ids}
      onOpen={() => { setAmount(''); setReference(''); }}
      validate={() => ({ amount_minor: toMinor(amount, invoice.currency) ? undefined : t('ga.money.amountInvalid') })}
      onSubmit={async (reason) => {
        const minor = toMinor(amount, invoice.currency)!;
        if (kind === 'payment') {
          await api.post('/global/invoices/{invoiceId}/payments', { path: { invoiceId: invoice.id }, body: { amount_minor: minor, currency: invoice.currency,
            ...(reference.trim() ? { reference: reference.trim() } : {}) } });
        } else {
          await api.post('/global/invoices/{invoiceId}/credit-notes', { path: { invoiceId: invoice.id }, body: { amount_minor: minor, currency: invoice.currency, reason } });
        }
        toast.show({ message: t('ga.money.settled'), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.amount_minor} label={t('ga.money.amountIn', { currency: invoice.currency })} required inputMode="decimal" dir="ltr" value={amount}
            onChange={(e) => setAmount(e.target.value)} error={errors.fieldError('amount_minor')} />
          {kind === 'payment' && (
            <TextField id={ids.reference} label={t('ga.field.reference')} dir="ltr" value={reference} onChange={(e) => setReference(e.target.value)} error={errors.fieldError('reference')} />
          )}
        </>
      )}
    </ActionForm>
  );
}

function ContractMoney({ contract }: { contract: Contract }) {
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const loaded = useLoad(async () => {
    const [lines, financials] = await Promise.all([
      all(api.paginate('/global/contracts/{contractId}/value-lines', { path: { contractId: contract.id } })),
      api.get('/global/contracts/{contractId}/financials', { path: { contractId: contract.id } }),
    ]);
    return { lines, financials };
  }, [contract.id]);
  const d = loaded.data;
  if (loaded.loading && !d) return <Loading />;
  if (loaded.error !== null) return <LoadError error={loaded.error} onRetry={loaded.reload} />;
  if (!d) return null;
  const f: ContractFinancials = d.financials;
  const money = (v: number | null | undefined) => (v === null || v === undefined ? null : fmt.moneyMinor(v, contract.currency));
  return (
    <div className="ga-money" data-contract={contract.id}>
      <Facts items={[
        { label: t('ga.money.contracted'), value: money(f.contracted_minor) }, { label: t('ga.money.recognised'), value: money(f.recognised_minor) },
        { label: t('ga.money.invoiced'), value: money(f.invoiced_minor) }, { label: t('ga.money.collected'), value: money(f.collected_minor) },
        { label: t('ga.money.outstanding'), value: money(f.outstanding_minor) }, { label: t('ga.money.backlog'), value: money(f.backlog_minor) },
        { label: t('ga.money.statedTcv'), value: money(f.stated_tcv_minor) },
      ]} />
      <p className="ga-muted">{t('ga.money.figuresHint')}</p>
      <div className="ga-actions">
        <AddValueLine contract={contract} lines={d.lines} onDone={loaded.reload} />
        <IssueInvoice contract={contract} lines={d.lines} onDone={loaded.reload} />
      </div>
      <Table caption={t('ga.money.linesCaption', { reference: contract.reference })} rows={d.lines} rowKey={(r) => r.id} empty={t('ga.money.noLines')}
        columns={[
          { key: 'no', header: t('ga.field.number'), rowHeader: true, cell: (r) => r.line_no },
          { key: 'cat', header: t('ga.field.category'), cell: (r) => t(`ga.valueCategory.${r.category}`) },
          { key: 'desc', header: t('ga.field.description'), cell: (r) => r.description },
          { key: 'amount', header: t('ga.field.value'), align: 'end', cell: (r) => fmt.moneyMinor(r.amount_minor, r.currency) },
          { key: 'period', header: t('ga.field.term'), cell: (r) => (r.service_start ? `${fmt.calendarDate(r.service_start)} – ${r.service_end ? fmt.calendarDate(r.service_end) : '…'}` : '—') },
          { key: 'rec', header: t('ga.money.recognition'), cell: (r) => t(`ga.recognition.${r.recognition}`) },
          { key: 'warn', header: t('ga.money.guidance'), cell: (r) => (r.guidance_warnings.length === 0 ? t('ga.money.withinGuidance')
            : <span data-line-warnings={r.guidance_warnings.join(' ')}>{r.guidance_warnings.map((w) => t(`ga.guidance.${w}`)).join('; ')}</span>) },
          { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
        ]} />
      <Table caption={t('ga.money.invoicesCaption', { reference: contract.reference })} rows={f.invoices ?? []} rowKey={(r) => r.id} empty={t('ga.money.noInvoices')}
        columns={[
          { key: 'no', header: t('ga.field.number'), rowHeader: true, cell: (r) => <Code>{r.invoice_number ?? '—'}</Code> },
          { key: 'type', header: t('ga.field.type'), cell: (r) => r.invoice_type },
          { key: 'total', header: t('ga.money.total'), align: 'end', cell: (r) => fmt.moneyMinor(r.total_minor, r.currency) },
          { key: 'balance', header: t('ga.money.balance'), align: 'end', cell: (r) => fmt.moneyMinor(r.balance_minor, r.currency) },
          { key: 'due', header: t('ga.field.dueAt'), cell: (r) => (r.due_at ? fmt.calendarDate(r.due_at) : '—') },
          { key: 'standing', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.standing} /> },
          { key: 'act', header: t('ga.field.actions'), cell: (r) => (r.standing === 'open' || r.standing === 'overdue'
            ? <div className="ga-actions"><Settle invoice={r} kind="payment" onDone={loaded.reload} /><Settle invoice={r} kind="credit" onDone={loaded.reload} /></div> : null) },
        ]} />
    </div>
  );
}

function SetLimit({ licence, onDone }: { licence: Licence; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const empty = { metric: '', period: '', limit: '', threshold: '80', hard: true };
  const [f, setF] = useState(empty);
  const ids = { metric: 'ga-ul-metric', period: 'ga-ul-period', contracted_limit: 'ga-ul-limit', alert_threshold_pct: 'ga-ul-th' };
  return (
    <ActionForm triggerLabel={t('ga.usage.setLimit')} title={t('ga.usage.setLimit')} description={t('ga.usage.setLimitHint')} submitLabel={t('ga.usage.setLimitSubmit')} fields={ids}
      onOpen={() => setF(empty)}
      validate={() => ({ metric: f.metric ? undefined : t('ga.form.required'), period: f.period ? undefined : t('ga.form.required'),
        contracted_limit: /^\d+(\.\d+)?$/.test(f.limit) ? undefined : t('ga.usage.limitInvalid'),
        alert_threshold_pct: /^\d+$/.test(f.threshold) && Number(f.threshold) >= 1 && Number(f.threshold) <= 100 ? undefined : t('ga.usage.thresholdInvalid') })}
      onSubmit={async (reason) => {
        await api.put('/global/licences/{licenceId}/usage-limits/{metric}', { path: { licenceId: licence.id, metric: f.metric as UsageLimit['metric'] },
          body: { period: f.period as UsageLimit['period'], contracted_limit: Number(f.limit), alert_threshold_pct: Number(f.threshold), hard_limit: f.hard, reason } });
        toast.show({ message: t('ga.usage.limitSet'), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.metric} label={t('ga.usage.metric')} required value={f.metric} placeholder={t('ga.form.choose')}
            onChange={(e) => setF({ ...f, metric: e.target.value, period: SNAPSHOT.has(e.target.value) ? 'instant' : f.period === 'instant' ? '' : f.period })}
            options={METERED.map((m) => ({ value: m, label: t(`ga.metric.${m}`) }))} error={errors.fieldError('metric')} />
          <Select id={ids.period} label={t('ga.usage.period')} required value={f.period} onChange={(e) => setF({ ...f, period: e.target.value })} placeholder={t('ga.form.choose')}
            options={(SNAPSHOT.has(f.metric) ? ['instant'] : ['day', 'month', 'year']).map((p) => ({ value: p, label: t(`ga.usagePeriod.${p}`) }))} error={errors.fieldError('period')} />
          <TextField id={ids.contracted_limit} label={t('ga.usage.limit')} required inputMode="decimal" dir="ltr" value={f.limit} onChange={(e) => setF({ ...f, limit: e.target.value })}
            error={errors.fieldError('contracted_limit')} />
          <TextField id={ids.alert_threshold_pct} label={t('ga.usage.threshold')} required inputMode="numeric" dir="ltr" value={f.threshold}
            onChange={(e) => setF({ ...f, threshold: e.target.value })} error={errors.fieldError('alert_threshold_pct')} />
          <Checkbox id="ga-ul-hard" label={t('ga.usage.hard')} hint={t('ga.usage.hardHint')} checked={f.hard} onChange={(e) => setF({ ...f, hard: e.target.checked })} />
        </>
      )}
    </ActionForm>
  );
}

function RecordPilot({ contracts, onDone }: { contracts: Contract[]; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const empty = { contract: '', uses: '', limits: '', modules: '', start: '', end: '', route: '', statement: '', evaluator: '', independent: false };
  const [f, setF] = useState(empty);
  const ids = { contract_id: 'ga-pl-k', use_cases: 'ga-pl-uses', data_access_limits: 'ga-pl-lim', modules: 'ga-pl-mod', period_start: 'ga-pl-start', period_end: 'ga-pl-end',
    procurement_route: 'ga-pl-route', no_commitment_statement: 'ga-pl-stmt', evaluator: 'ga-pl-eval' };
  const pilots = contracts.filter((c) => c.contract_type === 'pilot');
  return (
    <ActionForm triggerLabel={t('ga.pilots.record')} title={t('ga.pilots.record')} description={t('ga.pilots.recordHint')} submitLabel={t('ga.pilots.recordSubmit')} reason="none"
      fields={ids} onOpen={() => setF(empty)} disabled={pilots.length === 0}
      validate={() => ({ contract_id: f.contract ? undefined : t('ga.form.required'), use_cases: f.uses.trim() ? undefined : t('ga.form.required'),
        data_access_limits: f.limits.trim().length >= 2 ? undefined : t('ga.form.required'), period_start: f.start ? undefined : t('ga.form.required'),
        period_end: !f.end ? t('ga.form.required') : f.end <= f.start ? t('ga.rules.untilAfterFrom') : undefined,
        procurement_route: f.route.trim().length >= 5 ? undefined : t('ga.pilots.routeHint'), no_commitment_statement: f.statement.trim().length >= 10 ? undefined : t('ga.pilots.statementHint') })}
      onSubmit={async () => {
        await api.post('/global/pilots', { body: { contract_id: f.contract, use_cases: f.uses.split('\n').map((x) => x.trim()).filter(Boolean), data_access_limits: f.limits.trim(),
          modules: splitList(f.modules), period_start: f.start, period_end: f.end, procurement_route: f.route.trim(), no_commitment_statement: f.statement.trim(),
          ...(f.evaluator.trim() ? { evaluator: f.evaluator.trim() } : {}), independent_evaluation: f.independent } });
        toast.show({ message: t('ga.pilots.recorded'), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.contract_id} label={t('ga.pilots.contract')} required value={f.contract} onChange={(e) => setF({ ...f, contract: e.target.value })} placeholder={t('ga.form.choose')}
            options={pilots.map((c) => ({ value: c.id, label: c.reference }))} error={errors.fieldError('contract_id')} />
          <TextArea id={ids.use_cases} label={t('ga.pilots.useCases')} hint={t('ga.pilots.useCasesHint')} required value={f.uses} onChange={(e) => setF({ ...f, uses: e.target.value })} error={errors.fieldError('use_cases')} />
          <TextArea id={ids.data_access_limits} label={t('ga.pilots.dataLimits')} required value={f.limits} onChange={(e) => setF({ ...f, limits: e.target.value })} error={errors.fieldError('data_access_limits')} />
          <TextField id={ids.modules} label={t('ga.pilots.modules')} hint={t('ga.pilots.modulesHint')} dir="ltr" value={f.modules} onChange={(e) => setF({ ...f, modules: e.target.value })} error={errors.fieldError('modules')} />
          <DateField id={ids.period_start} label={t('ga.field.validFrom')} required value={f.start} onChange={(v) => setF({ ...f, start: v })} error={errors.fieldError('period_start')} />
          <DateField id={ids.period_end} label={t('ga.field.validUntil')} required value={f.end} onChange={(v) => setF({ ...f, end: v })} error={errors.fieldError('period_end')} />
          <TextField id={ids.evaluator} label={t('ga.pilots.evaluator')} value={f.evaluator} onChange={(e) => setF({ ...f, evaluator: e.target.value })} error={errors.fieldError('evaluator')} />
          <Checkbox id="ga-pl-indep" label={t('ga.pilots.independent')} checked={f.independent} onChange={(e) => setF({ ...f, independent: e.target.checked })} />
          <TextArea id={ids.procurement_route} label={t('ga.pilots.route')} hint={t('ga.pilots.routeHint')} required value={f.route} onChange={(e) => setF({ ...f, route: e.target.value })} error={errors.fieldError('procurement_route')} />
          <TextArea id={ids.no_commitment_statement} label={t('ga.pilots.statement')} hint={t('ga.pilots.statementHint')} required value={f.statement}
            onChange={(e) => setF({ ...f, statement: e.target.value })} error={errors.fieldError('no_commitment_statement')} />
        </>
      )}
    </ActionForm>
  );
}

/**
 * A customer's money and capacity for THYRON commercial administrators
 * (M18): each contract's value lines, invoices and four figures, the
 * licence's usage limits with current use, and pilot records.
 */
export function Money({ tenant }: { tenant: Tenant }) {
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const [contractId, setContractId] = useState('');
  const q = { query: { tenant_id: tenant.id } };
  const loaded = useLoad(async () => {
    const [contracts, licences, usage, pilots] = await Promise.all([
      all(api.paginate('/global/contracts', q)), all(api.paginate('/global/licences', q)),
      api.get('/global/tenants/{tenantId}/usage', { path: { tenantId: tenant.id } }), all(api.paginate('/global/pilots', q)),
    ]);
    return { contracts, licences, usage, pilots };
  }, [tenant.id]);
  const d = loaded.data;
  if (loaded.loading && !d) return <Loading />;
  if (loaded.error !== null) return <LoadError error={loaded.error} onRetry={loaded.reload} />;
  if (!d) return null;
  const contract = d.contracts.find((c) => c.id === contractId) ?? d.contracts[0];
  const live = d.licences.filter((l) => l.status === 'active');
  return (
    <>
      <Section id="ga-money" title={t('ga.money.title')}>
        {d.contracts.length === 0 ? <p>{t('ga.contracts.none')}</p> : (
          <>
            <Select id="ga-money-contract" label={t('ga.money.contract')} value={contract?.id ?? ''} onChange={(e) => setContractId(e.target.value)}
              options={d.contracts.map((c) => ({ value: c.id, label: `${c.reference} · ${c.currency}` }))} />
            {contract && <ContractMoney key={contract.id} contract={contract} />}
          </>
        )}
      </Section>
      <Section id="ga-usage" title={t('ga.usage.title')} actions={live[0] ? <SetLimit licence={live[0]} onDone={loaded.reload} /> : undefined}>
        <p className="ga-muted">{t('ga.usage.hint', { rate: d.usage.api_requests_per_minute === null || d.usage.api_requests_per_minute === undefined
          ? t('ga.usage.rateDefault') : fmt.number(d.usage.api_requests_per_minute) })}</p>
        <Table caption={t('ga.usage.caption')} rows={d.usage.limits} rowKey={(r) => `${r.metric}-${r.period}`} empty={t('ga.usage.none')}
          columns={[
            { key: 'metric', header: t('ga.usage.metric'), rowHeader: true, cell: (r) => t(`ga.metric.${r.metric}`) },
            { key: 'used', header: t('ga.usage.used'), align: 'end', cell: (r) => fmt.number(r.used) },
            { key: 'limit', header: t('ga.usage.limit'), align: 'end', cell: (r) => fmt.number(r.contracted_limit) },
            { key: 'period', header: t('ga.usage.period'), cell: (r) => t(`ga.usagePeriod.${r.period}`) },
            { key: 'kind', header: t('ga.usage.kind'), cell: (r) => t(r.hard_limit ? 'ga.usage.hardShort' : 'ga.usage.softShort') },
            { key: 'state', header: t('ga.field.status'), cell: (r) => (r.limit_reached ? t('ga.usage.reached') : r.alert ? t('ga.usage.nearing') : t('ga.usage.within')) },
          ]} />
      </Section>
      <Section id="ga-pilots" title={t('ga.pilots.title')} actions={<RecordPilot contracts={d.contracts} onDone={loaded.reload} />}>
        <Table caption={t('ga.pilots.caption')} rows={d.pilots as Pilot[]} rowKey={(r) => r.id} empty={t('ga.pilots.none')}
          columns={[
            { key: 'uses', header: t('ga.pilots.useCases'), rowHeader: true, cell: (r) => r.use_cases.join('; ') },
            { key: 'period', header: t('ga.field.term'), cell: (r) => `${fmt.calendarDate(r.period_start)} – ${fmt.calendarDate(r.period_end)}` },
            { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
            { key: 'result', header: t('ga.pilots.result'), cell: (r) => (r.result ? t(`ga.pilotResult.${r.result}`) : '—') },
            { key: 'decision', header: t('ga.pilots.decision'), cell: (r) => (r.decision ? t(`ga.pilotDecision.${r.decision}`) : '—') },
          ]} />
      </Section>
    </>
  );
}
