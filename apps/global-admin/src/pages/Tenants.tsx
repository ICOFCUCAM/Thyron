import { Link, Select, StatusTag, Table, TextField, useI18n, useToast } from '@thyron/ui';
import { isApiError } from '@thyron/web-core';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Facts, Loading, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, useLoad } from '../lib/load.js';
import type { NationalEnvironment, Tenant } from '../lib/types.js';
import { Commercial } from './tenant/Commercial.js';
import { Money } from './tenant/Money.js';
import { TenantOperations } from './tenant/Operations.js';

export const TENANT_TYPES = ['government', 'public_institution', 'regulator', 'enterprise', 'agency', 'ngo', 'international_organisation', 'political_organisation'] as const;
export const EDITIONS = ['institutional', 'enterprise', 'agency', 'national', 'sovereign'] as const;
const STATUSES = ['onboarding', 'active', 'suspended', 'terminated'] as const;

function Onboard({ environments, onDone }: { environments: NationalEnvironment[]; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const empty = { env: '', type: '', edition: '', name: '', country: '', email: '' };
  const [f, setF] = useState(empty);
  const [invitation, setInvitation] = useState<string | null>(null);
  const ids = { national_environment_id: 'ga-on-env', tenant_type: 'ga-on-type', edition: 'ga-on-ed', legal_name: 'ga-on-name', registration_country: 'ga-on-rc', owner_email: 'ga-on-email' };
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <>
      <ActionForm triggerLabel={t('ga.tenants.onboard')} title={t('ga.tenants.onboard')} description={t('ga.tenants.onboardHint')} submitLabel={t('ga.tenants.onboardSubmit')}
        triggerVariant="primary" reason="none" fields={ids} onOpen={() => { setF(empty); setInvitation(null); }}
        validate={() => ({
          national_environment_id: f.env ? undefined : t('ga.form.required'), tenant_type: f.type ? undefined : t('ga.form.required'),
          edition: f.edition ? undefined : t('ga.form.required'), legal_name: f.name.trim() ? undefined : t('ga.form.required'),
          owner_email: /^[^@\s]+@[^@\s]+$/.test(f.email) ? undefined : t('ga.tenants.emailInvalid'),
          registration_country: !f.country || /^[A-Z]{2}$/.test(f.country) ? undefined : t('ga.countries.isoInvalid'),
        })}
        onSubmit={async () => {
          const r = await api.post('/global/tenants', { body: { national_environment_id: f.env, tenant_type: f.type as Tenant['tenant_type'], edition: f.edition as NonNullable<Tenant['edition']>,
            legal_name: f.name.trim(), owner_email: f.email.trim(), ...(f.country ? { registration_country: f.country } : {}) } });
          setInvitation(r.owner_invitation.token);
          toast.show({ message: t('ga.tenants.onboarded', { name: f.name.trim() }), tone: 'success' });
        }} onDone={onDone}>
        {(errors) => (
          <>
            <Select id={ids.national_environment_id} label={t('ga.field.environment')} required value={f.env} onChange={set('env')} placeholder={t('ga.form.choose')}
              options={environments.filter((e) => e.status !== 'retired').map((e) => ({ value: e.id, label: `${e.name} (${t(`ui.status.${e.status}`)})` }))} error={errors.fieldError('national_environment_id')} />
            <Select id={ids.tenant_type} label={t('ga.field.tenantType')} required value={f.type} onChange={set('type')} placeholder={t('ga.form.choose')}
              options={TENANT_TYPES.map((x) => ({ value: x, label: t(`ga.tenantType.${x}`) }))} error={errors.fieldError('tenant_type')} />
            <Select id={ids.edition} label={t('ga.field.edition')} required value={f.edition} onChange={set('edition')} placeholder={t('ga.form.choose')}
              options={EDITIONS.map((x) => ({ value: x, label: t(`ga.edition.${x}`) }))} error={errors.fieldError('edition')} />
            <TextField id={ids.legal_name} label={t('ga.field.legalName')} required value={f.name} onChange={set('name')} error={errors.fieldError('legal_name')} />
            <TextField id={ids.registration_country} label={t('ga.field.registrationCountry')} hint={t('ga.countries.isoHint')} maxLength={2} dir="ltr" value={f.country}
              onChange={(e) => setF({ ...f, country: e.target.value.toUpperCase() })} error={errors.fieldError('registration_country')} />
            <TextField id={ids.owner_email} label={t('ga.field.ownerEmail')} required type="email" dir="ltr" value={f.email} onChange={set('email')} error={errors.fieldError('owner_email')} />
          </>
        )}
      </ActionForm>
      {invitation && (
        <div className="ga-callout ga-callout--info" role="status">
          <strong>{t('ga.tenants.invitationTitle')}</strong> {t('ga.tenants.invitationBody')} <Code>{invitation}</Code>
        </div>
      )}
    </>
  );
}

export function useTenants() {
  const { api } = useSession();
  return useLoad(() => all(api.paginate('/global/tenants')), []);
}

/** Customers: onboarding, vetting, status, and (for commercial administrators) their contracts and licences. */
export function Tenants() {
  const { api, role } = useSession();
  const { t, fmt } = useI18n();
  const [status, setStatus] = useState('');
  useEffect(() => { document.title = `${t('ga.nav.tenants')} · ${t('ga.brand.title')}`; }, [t]);
  const loaded = useLoad(async () => {
    const [tenants, environments] = await Promise.all([
      all(api.paginate('/global/tenants', { query: status ? { status: status as Tenant['status'] } : {} })),
      can.readNational(role) ? all(api.paginate('/national/environments')) : Promise.resolve([] as NationalEnvironment[]),
    ]);
    return { tenants, environments };
  }, [status]);
  const d = loaded.data;
  const envName = (id: string) => d?.environments.find((e) => e.id === id)?.name;
  return (
    <div className="ga-page" aria-busy={loaded.loading}>
      <PageHeader title={t('ga.tenants.title')} intro={t(`ga.tenants.intro.${can.commercial(role) ? 'commercial' : 'platform'}`)}
        actions={can.manageTenants(role) && d && <Onboard environments={d.environments} onDone={loaded.reload} />} />
      <Select id="ga-tenants-filter" label={t('ga.tenants.filter')} value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.rules.filterAll')}
        options={STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} />
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.tenants.caption')} rows={d?.tenants ?? []} rowKey={(r) => r.id} loading={loaded.loading} empty={t('ga.tenants.none')}
        columns={[
          { key: 'name', header: t('ga.field.legalName'), rowHeader: true, cell: (r) => <Link href={`/tenants/${r.id}`}>{r.legal_name}</Link> },
          { key: 'type', header: t('ga.field.tenantType'), cell: (r) => t(`ga.tenantType.${r.tenant_type}`) },
          { key: 'edition', header: t('ga.field.edition'), cell: (r) => t(`ga.edition.${r.edition}`) },
          { key: 'env', header: t('ga.field.environment'), cell: (r) => (r.national_environment_id && envName(r.national_environment_id)) ?? <Code>{r.national_environment_id ?? '—'}</Code> },
          { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
          { key: 'vetting', header: t('ga.field.vetting'), cell: (r) => (r.vetting_level ? t(`ga.vetting.${r.vetting_level}`) : '—') },
          { key: 'created', header: t('ga.field.createdAt'), cell: (r) => (r.created_at ? fmt.date(r.created_at) : '—') },
        ]} />
    </div>
  );
}

function TenantStatus({ tenant, onDone }: { tenant: Tenant; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const next = tenant.status === 'onboarding' ? ['active', 'terminated'] : tenant.status === 'active' ? ['suspended', 'terminated'] : tenant.status === 'suspended' ? ['active', 'terminated'] : [];
  const [status, setStatus] = useState('');
  if (next.length === 0) return null;
  return (
    <ActionForm triggerLabel={t('ga.tenants.changeStatus')} title={t('ga.tenants.changeStatusTitle', { name: tenant.legal_name })} description={t('ga.tenants.statusHint')}
      submitLabel={t('ga.action.save')} tone="danger" fields={{ status: 'ga-ts-status' }} onOpen={() => setStatus('')}
      validate={() => ({ status: status ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => { await api.patch('/global/tenants/{tenantId}', { path: { tenantId: tenant.id }, body: { status: status as 'active', reason } }); }} onDone={onDone}>
      {(errors) => (
        <Select id="ga-ts-status" label={t('ga.field.newStatus')} required value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.form.choose')}
          options={next.map((s) => ({ value: s, label: s === 'active' && tenant.status === 'onboarding' ? t('ga.tenants.goLive') : t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
      )}
    </ActionForm>
  );
}

function TenantVetting({ tenant, onDone }: { tenant: Tenant; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const [level, setLevel] = useState('');
  const [by, setBy] = useState('');
  return (
    <ActionForm triggerLabel={t('ga.tenants.vet')} title={t('ga.tenants.vetTitle', { name: tenant.legal_name })} description={t('ga.tenants.vetHint')} submitLabel={t('ga.action.save')}
      fields={{ vetting_level: 'ga-tv-level', vetted_by: 'ga-tv-by' }} onOpen={() => { setLevel(tenant.vetting_level ?? ''); setBy(''); }}
      validate={() => ({ vetting_level: level ? undefined : t('ga.form.required'), vetted_by: by.trim() ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => { await api.patch('/global/tenants/{tenantId}', { path: { tenantId: tenant.id }, body: { vetting_level: level as 'standard', vetted_by: by.trim(), reason } }); }}
      onDone={onDone}>
      {(errors) => (
        <>
          <Select id="ga-tv-level" label={t('ga.field.vetting')} required value={level} onChange={(e) => setLevel(e.target.value)} placeholder={t('ga.form.choose')}
            options={['standard', 'enhanced'].map((v) => ({ value: v, label: t(`ga.vetting.${v}`) }))} error={errors.fieldError('vetting_level')} />
          <TextField id="ga-tv-by" label={t('ga.field.vettedBy')} hint={t('ga.tenants.vettedByHint')} required value={by} onChange={(e) => setBy(e.target.value)} error={errors.fieldError('vetted_by')} />
        </>
      )}
    </ActionForm>
  );
}

/** One customer. The contract has no single-customer read for staff, so it is found in the customer list. */
export function TenantPage() {
  const { tenantId = '' } = useParams();
  const { api, role } = useSession();
  const { t, fmt } = useI18n();
  const loaded = useLoad(async () => {
    const tenants = await all(api.paginate('/global/tenants'));
    const tenant = tenants.find((x) => x.id === tenantId);
    const environment = tenant?.national_environment_id && can.readNational(role)
      ? await api.get('/national/environments/{environmentId}', { path: { environmentId: tenant.national_environment_id ?? '' } }).catch((e: unknown) => { if (isApiError(e)) return null; throw e; })
      : null;
    return { tenant, environment };
  }, [tenantId]);
  const tenant = loaded.data?.tenant;
  useEffect(() => { document.title = `${tenant?.legal_name ?? t('ga.tenants.title')} · ${t('ga.brand.title')}`; }, [tenant, t]);
  return (
    <div className="ga-page" aria-busy={loaded.loading}>
      <PageHeader title={tenant?.legal_name ?? t('ga.tenants.one')} crumbs={[{ label: t('ga.nav.tenants'), href: '/tenants' }, { label: tenant?.legal_name ?? t('ga.tenants.one') }]}
        actions={tenant && can.manageTenants(role) && <><TenantStatus tenant={tenant} onDone={loaded.reload} /><TenantVetting tenant={tenant} onDone={loaded.reload} /></>} />
      {loaded.loading && !loaded.data && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {loaded.data && !tenant && <p role="alert">{t('ga.tenants.notFound')}</p>}
      {tenant && (
        <>
          <Section id="ga-tenant-facts" title={t('ga.tenants.facts')}>
            <Facts items={[
              { label: t('ga.field.status'), value: <StatusTag status={tenant.status} /> },
              { label: t('ga.field.tenantType'), value: t(`ga.tenantType.${tenant.tenant_type}`) },
              { label: t('ga.field.edition'), value: t(`ga.edition.${tenant.edition}`) },
              { label: t('ga.field.environment'), value: loaded.data?.environment ? <Link href={`/environments/${tenant.national_environment_id}`}>{loaded.data.environment.name}</Link> : <Code>{tenant.national_environment_id}</Code> },
              { label: t('ga.field.registrationCountry'), value: tenant.registration_country },
              { label: t('ga.field.vetting'), value: tenant.vetting_level ? `${t(`ga.vetting.${tenant.vetting_level}`)}${tenant.vetted_by ? ` · ${tenant.vetted_by}` : ''}${tenant.vetted_at ? ` · ${fmt.date(tenant.vetted_at)}` : ''}` : null },
              { label: t('ga.field.publishingSuspended'), value: tenant.publishing_suspended ? t('ga.common.yes') : t('ga.common.no') },
              { label: t('ga.field.createdAt'), value: tenant.created_at ? fmt.dateTime(tenant.created_at, 'medium', 'short') : null },
            ]} />
          </Section>
          {can.commercial(role) && <Commercial tenant={tenant} />}
          {can.commercial(role) && <Money tenant={tenant} />}
          {can.commercial(role) && <p><Link href={`/tenants/${tenant.id}/success`}>{t('ga.success.tenantLink')}</Link></p>}
          <TenantOperations tenant={tenant} onChanged={loaded.reload} />
        </>
      )}
    </div>
  );
}
