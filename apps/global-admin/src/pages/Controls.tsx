import { Select, StatusTag, Table, TextField, useI18n } from '@thyron/ui';
import { useState } from 'react';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, useLoad } from '../lib/load.js';
import type { AiAgent, AiTaskType, PlatformRateLimit } from '../lib/types.js';

/**
 * Platform controls (M18): the AI agents and task types, each switched on
 * or off for every customer with a reason (an agent's tools are fixed by
 * migration and never edited here), and the platform rate limits the
 * connectors and the scheduler obey. Super administrators change them;
 * operators and national administrators read them.
 */
export function Controls() {
  const { t } = useI18n();
  return (
    <div className="ga-page">
      <PageHeader title={t('ga.controls.title')} intro={t('ga.controls.intro')} />
      <AiSwitches />
      <RateLimits />
    </div>
  );
}

function Switch({ kind, code, name, status, onDone }: { kind: 'agent' | 'taskType'; code: string; name: string; status: string; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const next = status === 'active' ? 'disabled' : 'active';
  const label = t(next === 'disabled' ? 'ga.controls.disable' : 'ga.controls.enable');
  return (
    <ActionForm triggerLabel={label} title={t(next === 'disabled' ? 'ga.controls.disableTitle' : 'ga.controls.enableTitle', { name })}
      description={t(kind === 'agent' ? 'ga.controls.agentHint' : 'ga.controls.taskTypeHint')} submitLabel={label} tone={next === 'disabled' ? 'danger' : 'primary'} triggerVariant="secondary"
      onSubmit={async (reason) => {
        if (kind === 'agent') await api.patch('/global/ai-agents/{agentCode}', { path: { agentCode: code }, body: { status: next, reason } });
        else await api.patch('/global/ai-task-types/{taskTypeCode}', { path: { taskTypeCode: code }, body: { status: next, reason } });
      }} onDone={onDone} />
  );
}

function AiSwitches() {
  const { t, fmt } = useI18n();
  const { api, role } = useSession();
  const loaded = useLoad(async () => {
    const [agents, types] = await Promise.all([all(api.paginate('/global/agents')), all(api.paginate('/global/ai-task-types'))]);
    return { agents, types };
  });
  const manage = can.superOnly(role);
  return (
    <Section id="ga-controls-ai" title={t('ga.controls.ai')}>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table<AiAgent> caption={t('ga.controls.agents')} rows={loaded.data?.agents ?? []} rowKey={(a) => a.code} loading={loaded.loading} empty={t('ga.controls.none')}
        columns={[
          { key: 'name', header: t('ga.field.name'), rowHeader: true, cell: (a) => a.name },
          { key: 'code', header: t('ga.field.code'), cell: (a) => <Code>{a.code}</Code> },
          { key: 'tools', header: t('ga.controls.tools'), cell: (a) => fmt.list(a.allowed_tools) },
          { key: 'publish', header: t('ga.controls.mayPublish'), cell: (a) => t(a.may_publish ? 'ga.common.yes' : 'ga.common.no') },
          { key: 'status', header: t('ga.field.status'), cell: (a) => <StatusTag status={a.status} /> },
          ...(manage ? [{ key: 'switch', header: t('ga.ops.actions'), cell: (a: AiAgent) => <Switch kind="agent" code={a.code} name={a.name} status={a.status} onDone={loaded.reload} /> }] : []),
        ]} />
      <Table<AiTaskType> caption={t('ga.controls.taskTypes')} rows={loaded.data?.types ?? []} rowKey={(x) => x.code} loading={loaded.loading} empty={t('ga.controls.none')}
        columns={[
          { key: 'name', header: t('ga.field.name'), rowHeader: true, cell: (x) => x.name },
          { key: 'code', header: t('ga.field.code'), cell: (x) => <Code>{x.code}</Code> },
          { key: 'agent', header: t('ga.controls.agent'), cell: (x) => <Code>{x.agent_code}</Code> },
          { key: 'review', header: t('ga.controls.review'), cell: (x) => t(x.requires_review ? 'ga.common.yes' : 'ga.common.no') },
          { key: 'tokens', header: t('ga.controls.maxTokens'), cell: (x) => fmt.number(x.max_tokens) },
          { key: 'status', header: t('ga.field.status'), cell: (x) => <StatusTag status={x.status} /> },
          ...(manage ? [{ key: 'switch', header: t('ga.ops.actions'), cell: (x: AiTaskType) => <Switch kind="taskType" code={x.code} name={x.name} status={x.status} onDone={loaded.reload} /> }] : []),
        ]} />
    </Section>
  );
}

function EditLimit({ limit, onDone }: { limit: PlatformRateLimit; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [windowSeconds, setWindow] = useState('');
  const [max, setMax] = useState('');
  const [source, setSource] = useState('');
  const positive = (v: string) => (/^\d+$/.test(v) && Number(v) >= 1 ? undefined : t('ga.controls.positive'));
  return (
    <ActionForm triggerLabel={t('ga.controls.edit')} title={t('ga.controls.editTitle', { platform: limit.platform_code ?? '', operation: limit.operation })}
      description={t('ga.controls.limitHint')} submitLabel={t('ga.action.save')} triggerVariant="secondary"
      fields={{ window_seconds: 'ga-rl-window', max_requests: 'ga-rl-max', source: 'ga-rl-source' }}
      onOpen={() => { setWindow(String(limit.window_seconds)); setMax(String(limit.max_requests)); setSource(limit.source); }}
      validate={() => ({ window_seconds: positive(windowSeconds), max_requests: positive(max), source: source.trim().length >= 5 ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => {
        await api.patch('/global/rate-limits/{rateLimitId}', { path: { rateLimitId: limit.id }, body: { window_seconds: Number(windowSeconds), max_requests: Number(max), source: source.trim(), reason } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id="ga-rl-window" label={t('ga.controls.window')} type="number" inputMode="numeric" min={1} required value={windowSeconds} onChange={(e) => setWindow(e.target.value)} error={errors.fieldError('window_seconds')} />
          <TextField id="ga-rl-max" label={t('ga.controls.maxRequests')} type="number" inputMode="numeric" min={1} required value={max} onChange={(e) => setMax(e.target.value)} error={errors.fieldError('max_requests')} />
          <TextField id="ga-rl-source" label={t('ga.controls.source')} hint={t('ga.controls.sourceHint')} required value={source} onChange={(e) => setSource(e.target.value)} error={errors.fieldError('source')} />
        </>
      )}
    </ActionForm>
  );
}

function RateLimits() {
  const { t, fmt } = useI18n();
  const { api, role } = useSession();
  const [platform, setPlatform] = useState('');
  const loaded = useLoad(() => all(api.paginate('/global/rate-limits')));
  const rows = (loaded.data ?? []).filter((r) => !platform || r.platform_code === platform);
  const platforms = [...new Set((loaded.data ?? []).map((r) => r.platform_code).filter((x): x is string => !!x))].sort();
  return (
    <Section id="ga-controls-limits" title={t('ga.controls.limits')}>
      <p>{t('ga.controls.limitsIntro')}</p>
      <Select id="ga-rl-platform" label={t('ga.controls.platform')} value={platform} onChange={(e) => setPlatform(e.target.value)} placeholder={t('ga.rules.filterAll')}
        options={platforms.map((p) => ({ value: p, label: p }))} />
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table<PlatformRateLimit> caption={t('ga.controls.limits')} rows={rows} rowKey={(r) => r.id} loading={loaded.loading} empty={t('ga.controls.none')}
        columns={[
          { key: 'platform', header: t('ga.controls.platform'), rowHeader: true, cell: (r) => <Code>{r.platform_code ?? r.platform_id}</Code> },
          { key: 'scope', header: t('ga.controls.scope'), cell: (r) => r.scope },
          { key: 'operation', header: t('ga.controls.operation'), cell: (r) => <Code>{r.operation}</Code> },
          { key: 'limit', header: t('ga.controls.limit'), cell: (r) => t('ga.controls.limitValue', { max: fmt.number(r.max_requests), seconds: fmt.number(r.window_seconds) }) },
          { key: 'source', header: t('ga.controls.source'), cell: (r) => r.source },
          ...(can.superOnly(role) ? [{ key: 'edit', header: t('ga.ops.actions'), cell: (r: PlatformRateLimit) => <EditLimit limit={r} onDone={loaded.reload} /> }] : []),
        ]} />
    </Section>
  );
}
