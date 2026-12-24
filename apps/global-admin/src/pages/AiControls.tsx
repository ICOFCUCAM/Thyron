import { Checkbox, RadioGroup, Select, StatusTag, Table, TextArea, TextField, useI18n } from '@thyron/ui';
import type { components } from '@thyron/web-core';
import { useState } from 'react';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, parseObject, useLoad } from '../lib/load.js';

type S = components['schemas'];
type Offer = S['AiProviderOffer'];
type Config = S['AiProviderConfig'];
type Prompt = S['AiPromptVersion'];
type EvalCase = S['AiEvalCase'];
type Feedback = S['AiFeedbackCount'];
type Price = S['AiPrice'];

const entryOf = (o: { provider: string; model: string; region: string }) => `${o.provider}/${o.model}@${o.region}`;

/**
 * AI controls (M21, specification 03 §6.3 to §6.5): the provider chain, the
 * prompt library with its evaluations, the evaluation cases, customers'
 * feedback and the provider prices behind workspace budgets.
 *
 * The provider configuration only narrows what the deployment offers (its
 * own settings): a change is proposed by one super administrator, approved by
 * another, and applies to the next AI task without a restart. API keys never
 * appear here: only whether each provider's key is configured.
 */
export function AiControls() {
  const { t } = useI18n();
  const { role } = useSession();
  return (
    <div className="ga-page">
      <PageHeader title={t('ga.ai.title')} intro={t('ga.ai.intro')} />
      <Providers />
      <Prompts />
      <EvalCases />
      <FeedbackSummary />
      {can.superOnly(role) && <Prices />}
    </div>
  );
}

// ------------------------------------------------------------ providers
function Propose({ offer, onDone }: { offer: Offer[]; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [mode, setMode] = useState<'deployment' | 'custom'>('custom');
  const [picked, setPicked] = useState<string[]>([]);
  const usable = offer.filter((o) => o.key_configured);
  return (
    <ActionForm triggerLabel={t('ga.ai.propose')} title={t('ga.ai.proposeTitle')} description={t('ga.ai.proposeHint')} submitLabel={t('ga.ai.propose')}
      triggerVariant="primary" fields={{ entries: 'ga-ai-entries' }}
      onOpen={() => { setMode('custom'); setPicked([]); }}
      validate={() => ({ entries: mode === 'custom' && picked.length === 0 ? t('ga.ai.pickOne') : undefined })}
      onSubmit={async (reason) => {
        const entries = picked.map((k) => usable.find((o) => entryOf(o) === k)!).map(({ provider, model, region }) => ({ provider, model, region }));
        await api.post('/global/ai/provider-configs', { body: mode === 'deployment' ? { mode, reason } : { mode, entries, reason } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <RadioGroup id="ga-ai-mode" label={t('ga.ai.mode')} value={mode} onChange={(v) => setMode(v as 'deployment' | 'custom')}
            options={[{ value: 'custom', label: t('ga.ai.mode.custom') }, { value: 'deployment', label: t('ga.ai.mode.deployment') }]} />
          {mode === 'custom' && (
            <fieldset className="ga-fieldset" id="ga-ai-entries" aria-describedby="ga-ai-entries-hint">
              <legend>{t('ga.ai.entries')}</legend>
              <p id="ga-ai-entries-hint" className="ga-muted">{t('ga.ai.entriesHint')}</p>
              {usable.map((o) => {
                const k = entryOf(o);
                const at = picked.indexOf(k);
                return (
                  <Checkbox key={k} id={`ga-ai-entry-${k.replace(/[^a-zA-Z0-9_-]/g, '-')}`} checked={at >= 0}
                    label={at >= 0 ? t('ga.ai.entryPicked', { position: String(at + 1), entry: k }) : k}
                    onChange={(e) => setPicked((p) => (e.target.checked ? [...p, k] : p.filter((x) => x !== k)))} />
                );
              })}
              {errors.fieldError('entries') && <p className="ga-field-error" role="alert">{errors.fieldError('entries')}</p>}
            </fieldset>
          )}
        </>
      )}
    </ActionForm>
  );
}

function DecideConfig({ config, onDone }: { config: Config; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [approve, setApprove] = useState('approve');
  return (
    <ActionForm triggerLabel={t('ga.ai.decide')} title={t('ga.ai.decideTitle', { version: String(config.version) })} description={t('ga.ai.decideHint')}
      submitLabel={t('ga.action.save')} triggerVariant="secondary" onOpen={() => setApprove('approve')}
      onSubmit={async (reason) => {
        await api.post('/global/ai/provider-configs/{configId}/decision', { path: { configId: config.id }, body: { approve: approve === 'approve', reason } });
      }} onDone={onDone}>
      {() => (
        <RadioGroup id="ga-ai-decision" label={t('ga.ai.decision')} value={approve} onChange={setApprove}
          options={[{ value: 'approve', label: t('ga.ai.approve') }, { value: 'reject', label: t('ga.ai.reject') }]} />
      )}
    </ActionForm>
  );
}

function Withdraw({ config, onDone }: { config: Config; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  return (
    <ActionForm triggerLabel={t('ga.ai.withdraw')} title={t('ga.ai.withdrawTitle', { version: String(config.version) })} submitLabel={t('ga.ai.withdraw')}
      tone="danger" triggerVariant="ghost"
      onSubmit={async (reason) => { await api.post('/global/ai/provider-configs/{configId}/withdraw', { path: { configId: config.id }, body: { reason } }); }}
      onDone={onDone} />
  );
}

function Providers() {
  const { t, fmt } = useI18n();
  const { api, role } = useSession();
  const loaded = useLoad(() => api.get('/global/ai/providers'));
  const manage = can.superOnly(role);
  const yes = (b: boolean) => t(b ? 'ga.common.yes' : 'ga.common.no');
  return (
    <Section id="ga-ai-providers" title={t('ga.ai.providers')} actions={manage && loaded.data ? <Propose offer={loaded.data.offer} onDone={loaded.reload} /> : undefined}>
      <p>{t('ga.ai.providersIntro')}</p>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table<Offer> caption={t('ga.ai.offer')} rows={loaded.data?.offer ?? []} rowKey={entryOf} loading={loaded.loading} empty={t('ga.ai.noOffer')}
        columns={[
          { key: 'provider', header: t('ga.ai.provider'), rowHeader: true, cell: (o) => <Code>{o.provider}</Code> },
          { key: 'model', header: t('ga.ai.model'), cell: (o) => <Code>{o.model}</Code> },
          { key: 'region', header: t('ga.ai.region'), cell: (o) => <Code>{o.region}</Code> },
          { key: 'position', header: t('ga.ai.position'), cell: (o) => (o.is_default ? fmt.number(o.deployment_position) : t('ga.ai.alternative')) },
          { key: 'key', header: t('ga.ai.keyConfigured'), cell: (o) => <StatusTag status={o.key_configured ? 'configured' : 'not_configured'} tone={o.key_configured ? 'success' : 'warning'} /> },
          { key: 'streaming', header: t('ga.ai.streaming'), cell: (o) => yes(o.streaming) },
          { key: 'media', header: t('ga.ai.media'), cell: (o) => (o.media_capabilities.length ? fmt.list(o.media_capabilities.map((m) => t(`ga.ai.capability.${m}`))) : t('ga.ai.mediaOff')) },
        ]} />
      <Table<Config> caption={t('ga.ai.configurations')} rows={loaded.data?.configurations ?? []} rowKey={(c) => c.id} loading={loaded.loading} empty={t('ga.ai.noConfigurations')}
        columns={[
          { key: 'version', header: t('ga.ai.version'), rowHeader: true, cell: (c) => fmt.number(c.version) },
          { key: 'mode', header: t('ga.ai.mode'), cell: (c) => t(`ga.ai.mode.${c.mode}`) },
          { key: 'entries', header: t('ga.ai.entries'), cell: (c) => (c.mode === 'deployment' ? t('ga.ai.deploymentChain') : <ol className="ga-plain-list">{c.entries.map((e) => <li key={entryOf(e)}><Code>{entryOf(e)}</Code></li>)}</ol>) },
          { key: 'reason', header: t('ga.ai.reason'), cell: (c) => c.reason ?? '' },
          { key: 'status', header: t('ga.field.status'), cell: (c) => <StatusTag status={c.status} /> },
          { key: 'when', header: t('ga.ai.when'), cell: (c) => (c.proposed_at ? fmt.dateTime(c.proposed_at) : '') },
          ...(manage ? [{ key: 'act', header: t('ga.ops.actions'), cell: (c: Config) => (c.status === 'proposed'
            ? <div className="ga-actions"><DecideConfig config={c} onDone={loaded.reload} /><Withdraw config={c} onDone={loaded.reload} /></div> : null) }] : []),
        ]} />
    </Section>
  );
}

// ------------------------------------------------------------ prompt library
function NewVersion({ agents, onDone }: { agents: string[]; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [agent, setAgent] = useState('');
  const [instructions, setInstructions] = useState('');
  const [note, setNote] = useState('');
  return (
    <ActionForm triggerLabel={t('ga.ai.newVersion')} title={t('ga.ai.newVersion')} description={t('ga.ai.newVersionHint')} submitLabel={t('ga.action.save')}
      triggerVariant="primary" reason="none" fields={{ agent_code: 'ga-ai-agent', instructions: 'ga-ai-instructions', change_note: 'ga-ai-note' }}
      onOpen={() => { setAgent(''); setInstructions(''); setNote(''); }}
      validate={() => ({ agent_code: agent ? undefined : t('ga.form.required'), instructions: instructions.trim().length >= 40 ? undefined : t('ga.ai.instructionsShort'),
        change_note: note.trim().length >= 5 ? undefined : t('ga.form.required') })}
      onSubmit={async () => { await api.post('/global/ai/prompts', { body: { agent_code: agent, instructions: instructions.trim(), change_note: note.trim() } }); }}
      onDone={onDone}>
      {(errors) => (
        <>
          <Select id="ga-ai-agent" label={t('ga.controls.agent')} required value={agent} onChange={(e) => setAgent(e.target.value)} placeholder={t('ga.ai.chooseAgent')}
            options={agents.map((a) => ({ value: a, label: a }))} error={errors.fieldError('agent_code')} />
          <TextArea id="ga-ai-instructions" label={t('ga.ai.instructions')} hint={t('ga.ai.instructionsHint')} required rows={10} maxLength={20000} showCount dir="auto"
            value={instructions} onChange={(e) => setInstructions(e.target.value)} error={errors.fieldError('instructions')} />
          <TextField id="ga-ai-note" label={t('ga.ai.changeNote')} required value={note} onChange={(e) => setNote(e.target.value)} error={errors.fieldError('change_note')} />
        </>
      )}
    </ActionForm>
  );
}

function Evaluate({ version, onDone }: { version: Prompt; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  return (
    <ActionForm triggerLabel={t('ga.ai.evaluate')} title={t('ga.ai.evaluateTitle', { agent: version.agent_code, version: String(version.version) })}
      description={t('ga.ai.evaluateHint')} submitLabel={t('ga.ai.evaluate')} triggerVariant="secondary" reason="none"
      onSubmit={async () => { await api.post('/global/ai/prompts/{versionId}/evaluations', { path: { versionId: version.id } }); }} onDone={onDone} />
  );
}

function Release({ version, onDone }: { version: Prompt; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [release, setRelease] = useState('release');
  return (
    <ActionForm triggerLabel={t('ga.ai.decide')} title={t('ga.ai.releaseTitle', { agent: version.agent_code, version: String(version.version) })}
      description={t('ga.ai.releaseHint')} submitLabel={t('ga.action.save')} triggerVariant="secondary" onOpen={() => setRelease('release')}
      onSubmit={async (reason) => { await api.post('/global/ai/prompts/{versionId}/decision', { path: { versionId: version.id }, body: { release: release === 'release', reason } }); }}
      onDone={onDone}>
      {() => (
        <RadioGroup id="ga-ai-release" label={t('ga.ai.decision')} value={release} onChange={setRelease}
          options={[{ value: 'release', label: t('ga.ai.release') }, { value: 'reject', label: t('ga.ai.reject') }]} />
      )}
    </ActionForm>
  );
}

function Retire({ version, onDone }: { version: Prompt; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  return (
    <ActionForm triggerLabel={t('ga.ai.retire')} title={t('ga.ai.retireTitle', { agent: version.agent_code, version: String(version.version) })}
      description={t('ga.ai.retireHint')} submitLabel={t('ga.ai.retire')} tone="danger" triggerVariant="ghost"
      onSubmit={async (reason) => { await api.post('/global/ai/prompts/{versionId}/retire', { path: { versionId: version.id }, body: { reason } }); }} onDone={onDone} />
  );
}

function RunSummary({ run }: { run: Prompt['latest_run'] }) {
  const { t, fmt } = useI18n();
  if (!run) return <>{t('ga.ai.notEvaluated')}</>;
  return (
    <span className="ga-inline">
      <StatusTag status={run.status} />
      {run.cases_total != null && <span>{t('ga.ai.passed', { passed: fmt.number(run.cases_passed ?? 0), total: fmt.number(run.cases_total) })}</span>}
      {run.regression && <StatusTag status="regression" tone="danger" />}
    </span>
  );
}

function Prompts() {
  const { t, fmt } = useI18n();
  const { api, role } = useSession();
  const [agent, setAgent] = useState('');
  const agents = useLoad(async () => (await all(api.paginate('/global/agents'))).map((a) => a.code).sort());
  const loaded = useLoad(() => api.get('/global/ai/prompts', { query: agent ? { agent_code: agent } : {} }), [agent]);
  const manage = can.superOnly(role);
  return (
    <Section id="ga-ai-prompts" title={t('ga.ai.prompts')} actions={manage ? <NewVersion agents={agents.data ?? []} onDone={loaded.reload} /> : undefined}>
      <p>{t('ga.ai.promptsIntro')}</p>
      <Select id="ga-ai-prompt-agent" label={t('ga.controls.agent')} value={agent} onChange={(e) => setAgent(e.target.value)} placeholder={t('ga.rules.filterAll')}
        options={(agents.data ?? []).map((a) => ({ value: a, label: a }))} />
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table<Prompt> caption={t('ga.ai.prompts')} rows={loaded.data ?? []} rowKey={(p) => p.id} loading={loaded.loading} empty={t('ga.ai.noPrompts')}
        columns={[
          { key: 'agent', header: t('ga.controls.agent'), rowHeader: true, cell: (p) => <Code>{p.agent_code}</Code> },
          { key: 'version', header: t('ga.ai.version'), cell: (p) => fmt.number(p.version) },
          { key: 'note', header: t('ga.ai.changeNote'), cell: (p) => p.change_note ?? '' },
          { key: 'status', header: t('ga.field.status'), cell: (p) => <StatusTag status={p.status} /> },
          { key: 'run', header: t('ga.ai.evaluation'), cell: (p) => <RunSummary run={p.latest_run} /> },
          { key: 'act', header: t('ga.ops.actions'), cell: (p) => (p.status === 'retired' || p.status === 'rejected' ? null : (
            <div className="ga-actions">
              {p.status === 'draft' && can.readPlatform(role) && <Evaluate version={p} onDone={loaded.reload} />}
              {p.status === 'draft' && manage && <Release version={p} onDone={loaded.reload} />}
              {p.status === 'released' && manage && <Retire version={p} onDone={loaded.reload} />}
            </div>
          )) },
        ]} />
    </Section>
  );
}

// ------------------------------------------------------------ evaluation cases
function NewCase({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [f, setF] = useState({ agent_code: '', task_type: '', category: 'quality', name: '', input: '', checks: '', rubric: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <ActionForm triggerLabel={t('ga.ai.newCase')} title={t('ga.ai.newCase')} description={t('ga.ai.newCaseHint')} submitLabel={t('ga.action.save')} reason="none"
      fields={{ agent_code: 'ga-case-agent', task_type: 'ga-case-type', category: 'ga-case-category', name: 'ga-case-name', input: 'ga-case-input', checks: 'ga-case-checks', rubric: 'ga-case-rubric' }}
      onOpen={() => setF({ agent_code: '', task_type: '', category: 'quality', name: '', input: '', checks: '', rubric: '' })}
      validate={() => ({
        agent_code: f.agent_code.trim() ? undefined : t('ga.form.required'), task_type: f.task_type.trim() ? undefined : t('ga.form.required'),
        name: f.name.trim().length >= 3 ? undefined : t('ga.form.required'), input: parseObject(f.input) ? undefined : t('ga.ai.jsonObject'),
        checks: !f.checks.trim() || parseObject(f.checks) ? undefined : t('ga.ai.jsonObject'),
      })}
      onSubmit={async () => {
        await api.post('/global/ai/eval-cases', { body: {
          agent_code: f.agent_code.trim(), task_type: f.task_type.trim(), category: f.category as never, name: f.name.trim(),
          input: parseObject(f.input)!, ...(f.checks.trim() ? { checks: parseObject(f.checks)! } : {}), ...(f.rubric.trim() ? { rubric: f.rubric.trim() } : {}),
        } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id="ga-case-agent" label={t('ga.controls.agent')} required value={f.agent_code} onChange={set('agent_code')} error={errors.fieldError('agent_code')} />
          <TextField id="ga-case-type" label={t('ga.ai.taskType')} required value={f.task_type} onChange={set('task_type')} error={errors.fieldError('task_type')} />
          <Select id="ga-case-category" label={t('ga.ai.category')} required value={f.category} onChange={set('category')} error={errors.fieldError('category')}
            options={['quality', 'bias', 'safety'].map((c) => ({ value: c, label: t(`ga.ai.category.${c}`) }))} />
          <TextField id="ga-case-name" label={t('ga.field.name')} required value={f.name} onChange={set('name')} error={errors.fieldError('name')} />
          <TextArea id="ga-case-input" label={t('ga.ai.caseInput')} hint={t('ga.ai.caseInputHint')} required rows={4} dir="ltr" value={f.input} onChange={set('input')} error={errors.fieldError('input')} />
          <TextArea id="ga-case-checks" label={t('ga.ai.caseChecks')} hint={t('ga.ai.caseChecksHint')} rows={3} dir="ltr" value={f.checks} onChange={set('checks')} error={errors.fieldError('checks')} />
          <TextArea id="ga-case-rubric" label={t('ga.ai.rubric')} hint={t('ga.ai.rubricHint')} rows={3} value={f.rubric} onChange={set('rubric')} error={errors.fieldError('rubric')} />
        </>
      )}
    </ActionForm>
  );
}

function DecideCase({ c, onDone }: { c: EvalCase; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [status, setStatus] = useState('active');
  return (
    <ActionForm triggerLabel={t('ga.ai.decide')} title={t('ga.ai.caseDecideTitle', { name: c.name })} description={t('ga.ai.caseDecideHint')} submitLabel={t('ga.action.save')}
      triggerVariant="secondary" onOpen={() => setStatus('active')}
      onSubmit={async (reason) => { await api.post('/global/ai/eval-cases/{caseId}/decision', { path: { caseId: c.id }, body: { status: status as never, reason } }); }} onDone={onDone}>
      {() => (
        <RadioGroup id="ga-case-decision" label={t('ga.ai.decision')} value={status} onChange={setStatus}
          options={[{ value: 'active', label: t('ga.ai.caseActivate') }, { value: 'refused', label: t('ga.ai.reject') }, { value: 'retired', label: t('ga.ai.retire') }]} />
      )}
    </ActionForm>
  );
}

function EvalCases() {
  const { t } = useI18n();
  const { api, role } = useSession();
  const loaded = useLoad(() => api.get('/global/ai/eval-cases', { query: {} }));
  const manage = can.superOnly(role);
  return (
    <Section id="ga-ai-cases" title={t('ga.ai.cases')} actions={manage ? <NewCase onDone={loaded.reload} /> : undefined}>
      <p>{t('ga.ai.casesIntro')}</p>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table<EvalCase> caption={t('ga.ai.cases')} rows={loaded.data ?? []} rowKey={(c) => c.id} loading={loaded.loading} empty={t('ga.ai.noCases')}
        columns={[
          { key: 'name', header: t('ga.field.name'), rowHeader: true, cell: (c) => c.name },
          { key: 'agent', header: t('ga.controls.agent'), cell: (c) => <Code>{c.agent_code}</Code> },
          { key: 'category', header: t('ga.ai.category'), cell: (c) => t(`ga.ai.category.${c.category}`) },
          { key: 'origin', header: t('ga.ai.origin'), cell: (c) => t(`ga.ai.origin.${c.origin}`) },
          { key: 'rubric', header: t('ga.ai.rubric'), cell: (c) => t(c.rubric ? 'ga.common.yes' : 'ga.common.no') },
          { key: 'status', header: t('ga.field.status'), cell: (c) => <StatusTag status={c.status} /> },
          ...(manage ? [{ key: 'act', header: t('ga.ops.actions'), cell: (c: EvalCase) => (c.status === 'proposed' || c.status === 'active' ? <DecideCase c={c} onDone={loaded.reload} /> : null) }] : []),
        ]} />
    </Section>
  );
}

// ------------------------------------------------------------ feedback
function FeedbackSummary() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const loaded = useLoad(() => api.get('/global/ai/feedback-summary'));
  return (
    <Section id="ga-ai-feedback" title={t('ga.ai.feedback')}>
      <p>{t('ga.ai.feedbackIntro')}</p>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table<Feedback> caption={t('ga.ai.feedback')} rows={loaded.data ?? []} rowKey={(f) => `${f.agent_code}:${f.prompt_version_id ?? ''}`} loading={loaded.loading} empty={t('ga.ai.noFeedback')}
        columns={[
          { key: 'agent', header: t('ga.controls.agent'), rowHeader: true, cell: (f) => <Code>{f.agent_code}</Code> },
          { key: 'version', header: t('ga.ai.promptVersion'), cell: (f) => (f.prompt_version_id ? <Code>{f.prompt_version_id.slice(0, 8)}</Code> : t('ga.ai.builtIn')) },
          { key: 'up', header: t('ga.ai.thumbsUp'), cell: (f) => fmt.number(f.up) },
          { key: 'down', header: t('ga.ai.thumbsDown'), cell: (f) => fmt.number(f.down) },
          { key: 'comments', header: t('ga.ai.withComment'), cell: (f) => fmt.number(f.with_comment) },
        ]} />
    </Section>
  );
}

// ------------------------------------------------------------ prices
function SetPrice({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [f, setF] = useState({ provider: '', model: '', currency: '', input: '', output: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const amount = (v: string) => (/^\d+(\.\d{1,6})?$/.test(v.trim()) ? undefined : t('ga.ai.amount'));
  return (
    <ActionForm triggerLabel={t('ga.ai.setPrice')} title={t('ga.ai.setPrice')} description={t('ga.ai.priceHint')} submitLabel={t('ga.action.save')} triggerVariant="primary"
      fields={{ provider: 'ga-price-provider', model: 'ga-price-model', currency: 'ga-price-currency', input_per_million: 'ga-price-input', output_per_million: 'ga-price-output' }}
      onOpen={() => setF({ provider: '', model: '', currency: '', input: '', output: '' })}
      validate={() => ({ provider: f.provider.trim() ? undefined : t('ga.form.required'), model: f.model.trim() ? undefined : t('ga.form.required'),
        currency: /^[A-Za-z]{3}$/.test(f.currency.trim()) ? undefined : t('ga.ai.currency'), input_per_million: amount(f.input), output_per_million: amount(f.output) })}
      onSubmit={async (reason) => {
        await api.post('/global/ai/prices', { body: { provider: f.provider.trim(), model: f.model.trim(), currency: f.currency.trim().toUpperCase(),
          input_per_million: Number(f.input), output_per_million: Number(f.output), reason } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id="ga-price-provider" label={t('ga.ai.provider')} required dir="ltr" value={f.provider} onChange={set('provider')} error={errors.fieldError('provider')} />
          <TextField id="ga-price-model" label={t('ga.ai.model')} required dir="ltr" value={f.model} onChange={set('model')} error={errors.fieldError('model')} />
          <TextField id="ga-price-currency" label={t('ga.ai.currencyLabel')} hint={t('ga.ai.currencyHint')} required dir="ltr" maxLength={3} value={f.currency} onChange={set('currency')} error={errors.fieldError('currency')} />
          <TextField id="ga-price-input" label={t('ga.ai.inputPrice')} required inputMode="decimal" dir="ltr" value={f.input} onChange={set('input')} error={errors.fieldError('input_per_million')} />
          <TextField id="ga-price-output" label={t('ga.ai.outputPrice')} required inputMode="decimal" dir="ltr" value={f.output} onChange={set('output')} error={errors.fieldError('output_per_million')} />
        </>
      )}
    </ActionForm>
  );
}

function Prices() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const loaded = useLoad(() => api.get('/global/ai/prices'));
  return (
    <Section id="ga-ai-prices" title={t('ga.ai.prices')} actions={<SetPrice onDone={loaded.reload} />}>
      <p>{t('ga.ai.pricesIntro')}</p>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table<Price> caption={t('ga.ai.prices')} rows={loaded.data ?? []} rowKey={(p) => p.id} loading={loaded.loading} empty={t('ga.ai.noPrices')}
        columns={[
          { key: 'provider', header: t('ga.ai.provider'), rowHeader: true, cell: (p) => <Code>{p.provider}</Code> },
          { key: 'model', header: t('ga.ai.model'), cell: (p) => <Code>{p.model}</Code> },
          { key: 'input', header: t('ga.ai.inputPrice'), cell: (p) => fmt.money(Number(p.input_per_million), p.currency) },
          { key: 'output', header: t('ga.ai.outputPrice'), cell: (p) => fmt.money(Number(p.output_per_million), p.currency) },
          { key: 'from', header: t('ga.ai.from'), cell: (p) => fmt.dateTime(p.effective_from) },
          { key: 'reason', header: t('ga.ai.reason'), cell: (p) => p.reason },
        ]} />
    </Section>
  );
}
