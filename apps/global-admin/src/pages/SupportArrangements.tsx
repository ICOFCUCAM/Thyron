import { DateField, Link, Select, StatusTag, Table, TextField, useCursorPagination, useI18n, useToast } from '@thyron/ui';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Facts, Loading, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, useLoad } from '../lib/load.js';
import { ARRANGEMENT_NEXT, ARRANGEMENT_STATUSES, SCOPES, SUPPORT_TIERS } from '../lib/partners.js';
import type { NationalEnvironment, Partner, SupportArrangement, Tenant } from '../lib/types.js';

/** Why the partner does not cover the arrangement today; empty when it does. */
function Cover({ gaps }: { gaps: readonly string[] }) {
  const { t } = useI18n();
  if (gaps.length === 0) return <span data-cover="covered">{t('ga.support.covered')}</span>;
  return (
    <span data-cover="lapsed" className="ga-warning">
      {t('ga.support.lapsed')}{' '}
      {gaps.map((g) => (SCOPES as readonly string[]).includes(g) ? t('ga.coverGap.scope', { scope: t(`ga.partnerScope.${g}`) }) : t(`ga.coverGap.${g}`)).join(' · ')}
    </span>
  );
}

function ScopeChecks({ id, value, set, error }: { id: string; value: string[]; set: (v: string[]) => void; error?: string }) {
  const { t } = useI18n();
  return (
    <fieldset className="ga-fieldset" id={id}>
      <legend>{t('ga.field.scopes')}</legend>
      {SCOPES.map((s) => (
        <label key={s} className="ga-check">
          <input type="checkbox" checked={value.includes(s)} onChange={(e) => set(e.target.checked ? [...value, s] : value.filter((x) => x !== s))} />
          {' '}{t(`ga.partnerScope.${s}`)}
        </label>
      ))}
      {error && <p className="thy-field__error" role="alert">{error}</p>}
    </fieldset>
  );
}

interface Refs { partners: Partner[]; environments: NationalEnvironment[]; tenants: Tenant[] }

function Arrange({ refs, partnerId, onDone }: { refs: Refs; partnerId: string; onDone: (id: string) => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const empty = { partner: partnerId, env: '', tenant: '', deployment: '', scopes: [] as string[], tier: '', start: '', end: '', ref: '' };
  const [f, setF] = useState(empty);
  const created = useRef<string | null>(null);
  const b = 'ga-sa-new';
  const ids = { partner_id: `${b}-p`, environment_id: `${b}-e`, tenant_id: `${b}-t`, deployment_registration_id: `${b}-d`, scopes: `${b}-sc`, support_tier: `${b}-tier`,
    starts_on: `${b}-s`, ends_on: `${b}-end`, agreement_reference: `${b}-r` };
  const support = f.scopes.includes('support');
  // Commercial administrators do not read the national environments: their customers name them.
  const envOptions = refs.environments.length
    ? refs.environments.map((e) => ({ value: e.id, label: e.name }))
    : [...new Set(refs.tenants.map((x) => x.national_environment_id).filter((id): id is string => !!id))].map((id) => ({ value: id,
      label: t('ga.support.environmentOf', { names: refs.tenants.filter((x) => x.national_environment_id === id).map((x) => x.legal_name).join(', ') }) }));
  return (
    <ActionForm triggerLabel={t('ga.support.arrange')} title={t('ga.support.arrange')} description={t('ga.support.arrangeHint')} submitLabel={t('ga.support.arrangeSubmit')}
      triggerVariant="primary" reason="optional" fields={ids} onOpen={() => { setF(empty); created.current = null; }}
      validate={() => ({
        partner_id: f.partner ? undefined : t('ga.form.required'), environment_id: f.env ? undefined : t('ga.form.required'),
        scopes: f.scopes.length ? undefined : t('ga.form.required'), support_tier: support && !f.tier ? t('ga.form.required') : undefined,
        starts_on: f.start ? undefined : t('ga.form.required'), ends_on: f.end && f.start && f.end < f.start ? t('ga.rules.untilAfterFrom') : undefined,
        deployment_registration_id: f.deployment && !/^[0-9a-f-]{36}$/i.test(f.deployment) ? t('ga.form.uuid') : f.deployment && !f.tenant ? t('ga.support.deploymentNeedsCustomer') : undefined,
      })}
      onSubmit={async (reason) => {
        const r = await api.post('/global/support-arrangements', { body: {
          partner_id: f.partner, environment_id: f.env, ...(f.tenant ? { tenant_id: f.tenant } : {}), ...(f.deployment ? { deployment_registration_id: f.deployment } : {}),
          scopes: f.scopes as SupportArrangement['scopes'], ...(support ? { support_tier: f.tier as NonNullable<SupportArrangement['support_tier']> } : {}),
          starts_on: f.start, ...(f.end ? { ends_on: f.end } : {}), ...(f.ref.trim() ? { agreement_reference: f.ref.trim() } : {}), ...(reason ? { reason } : {}) } });
        created.current = r.id;
        toast.show({ message: t('ga.support.arranged'), tone: 'success' });
      }} onDone={() => { if (created.current) onDone(created.current); }}>
      {(errors) => (
        <>
          <Select id={ids.partner_id} label={t('ga.field.partner')} required value={f.partner} onChange={(e) => setF({ ...f, partner: e.target.value })} placeholder={t('ga.form.choose')}
            options={refs.partners.filter((p) => p.status === 'active').map((p) => ({ value: p.id, label: p.legal_name }))} error={errors.fieldError('partner_id')} />
          <Select id={ids.environment_id} label={t('ga.field.environment')} required value={f.env} onChange={(e) => setF({ ...f, env: e.target.value, tenant: '' })} placeholder={t('ga.form.choose')}
            options={envOptions} error={errors.fieldError('environment_id')} />
          <Select id={ids.tenant_id} label={t('ga.field.tenant')} hint={t('ga.support.customerHint')} value={f.tenant} onChange={(e) => setF({ ...f, tenant: e.target.value })}
            options={[{ value: '', label: t('ga.support.wholeEnvironment') }, ...refs.tenants.filter((x) => x.national_environment_id === f.env).map((x) => ({ value: x.id, label: x.legal_name }))]}
            error={errors.fieldError('tenant_id')} />
          <TextField id={ids.deployment_registration_id} label={t('ga.field.deploymentRegistration')} dir="ltr" value={f.deployment} onChange={(e) => setF({ ...f, deployment: e.target.value })}
            error={errors.fieldError('deployment_registration_id')} />
          <ScopeChecks id={ids.scopes} value={f.scopes} set={(scopes) => setF({ ...f, scopes })} error={errors.fieldError('scopes')} />
          {support && (
            <Select id={ids.support_tier} label={t('ga.field.supportTier')} required value={f.tier} onChange={(e) => setF({ ...f, tier: e.target.value })} placeholder={t('ga.form.choose')}
              options={SUPPORT_TIERS.map((x) => ({ value: x, label: t(`ga.supportTier.${x}`) }))} error={errors.fieldError('support_tier')} />
          )}
          <DateField id={ids.starts_on} label={t('ga.field.startsOn')} required value={f.start} onChange={(v) => setF({ ...f, start: v })} error={errors.fieldError('starts_on')} />
          <DateField id={ids.ends_on} label={t('ga.field.endsOn')} value={f.end} onChange={(v) => setF({ ...f, end: v })} error={errors.fieldError('ends_on')} />
          <TextField id={ids.agreement_reference} label={t('ga.field.agreementReference')} dir="ltr" value={f.ref} onChange={(e) => setF({ ...f, ref: e.target.value })} error={errors.fieldError('agreement_reference')} />
        </>
      )}
    </ActionForm>
  );
}

/** In-country support arrangements (M15): a certified partner supporting a national environment, a customer and a deployment. */
export function SupportArrangements() {
  const { api, role } = useSession();
  const { t, fmt } = useI18n();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const [partner, setPartner] = useState(search.get('partner') ?? '');
  const [status, setStatus] = useState('');
  const [coverage, setCoverage] = useState('');
  useEffect(() => { document.title = `${t('ga.nav.support')} · ${t('ga.brand.title')}`; }, [t]);
  const refs = useLoad(async (): Promise<Refs> => {
    const [partners, environments, tenants] = await Promise.all([all(api.paginate('/global/partners')),
      can.readNational(role) ? all(api.paginate('/national/environments')) : Promise.resolve([] as NationalEnvironment[]),
      can.readTenants(role) ? all(api.paginate('/global/tenants')) : Promise.resolve([] as Tenant[])]);
    return { partners, environments, tenants };
  }, []);
  const pages = useCursorPagination((cursor) => api.page('/global/support-arrangements', { query: { limit: 25, ...(partner ? { partner_id: partner } : {}),
    ...(status ? { status: status as SupportArrangement['status'] } : {}), ...(coverage ? { coverage: coverage as 'lapsed' } : {}), ...(cursor ? { cursor } : {}) } }), [partner, status, coverage]);
  const partnerName = (id: string) => refs.data?.partners.find((p) => p.id === id)?.legal_name ?? id;
  const envName = (id: string) => refs.data?.environments.find((e) => e.id === id)?.name;
  const tenantName = (id?: string | null) => (id ? refs.data?.tenants.find((x) => x.id === id)?.legal_name : undefined);
  return (
    <div className="ga-page">
      <PageHeader title={t('ga.support.title')} intro={t('ga.support.intro')}
        actions={refs.data && can.commercial(role) && <Arrange refs={refs.data} partnerId={partner} onDone={(id) => navigate(`/support-arrangements/${id}`)} />} />
      {refs.error !== null && <LoadError error={refs.error} onRetry={refs.reload} />}
      <div className="ga-filters">
        <Select id="ga-sa-fp" label={t('ga.field.partner')} value={partner} onChange={(e) => setPartner(e.target.value)} placeholder={t('ga.rules.filterAll')}
          options={(refs.data?.partners ?? []).map((p) => ({ value: p.id, label: p.legal_name }))} />
        <Select id="ga-sa-fs" label={t('ga.field.status')} value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.rules.filterAll')}
          options={ARRANGEMENT_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} />
        <Select id="ga-sa-fc" label={t('ga.field.cover')} value={coverage} onChange={(e) => setCoverage(e.target.value)} placeholder={t('ga.rules.filterAll')}
          options={[{ value: 'covered', label: t('ga.support.covered') }, { value: 'lapsed', label: t('ga.support.lapsed') }]} />
      </div>
      {pages.error !== null && <LoadError error={pages.error} onRetry={pages.reload} />}
      <Table caption={t('ga.support.caption')} rows={pages.items} rowKey={(r) => r.id} loading={pages.loading} pagination={pages.pagination} empty={t('ga.support.none')}
        columns={[
          { key: 'partner', header: t('ga.field.partner'), rowHeader: true, cell: (r) => <Link href={`/support-arrangements/${r.id}`}>{partnerName(r.partner_id)}</Link> },
          { key: 'env', header: t('ga.field.environment'), cell: (r) => envName(r.environment_id) ?? <Code>{r.environment_id}</Code> },
          { key: 'tenant', header: t('ga.field.tenant'), cell: (r) => (r.tenant_id ? tenantName(r.tenant_id) ?? <Code>{r.tenant_id}</Code> : t('ga.support.wholeEnvironment')) },
          { key: 'scopes', header: t('ga.field.scopes'), cell: (r) => r.scopes.map((s) => t(`ga.partnerScope.${s}`)).join(', ') },
          { key: 'tier', header: t('ga.field.supportTier'), cell: (r) => (r.support_tier ? t(`ga.supportTier.${r.support_tier}`) : '—') },
          { key: 'period', header: t('ga.field.period'), cell: (r) => `${fmt.calendarDate(r.starts_on)} – ${r.ends_on ? fmt.calendarDate(r.ends_on) : '…'}` },
          { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
          { key: 'cover', header: t('ga.field.cover'), cell: (r) => <Cover gaps={r.cover_gaps} /> },
        ]} />
    </div>
  );
}

function ArrangementLifecycle({ arrangement, onDone }: { arrangement: SupportArrangement; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const [status, setStatus] = useState('');
  const next = ARRANGEMENT_NEXT[arrangement.status] ?? [];
  if (next.length === 0) return null;
  const b = `ga-sal-${arrangement.id}`;
  return (
    <ActionForm triggerLabel={t('ga.support.lifecycle')} title={t('ga.support.lifecycle')} description={t('ga.support.lifecycleHint')} submitLabel={t('ga.action.save')}
      fields={{ status: b }} onOpen={() => setStatus('')} validate={() => ({ status: status ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => {
        await api.patch('/global/support-arrangements/{arrangementId}', { path: { arrangementId: arrangement.id }, body: { status: status as 'active', reason } });
      }} onDone={onDone}>
      {(errors) => (
        <Select id={b} label={t('ga.field.newStatus')} required value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.form.choose')}
          options={next.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
      )}
    </ActionForm>
  );
}

function ChangeTerms({ arrangement, onDone }: { arrangement: SupportArrangement; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const init = () => ({ scopes: [...arrangement.scopes] as string[], tier: arrangement.support_tier ?? '', end: arrangement.ends_on ?? '', ref: arrangement.agreement_reference ?? '' });
  const [f, setF] = useState(init);
  const b = `ga-sac-${arrangement.id}`;
  if (!['planned', 'active', 'suspended'].includes(arrangement.status)) return null;
  const support = f.scopes.includes('support');
  return (
    <ActionForm triggerLabel={t('ga.support.change')} title={t('ga.support.change')} description={t('ga.support.changeHint')} submitLabel={t('ga.action.save')}
      fields={{ scopes: `${b}-sc`, support_tier: `${b}-t`, ends_on: `${b}-e`, agreement_reference: `${b}-r` }} onOpen={() => setF(init())}
      validate={() => ({ scopes: f.scopes.length ? undefined : t('ga.form.required'), support_tier: support && !f.tier ? t('ga.form.required') : undefined,
        ends_on: f.end && f.end < arrangement.starts_on ? t('ga.rules.untilAfterFrom') : undefined })}
      onSubmit={async (reason) => {
        const body: Record<string, unknown> = { reason };
        if ([...f.scopes].sort().join() !== [...arrangement.scopes].sort().join()) body.scopes = f.scopes;
        const tier = support ? f.tier : null;
        if (tier !== (arrangement.support_tier ?? null)) body.support_tier = tier;
        if ((f.end || null) !== (arrangement.ends_on ?? null)) body.ends_on = f.end || null;
        if ((f.ref.trim() || null) !== (arrangement.agreement_reference ?? null)) body.agreement_reference = f.ref.trim() || null;
        await api.patch('/global/support-arrangements/{arrangementId}', { path: { arrangementId: arrangement.id }, body: body as never });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <ScopeChecks id={`${b}-sc`} value={f.scopes} set={(scopes) => setF({ ...f, scopes })} error={errors.fieldError('scopes')} />
          {support && (
            <Select id={`${b}-t`} label={t('ga.field.supportTier')} required value={f.tier} onChange={(e) => setF({ ...f, tier: e.target.value })} placeholder={t('ga.form.choose')}
              options={SUPPORT_TIERS.map((x) => ({ value: x, label: t(`ga.supportTier.${x}`) }))} error={errors.fieldError('support_tier')} />
          )}
          <DateField id={`${b}-e`} label={t('ga.field.endsOn')} value={f.end} onChange={(v) => setF({ ...f, end: v })} error={errors.fieldError('ends_on')} />
          <TextField id={`${b}-r`} label={t('ga.field.agreementReference')} dir="ltr" value={f.ref} onChange={(e) => setF({ ...f, ref: e.target.value })} error={errors.fieldError('agreement_reference')} />
        </>
      )}
    </ActionForm>
  );
}

export function SupportArrangementPage() {
  const { arrangementId = '' } = useParams();
  const { api, role } = useSession();
  const { t, fmt } = useI18n();
  const loaded = useLoad(async () => {
    const arrangement = await api.get('/global/support-arrangements/{arrangementId}', { path: { arrangementId } });
    const partner = await api.get('/global/partners/{partnerId}', { path: { partnerId: arrangement.partner_id } }).catch(() => undefined);
    return { arrangement, partner };
  }, [arrangementId]);
  const a = loaded.data?.arrangement;
  const title = loaded.data?.partner ? t('ga.support.oneFor', { name: loaded.data.partner.legal_name }) : t('ga.support.one');
  useEffect(() => { document.title = `${title} · ${t('ga.brand.title')}`; }, [title, t]);
  return (
    <div className="ga-page" aria-busy={loaded.loading}>
      <PageHeader title={title} crumbs={[{ label: t('ga.nav.support'), href: '/support-arrangements' }, { label: title }]} intro={a && <StatusTag status={a.status} />}
        actions={a && can.commercial(role) && <><ArrangementLifecycle arrangement={a} onDone={loaded.reload} /><ChangeTerms arrangement={a} onDone={loaded.reload} /></>} />
      {loaded.loading && !a && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {a && (
        <Section id="ga-sa-facts" title={t('ga.support.facts')}>
          <Facts items={[
            { label: t('ga.field.partner'), value: <Link href={`/partners/${a.partner_id}`}>{loaded.data?.partner?.legal_name ?? a.partner_id}</Link> },
            { label: t('ga.field.environment'), value: <Code>{a.environment_id}</Code> },
            { label: t('ga.field.tenant'), value: a.tenant_id ? <Code>{a.tenant_id}</Code> : t('ga.support.wholeEnvironment') },
            { label: t('ga.field.deploymentRegistration'), value: a.deployment_registration_id ? <Code>{a.deployment_registration_id}</Code> : null },
            { label: t('ga.field.scopes'), value: a.scopes.map((s) => t(`ga.partnerScope.${s}`)).join(', ') },
            { label: t('ga.field.supportTier'), value: a.support_tier ? t(`ga.supportTier.${a.support_tier}`) : null },
            { label: t('ga.field.period'), value: `${fmt.calendarDate(a.starts_on)} – ${a.ends_on ? fmt.calendarDate(a.ends_on) : '…'}` },
            { label: t('ga.field.agreementReference'), value: a.agreement_reference ? <Code>{a.agreement_reference}</Code> : null },
            { label: t('ga.field.cover'), value: <Cover gaps={a.cover_gaps} /> },
            { label: t('ga.field.statusReason'), value: a.status_reason },
            { label: t('ga.field.activatedAt'), value: a.activated_at ? fmt.dateTime(a.activated_at, 'medium', 'short') : null },
          ]} />
        </Section>
      )}
    </div>
  );
}
