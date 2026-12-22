import { Button, DateField, Dialog, ProblemReference, Select, StatusTag, Table, Tabs, TextArea, TextField, useI18n, useToast } from '@thyron/ui';
import { useEffect, useState } from 'react';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, PageHeader, Section } from '../components/Layout.js';
import { LoadError, ProblemDetail } from '../components/Problem.js';
import { all, parseObject, useLoad } from '../lib/load.js';
import type { Deployment, DeploymentHealth, Platform, ProductVersion, ServiceModule } from '../lib/types.js';

const MODES = ['shared_cloud', 'dedicated_cloud', 'private', 'hybrid'] as const;
const MODULE_STATUSES = ['available', 'preview', 'deprecated', 'withdrawn'] as const;
const PLATFORM_STATUSES = ['available', 'pending_approval', 'suspended'] as const;
const CHANNELS = ['stable', 'lts', 'preview'] as const;

function ChangeModule({ module, onDone }: { module: ServiceModule; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const init = () => ({ name: module.name, version: module.version ?? '', status: module.status as string });
  const [f, setF] = useState(init);
  const b = `ga-m-${module.code}`;
  return (
    <ActionForm triggerLabel={t('ga.action.change')} title={t('ga.registries.changeModule', { name: module.name })} description={t('ga.registries.moduleHint')}
      submitLabel={t('ga.action.save')} fields={{ name: `${b}-n`, version: `${b}-v`, status: `${b}-s` }} onOpen={() => setF(init())}
      onSubmit={async (reason) => {
        await api.patch('/global/modules/{moduleId}', { path: { moduleId: module.id! }, body: {
          reason, ...(f.name !== module.name ? { name: f.name } : {}), ...(f.version !== (module.version ?? '') ? { version: f.version } : {}),
          ...(f.status !== module.status ? { status: f.status as ServiceModule['status'] } : {}) } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={`${b}-n`} label={t('ga.field.name')} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={errors.fieldError('name')} />
          <TextField id={`${b}-v`} label={t('ga.field.version')} dir="ltr" value={f.version} onChange={(e) => setF({ ...f, version: e.target.value })} error={errors.fieldError('version')} />
          <Select id={`${b}-s`} label={t('ga.field.status')} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}
            options={MODULE_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
        </>
      )}
    </ActionForm>
  );
}

function ModulesTab() {
  const { api, role } = useSession();
  const { t } = useI18n();
  const loaded = useLoad(() => all(api.paginate('/global/modules')), []);
  return (
    <Section id="ga-reg-modules" title={t('ga.registries.modules')}>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.registries.modulesCaption')} rows={loaded.data ?? []} rowKey={(r) => r.code} loading={loaded.loading} empty={t('ga.registries.none')}
        columns={[
          { key: 'name', header: t('ga.field.name'), rowHeader: true, cell: (r) => <>{r.name} <Code>{r.code}</Code></> },
          { key: 'category', header: t('ga.field.category'), cell: (r) => t(`ga.category.${r.category}`) },
          { key: 'billing', header: t('ga.field.billing'), cell: (r) => t(`ga.billing.${r.billing_class ?? 'licensed'}`) },
          { key: 'legal', header: t('ga.field.legalAuthorisation'), cell: (r) => (r.requires_legal_authorisation ? t('ga.common.yes') : t('ga.common.no')) },
          { key: 'version', header: t('ga.field.version'), cell: (r) => (r.version ? <Code>{r.version}</Code> : '—') },
          { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
          ...(can.manageRegistries(role) ? [{ key: 'act', header: t('ga.field.actions'), cell: (r: ServiceModule) => <ChangeModule module={r} onDone={loaded.reload} /> }] : []),
        ]} />
    </Section>
  );
}

function PlatformForm({ platform, onDone }: { platform?: Platform; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const init = () => ({ code: platform?.code ?? '', name: platform?.name ?? '', condition: platform?.condition ?? '', status: (platform?.status ?? '') as string,
    capabilities: JSON.stringify(platform?.capabilities ?? {}, null, 2) });
  const [f, setF] = useState(init);
  const b = `ga-p-${platform?.id ?? 'new'}`;
  const ids = { code: `${b}-c`, name: `${b}-n`, condition: `${b}-cond`, status: `${b}-s`, capabilities: `${b}-cap` };
  return (
    <ActionForm triggerLabel={platform ? t('ga.action.change') : t('ga.registries.registerPlatform')} triggerVariant={platform ? undefined : 'primary'}
      title={platform ? t('ga.registries.changePlatform', { name: platform.name }) : t('ga.registries.registerPlatform')} submitLabel={t('ga.action.save')}
      reason={platform ? 'required' : 'none'} fields={ids} onOpen={() => setF(init())}
      validate={() => ({ code: platform || f.code.trim() ? undefined : t('ga.form.required'), name: f.name.trim() ? undefined : t('ga.form.required'),
        condition: platform || f.condition.trim() ? undefined : t('ga.form.required'), capabilities: parseObject(f.capabilities) ? undefined : t('ga.form.jsonObject') })}
      onSubmit={async (reason) => {
        const capabilities = parseObject(f.capabilities)!;
        if (platform) {
          await api.patch('/global/platforms/{platformId}', { path: { platformId: platform.id }, body: { reason, name: f.name.trim(), condition: f.condition, capabilities,
            ...(f.status && f.status !== platform.status ? { status: f.status as Platform['status'] } : {}) } });
        } else {
          await api.post('/global/platforms', { body: { code: f.code.trim(), name: f.name.trim(), condition: f.condition, capabilities,
            ...(f.status ? { status: f.status as Platform['status'] } : {}) } });
        }
      }} onDone={onDone}>
      {(errors) => (
        <>
          {!platform && <TextField id={ids.code} label={t('ga.field.code')} required dir="ltr" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} error={errors.fieldError('code')} />}
          <TextField id={ids.name} label={t('ga.field.name')} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={errors.fieldError('name')} />
          <TextArea id={ids.condition} label={t('ga.field.condition')} hint={t('ga.registries.conditionHint')} required={!platform} value={f.condition} onChange={(e) => setF({ ...f, condition: e.target.value })} error={errors.fieldError('condition')} />
          <Select id={ids.status} label={t('ga.field.status')} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} placeholder={platform ? undefined : t('ga.form.platformDefault')}
            options={PLATFORM_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
          <TextArea id={ids.capabilities} label={t('ga.field.capabilities')} dir="ltr" rows={4} value={f.capabilities} onChange={(e) => setF({ ...f, capabilities: e.target.value })} error={errors.fieldError('capabilities')} />
        </>
      )}
    </ActionForm>
  );
}

function ConnectorsTab() {
  const { api, role } = useSession();
  const { t } = useI18n();
  const loaded = useLoad(() => all(api.paginate('/global/platforms')), []);
  return (
    <Section id="ga-reg-platforms" title={t('ga.registries.platforms')} actions={can.manageRegistries(role) && <PlatformForm onDone={loaded.reload} />}>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.registries.platformsCaption')} rows={loaded.data ?? []} rowKey={(r) => r.id} loading={loaded.loading} empty={t('ga.registries.none')}
        columns={[
          { key: 'name', header: t('ga.field.name'), rowHeader: true, cell: (r) => <>{r.name} <Code>{r.code}</Code></> },
          { key: 'condition', header: t('ga.field.condition'), cell: (r) => r.condition ?? '—' },
          { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
          ...(can.manageRegistries(role) ? [{ key: 'act', header: t('ga.field.actions'), cell: (r: Platform) => <PlatformForm platform={r} onDone={loaded.reload} /> }] : []),
        ]} />
    </Section>
  );
}

function ReleaseVersion({ version, onDone }: { version: ProductVersion; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <>
      <Button onClick={() => { setError(null); setOpen(true); }}>{t('ga.registries.release')}</Button>
      <Dialog open={open} onClose={() => !busy && setOpen(false)} role="alertdialog" title={t('ga.registries.releaseTitle', { version: version.version })}
        description={t('ga.registries.releaseHint')}
        footer={<>
          <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>{t('ui.common.cancel')}</Button>
          <Button variant="primary" loading={busy} onClick={async () => {
            setBusy(true); setError(null);
            try {
              await api.post('/global/versions/{versionId}/release', { path: { versionId: version.id } });
              setOpen(false); toast.show({ message: t('ga.registries.released', { version: version.version }), tone: 'success' }); onDone();
            } catch (e) { setError(e); } finally { setBusy(false); }
          }}>{t('ga.registries.release')}</Button>
        </>}>
        {error !== null && <div role="alert"><ProblemDetail error={error} /><ProblemReference error={error} /></div>}
      </Dialog>
    </>
  );
}

function VersionForm({ version, onDone }: { version?: ProductVersion; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const init = () => ({ version: '', channel: '', eos: version?.end_of_support ?? '', notes: version?.notes ?? '' });
  const [f, setF] = useState(init);
  const b = `ga-v-${version?.id ?? 'new'}`;
  const ids = { version: `${b}-v`, channel: `${b}-c`, end_of_support: `${b}-e`, notes: `${b}-n` };
  return (
    <ActionForm triggerLabel={version ? t('ga.action.change') : t('ga.registries.addVersion')} triggerVariant={version ? undefined : 'primary'}
      title={version ? t('ga.registries.changeVersion', { version: version.version }) : t('ga.registries.addVersion')} submitLabel={t('ga.action.save')}
      reason={version ? 'required' : 'none'} fields={ids} onOpen={() => setF(init())}
      validate={() => ({ version: version || f.version.trim() ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => {
        if (version) {
          await api.patch('/global/versions/{versionId}', { path: { versionId: version.id }, body: { reason, end_of_support: f.eos || null, notes: f.notes || null } });
        } else {
          await api.post('/global/versions', { body: { version: f.version.trim(), ...(f.channel ? { channel: f.channel as ProductVersion['channel'] } : {}),
            ...(f.eos ? { end_of_support: f.eos } : {}), ...(f.notes ? { notes: f.notes } : {}) } });
        }
      }} onDone={onDone}>
      {(errors) => (
        <>
          {!version && <TextField id={ids.version} label={t('ga.field.version')} required dir="ltr" value={f.version} onChange={(e) => setF({ ...f, version: e.target.value })} error={errors.fieldError('version')} />}
          {!version && <Select id={ids.channel} label={t('ga.field.channel')} value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })} placeholder={t('ga.form.platformDefault')}
            options={CHANNELS.map((c) => ({ value: c, label: t(`ga.channel.${c}`) }))} error={errors.fieldError('channel')} />}
          <DateField id={ids.end_of_support} label={t('ga.field.endOfSupport')} value={f.eos} onChange={(v) => setF({ ...f, eos: v })} error={errors.fieldError('end_of_support')} />
          <TextArea id={ids.notes} label={t('ga.field.notes')} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} error={errors.fieldError('notes')} />
        </>
      )}
    </ActionForm>
  );
}

function VersionsTab() {
  const { api, role } = useSession();
  const { t, fmt } = useI18n();
  const loaded = useLoad(() => all(api.paginate('/global/versions')), []);
  const manage = can.manageRegistries(role);
  return (
    <Section id="ga-reg-versions" title={t('ga.registries.versions')} actions={manage && <VersionForm onDone={loaded.reload} />}>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.registries.versionsCaption')} rows={loaded.data ?? []} rowKey={(r) => r.id} loading={loaded.loading} empty={t('ga.registries.none')}
        columns={[
          { key: 'version', header: t('ga.field.version'), rowHeader: true, cell: (r) => <Code>{r.version}</Code> },
          { key: 'channel', header: t('ga.field.channel'), cell: (r) => t(`ga.channel.${r.channel}`) },
          { key: 'released', header: t('ga.field.releasedAt'), cell: (r) => (r.released_at ? fmt.dateTime(r.released_at, 'medium', 'short') : <StatusTag status="draft" />) },
          { key: 'eos', header: t('ga.field.endOfSupport'), cell: (r) => (r.end_of_support ? fmt.calendarDate(r.end_of_support) : '—') },
          { key: 'notes', header: t('ga.field.notes'), cell: (r) => r.notes ?? '—' },
          ...(manage ? [{ key: 'act', header: t('ga.field.actions'), cell: (r: ProductVersion) => (
            <div className="ga-actions">{!r.released_at && <ReleaseVersion version={r} onDone={loaded.reload} />}<VersionForm version={r} onDone={loaded.reload} /></div>
          ) }] : []),
        ]} />
    </Section>
  );
}

function DeploymentForm({ deployment, versions, onDone }: { deployment?: Deployment; versions: ProductVersion[]; onDone: () => void }) {
  const { api, role } = useSession();
  const { t } = useI18n();
  const superAdmin = can.superOnly(role);
  const init = () => ({ code: '', mode: '', region: deployment?.region ?? '', version: deployment?.product_version_id ?? '', status: '' });
  const [f, setF] = useState(init);
  const b = `ga-d-${deployment?.id ?? 'new'}`;
  const ids = { code: `${b}-c`, deployment_mode: `${b}-m`, region: `${b}-r`, product_version_id: `${b}-v`, status: `${b}-s` };
  const next = !deployment ? [] : deployment.status === 'planned' ? ['active', 'retired'] : deployment.status === 'active' ? ['maintenance', 'retired']
    : deployment.status === 'maintenance' ? ['active', 'retired'] : [];
  const allowedNext = superAdmin ? next : next.filter((s) => s === 'active' || s === 'maintenance').filter(() => deployment?.status !== 'planned');
  if (deployment && deployment.status === 'retired') return null;
  return (
    <ActionForm triggerLabel={deployment ? t('ga.action.change') : t('ga.registries.registerDeployment')} triggerVariant={deployment ? undefined : 'primary'}
      title={deployment ? t('ga.registries.changeDeployment', { code: deployment.code }) : t('ga.registries.registerDeployment')}
      description={deployment ? t('ga.registries.deploymentHint') : t('ga.registries.deploymentNewHint')} submitLabel={t('ga.action.save')}
      reason={deployment ? 'required' : 'none'} fields={ids} onOpen={() => setF(init())}
      validate={() => deployment ? {} : ({ code: f.code.trim() ? undefined : t('ga.form.required'), deployment_mode: f.mode ? undefined : t('ga.form.required'), region: f.region.trim() ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => {
        if (deployment) {
          await api.patch('/global/deployments/{deploymentId}', { path: { deploymentId: deployment.id }, body: { reason,
            ...(f.status ? { status: f.status as Deployment['status'] } : {}),
            ...(superAdmin && f.region.trim() && f.region.trim() !== deployment.region ? { region: f.region.trim() } : {}),
            ...(superAdmin && (f.version || null) !== (deployment.product_version_id ?? null) ? { product_version_id: f.version || null } : {}) } });
        } else {
          await api.post('/global/deployments', { body: { code: f.code.trim(), deployment_mode: f.mode as Deployment['deployment_mode'], region: f.region.trim(),
            ...(f.version ? { product_version_id: f.version } : {}) } });
        }
      }} onDone={onDone}>
      {(errors) => (
        <>
          {!deployment && <TextField id={ids.code} label={t('ga.field.code')} required dir="ltr" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} error={errors.fieldError('code')} />}
          {!deployment && <Select id={ids.deployment_mode} label={t('ga.field.mode')} required value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })} placeholder={t('ga.form.choose')}
            options={MODES.map((m) => ({ value: m, label: t(`ga.mode.${m}`) }))} error={errors.fieldError('deployment_mode')} />}
          {deployment && <Select id={ids.status} label={t('ga.field.newStatus')} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} placeholder={t('ga.form.noChange')}
            options={allowedNext.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />}
          {(superAdmin || !deployment) && (
            <>
              <TextField id={ids.region} label={t('ga.field.region')} required={!deployment} dir="ltr" value={f.region} onChange={(e) => setF({ ...f, region: e.target.value })} error={errors.fieldError('region')} />
              <Select id={ids.product_version_id} label={t('ga.field.version')} value={f.version} onChange={(e) => setF({ ...f, version: e.target.value })} placeholder={t('ga.form.none')}
                options={versions.map((v) => ({ value: v.id, label: `${v.version}${v.released_at ? '' : ` (${t('ga.registries.unreleased')})`}` }))} error={errors.fieldError('product_version_id')} />
            </>
          )}
        </>
      )}
    </ActionForm>
  );
}

function DeploymentsTab() {
  const { api, role } = useSession();
  const { t, fmt } = useI18n();
  const loaded = useLoad(async () => {
    const [deployments, versions, health] = await Promise.all([all(api.paginate('/global/deployments')), all(api.paginate('/global/versions')), api.get('/global/monitoring/deployments')]);
    return { deployments, versions, health: health.deployments as DeploymentHealth[] };
  }, []);
  const d = loaded.data;
  const healthOf = (id: string) => d?.health.find((h) => h.deployment_id === id);
  const versionOf = (id?: string | null) => d?.versions.find((v) => v.id === id)?.version;
  return (
    <Section id="ga-reg-deployments" title={t('ga.registries.deployments')} actions={can.superOnly(role) && d && <DeploymentForm versions={d.versions} onDone={loaded.reload} />}>
      <p className="ga-muted">{t('ga.registries.deploymentsIntro')}</p>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.registries.deploymentsCaption')} rows={d?.deployments ?? []} rowKey={(r) => r.id} loading={loaded.loading} empty={t('ga.registries.none')}
        columns={[
          { key: 'code', header: t('ga.field.code'), rowHeader: true, cell: (r) => <Code>{r.code}</Code> },
          { key: 'mode', header: t('ga.field.mode'), cell: (r) => t(`ga.mode.${r.deployment_mode}`) },
          { key: 'region', header: t('ga.field.region'), cell: (r) => <Code>{r.region}</Code> },
          { key: 'version', header: t('ga.field.version'), cell: (r) => versionOf(r.product_version_id) ?? '—' },
          { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
          { key: 'health', header: t('ga.field.heartbeat'), cell: (r) => { const h = healthOf(r.id); return h ? <><StatusTag status={h.health} />{h.reported_at ? ` ${fmt.relativeTime(h.reported_at)}` : ''}</> : '—'; } },
          ...(can.maintainDeployments(role) ? [{ key: 'act', header: t('ga.field.actions'), cell: (r: Deployment) => <DeploymentForm deployment={r} versions={d?.versions ?? []} onDone={loaded.reload} /> }] : []),
        ]} />
    </Section>
  );
}

/** The global registries: service modules, connectors, product versions and platform deployments (ADR-0025). */
export function Registries() {
  const { t } = useI18n();
  const [tab, setTab] = useState('modules');
  useEffect(() => { document.title = `${t('ga.nav.registries')} · ${t('ga.brand.title')}`; }, [t]);
  return (
    <div className="ga-page">
      <PageHeader title={t('ga.registries.title')} intro={t('ga.registries.intro')} />
      <Tabs label={t('ga.registries.title')} selectedId={tab} onChange={setTab} tabs={[
        { id: 'modules', label: t('ga.registries.modules'), content: <ModulesTab /> },
        { id: 'platforms', label: t('ga.registries.platforms'), content: <ConnectorsTab /> },
        { id: 'versions', label: t('ga.registries.versions'), content: <VersionsTab /> },
        { id: 'deployments', label: t('ga.registries.deployments'), content: <DeploymentsTab /> },
      ]} />
    </div>
  );
}
