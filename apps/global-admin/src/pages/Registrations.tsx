import { Checkbox, Link, Select, StatusTag, Table, TextArea, TextField, useCursorPagination, useI18n, useToast } from '@thyron/ui';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Facts, Loading, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, splitList, useLoad } from '../lib/load.js';
import type { DeploymentRegistration, Licence, Tenant } from '../lib/types.js';

const MODELS = ['vendor_operated', 'customer_operated', 'hybrid'] as const;
const MODES = ['shared_cloud', 'dedicated_cloud', 'private', 'hybrid'] as const;
const ACCESS = ['standing', 'just_in_time', 'none'] as const;
const STATUSES = ['planned', 'provisioning', 'active', 'decommissioning', 'decommissioned', 'cancelled'] as const;
const NEXT: Record<string, string[]> = {
  planned: ['provisioning', 'cancelled'], provisioning: ['active', 'cancelled'], active: ['decommissioning'], decommissioning: ['decommissioned'], decommissioned: [], cancelled: [],
};
const LOCATION_FIELDS = ['data_storage_locations', 'processing_locations', 'backup_locations', 'access_locations', 'ai_processing_locations'] as const;
type LocationField = (typeof LOCATION_FIELDS)[number];

function Locations({ values, set, errors, base }: { values: Record<LocationField, string>; set: (k: LocationField, v: string) => void; errors: { fieldError(n: string): string | undefined }; base: string }) {
  const { t } = useI18n();
  return (
    <fieldset className="ga-fieldset">
      <legend>{t('ga.registrations.locations')}</legend>
      <p className="thy-field__hint">{t('ga.registrations.locationsHint')}</p>
      {LOCATION_FIELDS.map((k) => (
        <TextField key={k} id={`${base}-${k}`} label={t(`ga.field.${k}`)} required={k !== 'ai_processing_locations'} dir="ltr" value={values[k]}
          onChange={(e) => set(k, e.target.value)} error={errors.fieldError(k)} />
      ))}
    </fieldset>
  );
}

function Register({ tenants, licences, onDone }: { tenants: Tenant[]; licences: Licence[]; onDone: (id: string) => void }) {
  const { api, rememberOperator } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const empty = { licence: '', model: '', mode: '', deployment: '', cmk: false, access: '', cloud: '', transfer: '',
    data_storage_locations: '', processing_locations: '', backup_locations: '', access_locations: '', ai_processing_locations: '' };
  const [f, setF] = useState(empty);
  const created = useRef<string | null>(null);
  const base = 'ga-dr-new';
  const ids: Record<string, string> = { licence_id: `${base}-l`, deployment_model: `${base}-m`, technical_mode: `${base}-t`, global_deployment_id: `${base}-g`,
    vendor_access: `${base}-va`, cloud_plane_data: `${base}-cp`, transfer_mechanism: `${base}-tm`, ...Object.fromEntries(LOCATION_FIELDS.map((k) => [k, `${base}-${k}`])) };
  const tenantName = (id?: string) => tenants.find((x) => x.id === id)?.legal_name ?? id ?? '';
  return (
    <ActionForm triggerLabel={t('ga.registrations.register')} title={t('ga.registrations.register')} description={t('ga.registrations.registerHint')} submitLabel={t('ga.registrations.registerSubmit')}
      triggerVariant="primary" reason="optional" fields={ids} onOpen={() => { setF(empty); created.current = null; }}
      validate={() => ({
        licence_id: f.licence ? undefined : t('ga.form.required'), deployment_model: f.model ? undefined : t('ga.form.required'), technical_mode: f.mode ? undefined : t('ga.form.required'),
        vendor_access: f.access ? undefined : t('ga.form.required'),
        global_deployment_id: !f.deployment || /^[0-9a-f-]{36}$/i.test(f.deployment) ? undefined : t('ga.form.uuid'),
        ...Object.fromEntries(LOCATION_FIELDS.filter((k) => k !== 'ai_processing_locations').map((k) => [k, splitList(f[k]).length ? undefined : t('ga.form.required')])),
      })}
      onSubmit={async (reason) => {
        const r = await api.post('/global/deployment-registrations', { body: {
          licence_id: f.licence, deployment_model: f.model as DeploymentRegistration['deployment_model'], technical_mode: f.mode as DeploymentRegistration['technical_mode'],
          data_storage_locations: splitList(f.data_storage_locations), processing_locations: splitList(f.processing_locations),
          backup_locations: splitList(f.backup_locations), access_locations: splitList(f.access_locations),
          ...(splitList(f.ai_processing_locations).length ? { ai_processing_locations: splitList(f.ai_processing_locations) } : {}),
          ...(f.deployment ? { global_deployment_id: f.deployment } : {}), customer_managed_keys: f.cmk,
          vendor_access: f.access as DeploymentRegistration['vendor_access'],
          ...(splitList(f.cloud).length ? { cloud_plane_data: splitList(f.cloud) } : {}),
          ...(f.transfer.trim() ? { transfer_mechanism: f.transfer.trim() } : {}), ...(reason ? { reason } : {}) } });
        rememberOperator(r.registered_by);
        created.current = r.id;
        toast.show({ message: t('ga.registrations.registered'), tone: 'success' });
      }} onDone={() => { if (created.current) onDone(created.current); }}>
      {(errors) => (
        <>
          <Select id={ids.licence_id} label={t('ga.field.licence')} required value={f.licence} onChange={(e) => setF({ ...f, licence: e.target.value })} placeholder={t('ga.form.choose')}
            options={licences.filter((l) => l.status === 'active' || l.status === 'pending').map((l) => ({ value: l.id, label: `${tenantName(l.tenant_id)} · ${l.licensed_entity} · ${t(`ga.edition.${l.edition}`)}` }))}
            error={errors.fieldError('licence_id')} />
          <Select id={ids.deployment_model} label={t('ga.field.deploymentModel')} required value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} placeholder={t('ga.form.choose')}
            options={MODELS.map((m) => ({ value: m, label: t(`ga.deploymentModel.${m}`) }))} error={errors.fieldError('deployment_model')} />
          <Select id={ids.technical_mode} label={t('ga.field.mode')} required value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })} placeholder={t('ga.form.choose')}
            options={MODES.map((m) => ({ value: m, label: t(`ga.mode.${m}`) }))} error={errors.fieldError('technical_mode')} />
          <TextField id={ids.global_deployment_id} label={t('ga.field.globalDeployment')} hint={t('ga.registrations.globalDeploymentHint')} dir="ltr" value={f.deployment}
            onChange={(e) => setF({ ...f, deployment: e.target.value })} error={errors.fieldError('global_deployment_id')} />
          <Locations base={base} values={f} set={(k, v) => setF({ ...f, [k]: v })} errors={errors} />
          <Checkbox label={t('ga.field.customerManagedKeys')} checked={f.cmk} onChange={(e) => setF({ ...f, cmk: e.target.checked })} />
          <Select id={ids.vendor_access} label={t('ga.field.vendorAccess')} hint={t('ga.registrations.vendorAccessHint')} required value={f.access} onChange={(e) => setF({ ...f, access: e.target.value })} placeholder={t('ga.form.choose')}
            options={ACCESS.map((a) => ({ value: a, label: t(`ga.vendorAccess.${a}`) }))} error={errors.fieldError('vendor_access')} />
          <TextField id={ids.cloud_plane_data} label={t('ga.field.cloudPlaneData')} hint={t('ga.registrations.cloudPlaneHint')} dir="ltr" value={f.cloud} onChange={(e) => setF({ ...f, cloud: e.target.value })} error={errors.fieldError('cloud_plane_data')} />
          <TextArea id={ids.transfer_mechanism} label={t('ga.field.transferMechanism')} hint={t('ga.registrations.transferHint')} value={f.transfer} onChange={(e) => setF({ ...f, transfer: e.target.value })} error={errors.fieldError('transfer_mechanism')} />
        </>
      )}
    </ActionForm>
  );
}

/** Deployment registrations (C-009): where each customer deployment keeps and processes data. Commercial administrators only. */
export function Registrations() {
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const navigate = useNavigate();
  const [status, setStatus] = useState('');
  useEffect(() => { document.title = `${t('ga.nav.registrations')} · ${t('ga.brand.title')}`; }, [t]);
  const refs = useLoad(async () => {
    const [tenants, licences] = await Promise.all([all(api.paginate('/global/tenants')), all(api.paginate('/global/licences'))]);
    return { tenants, licences };
  }, []);
  const pages = useCursorPagination((cursor) => api.page('/global/deployment-registrations', { query: { limit: 25, ...(status ? { status: status as DeploymentRegistration['status'] } : {}), ...(cursor ? { cursor } : {}) } }), [status]);
  const tenantName = (id: string) => refs.data?.tenants.find((x) => x.id === id)?.legal_name ?? id;
  return (
    <div className="ga-page">
      <PageHeader title={t('ga.registrations.title')} intro={t('ga.registrations.intro')}
        actions={refs.data && <Register tenants={refs.data.tenants} licences={refs.data.licences} onDone={(id) => navigate(`/registrations/${id}`)} />} />
      {refs.error !== null && <LoadError error={refs.error} onRetry={refs.reload} />}
      <Select id="ga-dr-filter" label={t('ga.registrations.filter')} value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.rules.filterAll')}
        options={STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} />
      {pages.error !== null && <LoadError error={pages.error} onRetry={pages.reload} />}
      <Table caption={t('ga.registrations.caption')} rows={pages.items} rowKey={(r) => r.id} loading={pages.loading} pagination={pages.pagination} empty={t('ga.registrations.none')}
        columns={[
          { key: 'tenant', header: t('ga.field.tenant'), rowHeader: true, cell: (r) => <Link href={`/registrations/${r.id}`}>{tenantName(r.tenant_id)}</Link> },
          { key: 'model', header: t('ga.field.deploymentModel'), cell: (r) => t(`ga.deploymentModel.${r.deployment_model}`) },
          { key: 'mode', header: t('ga.field.mode'), cell: (r) => t(`ga.mode.${r.technical_mode}`) },
          { key: 'storage', header: t('ga.field.data_storage_locations'), cell: (r) => <Code>{r.data_storage_locations.join(', ')}</Code> },
          { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
          { key: 'changed', header: t('ga.field.statusChangedAt'), cell: (r) => (r.status_changed_at ? fmt.dateTime(r.status_changed_at, 'medium', 'short') : '—') },
        ]} />
    </div>
  );
}

function Lifecycle({ registration, onDone }: { registration: DeploymentRegistration; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const [status, setStatus] = useState('');
  const next = NEXT[registration.status] ?? [];
  if (next.length === 0) return null;
  const b = `ga-drl-${registration.id}`;
  return (
    <ActionForm triggerLabel={t('ga.registrations.lifecycle')} title={t('ga.registrations.lifecycle')} description={t('ga.registrations.lifecycleHint')} submitLabel={t('ga.action.save')}
      fields={{ status: b }} onOpen={() => setStatus('')} validate={() => ({ status: status ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => { await api.patch('/global/deployment-registrations/{registrationId}', { path: { registrationId: registration.id }, body: { status: status as 'active', reason } }); }}
      onDone={onDone}>
      {(errors) => (
        <Select id={b} label={t('ga.field.newStatus')} required value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.form.choose')}
          options={next.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
      )}
    </ActionForm>
  );
}

function ChangeLocations({ registration, onDone }: { registration: DeploymentRegistration; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const init = () => ({ ...Object.fromEntries(LOCATION_FIELDS.map((k) => [k, (registration[k] ?? []).join(', ')])) as Record<LocationField, string>,
    transfer: registration.transfer_mechanism ?? '' });
  const [f, setF] = useState(init);
  const base = `ga-drc-${registration.id}`;
  const ids = { ...Object.fromEntries(LOCATION_FIELDS.map((k) => [k, `${base}-${k}`])), transfer_mechanism: `${base}-tm` };
  if (!['planned', 'provisioning', 'active'].includes(registration.status)) return null;
  return (
    <ActionForm triggerLabel={t('ga.registrations.changeLocations')} title={t('ga.registrations.changeLocations')} description={t('ga.registrations.locationsChangeHint')}
      submitLabel={t('ga.action.save')} fields={ids} onOpen={() => setF(init())}
      onSubmit={async (reason) => {
        const body: Record<string, unknown> = { reason };
        for (const k of LOCATION_FIELDS) {
          const v = splitList(f[k]);
          if (v.join(',') !== (registration[k] ?? []).join(',')) body[k] = v;
        }
        if ((f.transfer.trim() || null) !== (registration.transfer_mechanism ?? null)) body.transfer_mechanism = f.transfer.trim() || null;
        await api.patch('/global/deployment-registrations/{registrationId}', { path: { registrationId: registration.id }, body: body as never });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Locations base={base} values={f} set={(k, v) => setF({ ...f, [k]: v })} errors={errors} />
          <TextArea id={`${base}-tm`} label={t('ga.field.transferMechanism')} hint={t('ga.registrations.transferHint')} value={f.transfer} onChange={(e) => setF({ ...f, transfer: e.target.value })} error={errors.fieldError('transfer_mechanism')} />
        </>
      )}
    </ActionForm>
  );
}

export function RegistrationPage() {
  const { registrationId = '' } = useParams();
  const { api, operatorId } = useSession();
  const { t, fmt } = useI18n();
  const loaded = useLoad(async () => {
    const [registration, tenants] = await Promise.all([
      api.get('/global/deployment-registrations/{registrationId}', { path: { registrationId } }), all(api.paginate('/global/tenants')),
    ]);
    return { registration, tenant: tenants.find((x) => x.id === registration.tenant_id) };
  }, [registrationId]);
  const changes = useCursorPagination((cursor) => api.page('/global/deployment-registrations/{registrationId}/changes',
    { path: { registrationId }, query: { limit: 20, ...(cursor ? { cursor } : {}) } }), [registrationId, loaded.data?.registration.updated_at]);
  const r = loaded.data?.registration;
  const title = loaded.data?.tenant?.legal_name ? t('ga.registrations.oneFor', { name: loaded.data.tenant.legal_name }) : t('ga.registrations.one');
  useEffect(() => { document.title = `${title} · ${t('ga.brand.title')}`; }, [title, t]);
  const list = (xs?: readonly string[] | null) => (xs && xs.length ? <Code>{xs.join(', ')}</Code> : '—');
  const reload = () => { loaded.reload(); changes.reload(); };
  return (
    <div className="ga-page" aria-busy={loaded.loading}>
      <PageHeader title={title} crumbs={[{ label: t('ga.nav.registrations'), href: '/registrations' }, { label: title }]}
        intro={r && <StatusTag status={r.status} />}
        actions={r && <><Lifecycle registration={r} onDone={reload} /><ChangeLocations registration={r} onDone={reload} /></>} />
      {loaded.loading && !r && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {r && (
        <>
          <Section id="ga-dr-facts" title={t('ga.registrations.facts')}>
            <Facts items={[
              { label: t('ga.field.tenant'), value: loaded.data?.tenant ? <Link href={`/tenants/${r.tenant_id}`}>{loaded.data.tenant.legal_name}</Link> : <Code>{r.tenant_id}</Code> },
              { label: t('ga.field.licence'), value: <Code>{r.licence_id}</Code> },
              { label: t('ga.field.deploymentModel'), value: t(`ga.deploymentModel.${r.deployment_model}`) },
              { label: t('ga.field.mode'), value: t(`ga.mode.${r.technical_mode}`) },
              { label: t('ga.field.globalDeployment'), value: r.global_deployment_id ? <Code>{r.global_deployment_id}</Code> : null },
              ...LOCATION_FIELDS.map((k) => ({ label: t(`ga.field.${k}`), value: list(r[k]) })),
              { label: t('ga.field.customerManagedKeys'), value: r.customer_managed_keys ? t('ga.common.yes') : t('ga.common.no') },
              { label: t('ga.field.vendorAccess'), value: t(`ga.vendorAccess.${r.vendor_access}`) },
              { label: t('ga.field.cloudPlaneData'), value: list(r.cloud_plane_data) },
              { label: t('ga.field.transferMechanism'), value: r.transfer_mechanism },
              { label: t('ga.field.registeredBy'), value: r.registered_by ? <><Code>{r.registered_by}</Code>{r.registered_by === operatorId ? ` ${t('ga.common.you')}` : ''}</> : null },
              { label: t('ga.field.registeredAt'), value: r.registered_at ? fmt.dateTime(r.registered_at, 'medium', 'short') : null },
              { label: t('ga.field.activatedAt'), value: r.activated_at ? fmt.dateTime(r.activated_at, 'medium', 'short') : null },
              { label: t('ga.field.decommissionedAt'), value: r.decommissioned_at ? fmt.dateTime(r.decommissioned_at, 'medium', 'short') : null },
            ]} />
          </Section>
          <Section id="ga-dr-changes" title={t('ga.registrations.changes')}>
            {changes.error !== null && <LoadError error={changes.error} onRetry={changes.reload} />}
            <Table caption={t('ga.registrations.changesCaption')} rows={changes.items} rowKey={(c) => String(c.id)} loading={changes.loading} pagination={changes.pagination} empty={t('ga.history.none')}
              columns={[
                { key: 'at', header: t('ga.field.at'), rowHeader: true, cell: (c) => fmt.dateTime(c.occurred_at, 'medium', 'short') },
                { key: 'type', header: t('ga.field.change'), cell: (c) => t(`ga.changeType.${c.change_type}`) },
                { key: 'status', header: t('ga.field.status'), cell: (c) => <>{c.from_status ? <><StatusTag status={c.from_status} /> → </> : null}<StatusTag status={c.to_status} /></> },
                { key: 'fields', header: t('ga.field.changedFields'), cell: (c) => (c.changed_fields.length ? <Code>{c.changed_fields.join(', ')}</Code> : '—') },
                { key: 'reason', header: t('ga.field.reason'), cell: (c) => c.reason },
                { key: 'by', header: t('ga.field.changedBy'), cell: (c) => (c.actor_id ? <Code>{c.actor_id}</Code> : '—') },
              ]} />
          </Section>
        </>
      )}
    </div>
  );
}
