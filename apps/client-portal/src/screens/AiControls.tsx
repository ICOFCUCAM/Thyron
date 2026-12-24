import {
  BarChart, Button, Checkbox, ConfirmAction, Form, RadioGroup, Select, StatusTag, Table, Tabs, TextArea, TextField, useFormErrors, useI18n, useToast, type Column, type TabItem,
} from '@thyron/ui';
import type { components } from '@thyron/web-core';
import { useState } from 'react';
import { DataCard, Facts, Id, Page, ProblemNotice } from '../app/components.js';
import { useSession } from '../app/session.js';
import { collect, useQuery } from '../lib/async.js';
import { When } from './shared.js';

type S = components['schemas'];
type Provider = S['AiPlatformProvider'];
type Budget = S['AiBudget'];
type Document = S['AiKnowledgeDocument'];
type Switch = S['AiStatus']['agents'][number];
interface ProviderRow { provider: string; model: string; region: string; outcome: string; calls: number; input_tokens: number | string; output_tokens: number | string }
interface MonthRow { month: string; provider: string; served: number; outages: number; passed_over: number; tokens: number | string }

/**
 * AI and transparency (M21, specification 03 §6.3 to §6.11): whether AI is
 * running for the organisation and every switch that can stop it, with its
 * reason; who processed the organisation's AI work and where; the providers
 * the organisation permits; workspace budgets; the organisation's own
 * documents the AI may draw on; and how AI help is disclosed when publishing.
 */
export function AiControlsScreen() {
  const { t } = useI18n();
  const { can } = useSession();
  const tabs = ([
    { id: 'status', label: t('app.aiControls.tab.status'), content: <StatusPanel /> },
    can('getAiTransparency') && { id: 'transparency', label: t('app.aiControls.tab.transparency'), content: <TransparencyPanel /> },
    can('getAiProviders') && { id: 'providers', label: t('app.aiControls.tab.providers'), content: <ProvidersPanel /> },
    can('getAiBudgets') && { id: 'budgets', label: t('app.aiControls.tab.budgets'), content: <BudgetsPanel /> },
    can('listAiKnowledgeDocuments') && { id: 'documents', label: t('app.aiControls.tab.documents'), content: <DocumentsPanel /> },
    can('getAiDisclosurePolicy') && { id: 'disclosure', label: t('app.aiControls.tab.disclosure'), content: <DisclosurePanel /> },
  ] as (TabItem | false)[]).filter((x): x is TabItem => !!x);
  return (
    <Page title={t('app.aiControls.title')} intro={t('app.aiControls.intro')}>
      <Tabs label={t('app.aiControls.title')} tabs={tabs} />
    </Page>
  );
}

// ------------------------------------------------------------ status and kill switches
function SwitchRow({ s }: { s: Switch }) {
  const { t } = useI18n();
  return (
    <li className="cp-switch-row">
      <StatusTag status={s.active ? 'active' : 'stopped'} tone={s.active ? 'success' : 'danger'} /> <strong>{s.name}</strong>
      {!s.active && <span className="cp-muted"> {t('app.aiControls.stoppedReason', { reason: s.reason ?? t('app.aiControls.noReason') })}</span>}
      {!s.active && s.changed_at && <span className="cp-muted"> · <When value={s.changed_at} /></span>}
    </li>
  );
}

function StatusPanel() {
  const { t } = useI18n();
  const { api } = useSession();
  const status = useQuery((signal) => api.get('/ai/status', { signal }), []);
  return (
    <DataCard title={t('app.aiControls.status')} query={status}>
      {(s) => {
        const stopped = [...s.agents, ...s.task_types].filter((x) => !x.active);
        const retrieval = s.retrieval as { method?: string; vector_in_use?: boolean };
        return (
          <div className="cp-stack">
            <p role="status" className={s.ai_active ? 'cp-notice' : 'cp-problem'}>
              {s.customer.active ? (s.ai_active ? t('app.aiControls.running') : t('app.aiControls.allAgentsStopped'))
                : t('app.ai.suspended', { reason: s.customer.reason ?? t('app.aiControls.noReason') })}
            </p>
            <h3>{t('app.aiControls.switches')}</h3>
            {stopped.length === 0 ? <p className="cp-muted">{t('app.aiControls.noneStopped')}</p>
              : <ul className="cp-list">{stopped.map((x) => <SwitchRow key={x.code} s={x} />)}</ul>}
            <details>
              <summary>{t('app.aiControls.allSwitches')}</summary>
              <ul className="cp-list">{[...s.agents, ...s.task_types].map((x) => <SwitchRow key={x.code} s={x} />)}</ul>
            </details>
            <Facts items={[
              [t('app.aiControls.retrieval'), t(`app.aiControls.retrieval.${retrieval.method === 'vector' && retrieval.vector_in_use ? 'vector' : 'full_text'}`)],
              [t('app.aiControls.media'), (s.media_providers ?? []).length === 0 ? t('app.aiControls.mediaOff') : t('app.aiControls.mediaOn', { count: String((s.media_providers ?? []).length) })],
            ]} />
            <p className="cp-muted">{t('app.aiControls.humanReview')}</p>
          </div>
        );
      }}
    </DataCard>
  );
}

// ------------------------------------------------------------ transparency
function TransparencyPanel() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [applied, setApplied] = useState<{ from: string; to: string }>({ from: '', to: '' });
  const report = useQuery((signal) => api.get('/ai/transparency', { query: { ...(applied.from ? { from: applied.from } : {}), ...(applied.to ? { to: applied.to } : {}) }, signal }), [applied]);
  const columns: Column<ProviderRow>[] = [
    { key: 'provider', header: t('app.aiControls.provider'), rowHeader: true, cell: (r) => <code dir="ltr">{r.provider}</code> },
    { key: 'region', header: t('app.aiControls.region'), cell: (r) => <code dir="ltr">{r.region}</code> },
    { key: 'outcome', header: t('app.aiControls.outcome'), cell: (r) => t(`app.aiControls.outcome.${r.outcome}`) },
    { key: 'calls', header: t('app.aiControls.calls'), align: 'end', cell: (r) => fmt.number(r.calls) },
    { key: 'tokens', header: t('app.aiControls.tokens'), align: 'end', cell: (r) => fmt.number(Number(r.input_tokens) + Number(r.output_tokens)) },
  ];
  return (
    <div className="cp-stack">
      <Form onSubmit={() => setApplied({ from, to })} className="cp-filters" aria-label={t('app.aiControls.period')}>
        <TextField id="cp-tr-from" label={t('app.aiControls.from')} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <TextField id="cp-tr-to" label={t('app.aiControls.to')} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <Button type="submit" variant="secondary">{t('app.aiControls.show')}</Button>
      </Form>
      <DataCard title={t('app.aiControls.transparency')} query={report}>
        {(r) => {
          const rows = r.by_provider as unknown as ProviderRow[];
          const months = r.by_month as unknown as MonthRow[];
          const categories = [...new Set(months.map((m) => m.month))].sort();
          const providers = [...new Set(months.map((m) => m.provider))].sort();
          return (
            <div className="cp-stack">
              <p>{t('app.aiControls.transparencyIntro', { regions: fmt.list(r.permitted_regions) })}</p>
              <Facts items={[
                [t('app.aiControls.served'), fmt.number(rows.filter((x) => x.outcome === 'served').reduce((n, x) => n + x.calls, 0))],
                [t('app.aiControls.fallbacks'), fmt.number(r.fallback_served_calls)],
                [t('app.aiControls.passedOver'), fmt.number(rows.filter((x) => x.outcome === 'not_permitted').reduce((n, x) => n + x.calls, 0))],
              ]} />
              <BarChart title={t('app.aiControls.servedByMonth')} description={t('app.aiControls.servedByMonthHint')} headingLevel={3} stacked integer
                categories={categories} categoryKind="label"
                series={providers.map((p, i) => ({ id: p, label: p, slot: i, values: categories.map((c) => months.find((m) => m.month === c && m.provider === p)?.served ?? 0) }))}
                emptyTitle={t('app.aiControls.noCalls')} tableCaption={t('app.aiControls.servedByMonth')} />
              <Table caption={t('app.aiControls.byProvider')} columns={columns} rows={rows} rowKey={(x) => `${x.provider}:${x.model}:${x.region}:${x.outcome}`}
                empty={t('app.aiControls.noCalls')} />
            </div>
          );
        }}
      </DataCard>
    </div>
  );
}

// ------------------------------------------------------------ providers
function ProvidersPanel() {
  const { t } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const providers = useQuery((signal) => api.get('/ai/providers', { signal }), [nonce]);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { providers: 'cp-ai-choice', reason: 'cp-ai-choice-reason' });
  const columns: Column<Provider>[] = [
    { key: 'position', header: t('app.aiControls.position'), cell: (p) => String(p.chain_position) },
    { key: 'provider', header: t('app.aiControls.provider'), rowHeader: true, cell: (p) => <code dir="ltr">{p.provider}</code> },
    { key: 'region', header: t('app.aiControls.region'), cell: (p) => <code dir="ltr">{p.region}</code> },
    { key: 'permitted', header: t('app.aiControls.inCountry'), cell: (p) => <StatusTag status={p.region_permitted ? 'permitted' : 'not_permitted'} tone={p.region_permitted ? 'success' : 'neutral'} /> },
    { key: 'chosen', header: t('app.aiControls.chosen'), cell: (p) => t(p.chosen ? 'app.common.yes' : 'app.common.no') },
  ];
  async function save(all: boolean) {
    setBusy(true); setError(null);
    try {
      await api.put('/ai/provider-choice', { body: { providers: all ? null : picked ?? [], reason: reason.trim() } });
      toast.show({ message: t('app.aiControls.choiceSaved'), tone: 'success' });
      setPicked(null); setReason(''); setNonce((n) => n + 1);
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <DataCard title={t('app.aiControls.providers')} query={providers}>
      {(d) => {
        const permitted = [...new Set(d.providers.filter((p) => p.region_permitted).map((p) => p.provider))];
        const current = picked ?? (d.choice?.providers as string[] | null | undefined) ?? permitted;
        return (
          <div className="cp-stack">
            <p>{t('app.aiControls.providersIntro')}</p>
            <Table caption={t('app.aiControls.providers')} columns={columns} rows={d.providers} rowKey={(p) => `${p.chain_position}:${p.provider}`} empty={t('app.aiControls.noProviders')} />
            {can('setAiProviderChoice') && (
              <Form onSubmit={() => void save(false)} errors={errors} className="cp-panel" aria-labelledby="cp-ai-choice-title">
                <h3 id="cp-ai-choice-title">{t('app.aiControls.choiceTitle')}</h3>
                <fieldset id="cp-ai-choice" className="cp-fieldset">
                  <legend>{t('app.aiControls.choiceLegend')}</legend>
                  {permitted.map((p) => (
                    <Checkbox key={p} id={`cp-ai-choice-${p}`} label={p} checked={current.includes(p)}
                      onChange={(e) => setPicked(e.target.checked ? [...current.filter((x) => x !== p), p] : current.filter((x) => x !== p))} />
                  ))}
                </fieldset>
                <TextArea id="cp-ai-choice-reason" label={t('ui.confirm.reasonLabel')} required minLength={5} maxLength={500} rows={2} value={reason}
                  onChange={(e) => setReason(e.target.value)} error={errors.fieldError('reason')} />
                <div className="cp-row">
                  <Button type="submit" variant="primary" loading={busy}>{t('app.aiControls.saveChoice')}</Button>
                  <Button variant="secondary" disabled={busy} onClick={() => void save(true)}>{t('app.aiControls.allProviders')}</Button>
                </div>
                {errors.general ? <ProblemNotice error={errors.general} /> : null}
              </Form>
            )}
          </div>
        );
      }}
    </DataCard>
  );
}

// ------------------------------------------------------------ budgets
function BudgetForm({ workspaceId, onSaved }: { workspaceId: string; onSaved: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [metric, setMetric] = useState('tokens');
  const [currency, setCurrency] = useState('');
  const [limit, setLimit] = useState('');
  const [soft, setSoft] = useState('80');
  const [enforcement, setEnforcement] = useState('soft');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { metric: 'cp-bud-metric', currency: 'cp-bud-currency', monthly_limit: 'cp-bud-limit', soft_threshold_percent: 'cp-bud-soft',
    enforcement: 'cp-bud-enf', reason: 'cp-bud-reason' });
  async function submit() {
    setBusy(true); setError(null);
    try {
      await api.put('/ai/workspaces/{workspaceId}/budgets', { path: { workspaceId }, body: {
        metric: metric as 'tokens' | 'cost', ...(metric === 'cost' ? { currency: currency.trim().toUpperCase() } : {}), monthly_limit: Number(limit),
        soft_threshold_percent: Number(soft), enforcement: enforcement as 'soft' | 'hard', reason: reason.trim() } });
      toast.show({ message: t('app.aiControls.budgetSaved'), tone: 'success' });
      setReason(''); onSaved();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} className="cp-panel" aria-labelledby="cp-bud-title">
      <h3 id="cp-bud-title">{t('app.aiControls.setBudget')}</h3>
      <Select id="cp-bud-metric" label={t('app.aiControls.metric')} value={metric} onChange={(e) => setMetric(e.target.value)}
        options={[{ value: 'tokens', label: t('app.aiControls.metric.tokens') }, { value: 'cost', label: t('app.aiControls.metric.cost') }]} error={errors.fieldError('metric')} />
      {metric === 'cost' && <TextField id="cp-bud-currency" label={t('app.aiControls.currency')} hint={t('app.aiControls.currencyHint')} required maxLength={3} dir="ltr"
        value={currency} onChange={(e) => setCurrency(e.target.value)} error={errors.fieldError('currency')} />}
      <TextField id="cp-bud-limit" label={t('app.aiControls.monthlyLimit')} required inputMode="decimal" dir="ltr" value={limit} onChange={(e) => setLimit(e.target.value)}
        error={errors.fieldError('monthly_limit')} />
      <TextField id="cp-bud-soft" label={t('app.aiControls.softThreshold')} hint={t('app.aiControls.softThresholdHint')} required type="number" min={1} max={100}
        value={soft} onChange={(e) => setSoft(e.target.value)} error={errors.fieldError('soft_threshold_percent')} />
      <RadioGroup id="cp-bud-enf" label={t('app.aiControls.enforcement')} value={enforcement} onChange={setEnforcement} error={errors.fieldError('enforcement')}
        options={[{ value: 'soft', label: t('app.aiControls.enforcement.soft') }, { value: 'hard', label: t('app.aiControls.enforcement.hard') }]} />
      <TextArea id="cp-bud-reason" label={t('ui.confirm.reasonLabel')} required minLength={5} maxLength={500} rows={2} value={reason} onChange={(e) => setReason(e.target.value)}
        error={errors.fieldError('reason')} />
      <Button type="submit" variant="primary" loading={busy}>{t('app.aiControls.saveBudget')}</Button>
      {errors.general ? <ProblemNotice error={errors.general} /> : null}
    </Form>
  );
}

function BudgetsPanel() {
  const { t, fmt } = useI18n();
  const { api, can, workspaceId, workspace } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const budgets = useQuery((signal) => api.get('/ai/workspaces/{workspaceId}/budgets', { path: { workspaceId: workspaceId! }, signal }), [workspaceId, nonce], !!workspaceId);
  if (!workspaceId) return <p className="cp-muted">{t('app.aiControls.chooseWorkspace')}</p>;
  const amount = (b: Budget, v: string) => (b.metric === 'cost' && b.currency ? fmt.money(Number(v), b.currency) : fmt.number(Number(v)));
  const columns: Column<Budget>[] = [
    { key: 'metric', header: t('app.aiControls.metric'), rowHeader: true, cell: (b) => t(`app.aiControls.metric.${b.metric}`) },
    { key: 'used', header: t('app.aiControls.used'), align: 'end', cell: (b) => amount(b, b.used) },
    { key: 'limit', header: t('app.aiControls.monthlyLimit'), align: 'end', cell: (b) => amount(b, b.monthly_limit) },
    { key: 'enforcement', header: t('app.aiControls.enforcement'), cell: (b) => t(`app.aiControls.enforcement.${b.enforcement}`) },
    { key: 'state', header: t('app.common.status'), cell: (b) => <StatusTag status={b.state} tone={b.state === 'exhausted' ? 'danger' : b.state === 'ok' ? 'success' : 'warning'} /> },
    ...(can('removeAiBudget') ? [{ key: 'remove', header: t('app.common.actions'), cell: (b: Budget) => (
      <ConfirmAction triggerLabel={t('app.aiControls.removeBudget')} title={t('app.aiControls.removeBudget')} confirmLabel={t('app.aiControls.removeBudget')} tone="danger" triggerVariant="ghost"
        onConfirm={async (reason) => { await api.post('/ai/budgets/{budgetId}/remove', { path: { budgetId: b.id }, body: { reason } }); toast.show({ message: t('app.aiControls.budgetRemoved'), tone: 'info' }); setNonce((n) => n + 1); }} />
    ) }] : []),
  ];
  return (
    <div className="cp-stack">
      <DataCard title={t('app.aiControls.budgetsOf', { workspace: workspace?.name ?? '' })} query={budgets}>
        {(d) => (
          <div className="cp-stack">
            <p>{t('app.aiControls.budgetsIntro')}</p>
            <Table caption={t('app.aiControls.budgets')} columns={columns} rows={d.budgets} rowKey={(b) => b.id} empty={t('app.aiControls.noBudgets')} />
            {d.budgets.some((b) => Number(b.unpriced_calls) > 0) && <p className="cp-notice">{t('app.aiControls.unpriced')}</p>}
          </div>
        )}
      </DataCard>
      {can('setAiBudget') && <BudgetForm workspaceId={workspaceId} onSaved={() => setNonce((n) => n + 1)} />}
    </div>
  );
}

// ------------------------------------------------------------ documents
function DocumentForm({ onSaved }: { onSaved: () => void }) {
  const { t, locale } = useI18n();
  const { api, workspaceId } = useSession();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState('style_guide');
  const [language, setLanguage] = useState(locale.language);
  const [body, setBody] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { title: 'cp-doc-title', kind: 'cp-doc-kind', language: 'cp-doc-language', body: 'cp-doc-body' });
  async function submit() {
    setBusy(true); setError(null);
    try {
      await api.post('/ai/knowledge-documents', { body: { workspace_id: workspaceId, title: title.trim(), kind: kind as Document['kind'], language: language.trim(), body: body.trim() } });
      toast.show({ message: t('app.aiControls.documentSubmitted'), tone: 'success' });
      setTitle(''); setBody(''); onSaved();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} className="cp-panel" aria-labelledby="cp-doc-form">
      <h3 id="cp-doc-form">{t('app.aiControls.submitDocument')}</h3>
      <p className="cp-muted">{t('app.aiControls.documentRule')}</p>
      <TextField id="cp-doc-title" label={t('app.aiControls.documentTitle')} required minLength={3} maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} error={errors.fieldError('title')} />
      <Select id="cp-doc-kind" label={t('app.aiControls.documentKind')} value={kind} onChange={(e) => setKind(e.target.value)} error={errors.fieldError('kind')}
        options={['policy', 'style_guide', 'glossary', 'reference', 'other'].map((k) => ({ value: k, label: t(`app.aiControls.kind.${k}`) }))} />
      <TextField id="cp-doc-language" label={t('app.aiControls.documentLanguage')} hint={t('app.aiControls.documentLanguageHint')} required dir="ltr" value={language}
        onChange={(e) => setLanguage(e.target.value)} error={errors.fieldError('language')} />
      <TextArea id="cp-doc-body" label={t('app.aiControls.documentBody')} required rows={8} minLength={20} maxLength={200000} dir="auto" value={body} onChange={(e) => setBody(e.target.value)}
        error={errors.fieldError('body')} />
      <Button type="submit" variant="primary" loading={busy}>{t('app.aiControls.submitDocument')}</Button>
      {errors.general ? <ProblemNotice error={errors.general} /> : null}
    </Form>
  );
}

function DocumentsPanel() {
  const { t } = useI18n();
  const { api, can, me } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const docs = useQuery((signal) => collect(api.paginate('/ai/knowledge-documents', { signal })), [nonce]);
  const decide = (d: Document, decision: 'approved' | 'rejected' | 'retired') => (
    <ConfirmAction key={decision} triggerLabel={t(`app.aiControls.decision.${decision}`)} title={t(`app.aiControls.decision.${decision}`)} confirmLabel={t(`app.aiControls.decision.${decision}`)}
      description={t('app.aiControls.decisionHint', { title: d.title })} tone={decision === 'approved' ? 'primary' : 'danger'} triggerVariant={decision === 'approved' ? 'secondary' : 'ghost'}
      onConfirm={async (reason) => { await api.post('/ai/knowledge-documents/{documentId}/decision', { path: { documentId: d.id }, body: { decision, reason } }); toast.show({ message: t('app.aiControls.decided'), tone: 'info' }); setNonce((n) => n + 1); }} />
  );
  const columns: Column<Document>[] = [
    { key: 'title', header: t('app.aiControls.documentTitle'), rowHeader: true, cell: (d) => d.title },
    { key: 'kind', header: t('app.aiControls.documentKind'), cell: (d) => t(`app.aiControls.kind.${d.kind}`) },
    { key: 'language', header: t('app.aiControls.documentLanguage'), cell: (d) => <code dir="ltr">{d.language}</code> },
    { key: 'scope', header: t('app.shell.workspace'), cell: (d) => (d.workspace_id ? <Id value={d.workspace_id} /> : t('app.settings.wholeTenant')) },
    { key: 'status', header: t('app.common.status'), cell: (d) => <StatusTag status={d.status} /> },
    { key: 'when', header: t('app.aiControls.submitted'), cell: (d) => <When value={d.created_at} /> },
    ...(can('decideAiKnowledgeDocument') ? [{ key: 'act', header: t('app.common.actions'), cell: (d: Document) => (
      <div className="cp-row">
        {d.status === 'pending' && d.submitted_by !== me.user.id && [decide(d, 'approved'), decide(d, 'rejected')]}
        {d.status === 'approved' && decide(d, 'retired')}
      </div>
    ) }] : []),
  ];
  return (
    <div className="cp-stack">
      <DataCard title={t('app.aiControls.documents')} query={docs}>
        {(d) => (
          <div className="cp-stack">
            <p>{t('app.aiControls.documentsIntro')}</p>
            <Table caption={t('app.aiControls.documents')} columns={columns} rows={d} rowKey={(x) => x.id} empty={t('app.aiControls.noDocuments')} />
          </div>
        )}
      </DataCard>
      {can('submitAiKnowledgeDocument') && <DocumentForm onSaved={() => setNonce((n) => n + 1)} />}
    </div>
  );
}

// ------------------------------------------------------------ disclosure
function DisclosurePanel() {
  const { t, locale } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const policy = useQuery((signal) => api.get('/ai/disclosure-policy', { signal }), [nonce]);
  const [mode, setMode] = useState<string | null>(null);
  const [language, setLanguage] = useState(locale.language);
  const [label, setLabel] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { mode: 'cp-disc-mode', labels: 'cp-disc-label', reason: 'cp-disc-reason' });
  async function submit(current: string) {
    setBusy(true); setError(null);
    try {
      await api.put('/ai/disclosure-policy', { body: { mode: (mode ?? current) as 'ai_generated' | 'ai_assisted',
        labels: label.trim() && language.trim() ? { [language.trim()]: label.trim() } : {}, reason: reason.trim() } });
      toast.show({ message: t('app.aiControls.disclosureSaved'), tone: 'success' });
      setReason(''); setNonce((n) => n + 1);
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <DataCard title={t('app.aiControls.disclosure')} query={policy}>
      {(d) => {
        const current = d.policy?.mode ?? d.country_scope ?? 'ai_generated';
        return (
          <div className="cp-stack">
            <p>{t('app.aiControls.disclosureIntro')}</p>
            <Facts items={[
              [t('app.aiControls.disclosureMode'), t(`app.aiControls.mode.${current}`)],
              !!d.country_scope && [t('app.aiControls.countryRule'), t(`app.aiControls.mode.${d.country_scope}`)],
              ...Object.entries((d.policy?.labels ?? {}) as Record<string, string>).map(([lang, text]) => [<code dir="ltr" key={lang}>{lang}</code>, <span lang={lang} dir="auto" key={lang}>{text}</span>] as const),
            ]} />
            {can('setAiDisclosurePolicy') && (
              <Form onSubmit={() => void submit(current)} errors={errors} className="cp-panel" aria-labelledby="cp-disc-title">
                <h3 id="cp-disc-title">{t('app.aiControls.changeDisclosure')}</h3>
                <RadioGroup id="cp-disc-mode" label={t('app.aiControls.disclosureMode')} value={mode ?? current} onChange={setMode}
                  options={[{ value: 'ai_generated', label: t('app.aiControls.mode.ai_generated') }, { value: 'ai_assisted', label: t('app.aiControls.mode.ai_assisted') }]} />
                <TextField id="cp-disc-language" label={t('app.aiControls.documentLanguage')} dir="ltr" value={language} onChange={(e) => setLanguage(e.target.value)} />
                <TextField id="cp-disc-label" label={t('app.aiControls.label')} hint={t('app.aiControls.labelHint')} maxLength={200} dir="auto" value={label}
                  onChange={(e) => setLabel(e.target.value)} error={errors.fieldError('labels')} />
                <TextArea id="cp-disc-reason" label={t('ui.confirm.reasonLabel')} required minLength={5} maxLength={500} rows={2} value={reason} onChange={(e) => setReason(e.target.value)}
                  error={errors.fieldError('reason')} />
                <Button type="submit" variant="primary" loading={busy}>{t('app.aiControls.saveDisclosure')}</Button>
                {errors.general ? <ProblemNotice error={errors.general} /> : null}
              </Form>
            )}
          </div>
        );
      }}
    </DataCard>
  );
}
