import { Badge, Checkbox, ConfirmAction, Select, StatusTag, Tabs, TextField, useI18n, useToast } from '@thyron/ui';
import { isApiError, isValidTimeZone } from '@thyron/web-core';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Facts, Loading, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, splitList, todayIn, useLoad } from '../lib/load.js';
import type { ConfigurationPackage, Country, Deployment, LanguagePack, NationalEnvironment } from '../lib/types.js';
import { JurisdictionsTab } from './env/Jurisdictions.js';
import { RulesTab } from './env/Rules.js';
import { AvailabilityTab } from './env/Availability.js';
import { HistoryTab } from './env/History.js';

export interface EnvironmentData {
  environment: NationalEnvironment;
  pkg: ConfigurationPackage;
  country: Country | undefined;
  packs: LanguagePack[];
  deployments: Deployment[] | null;
}

/** Whether an approved data-protection profile is in force today, from the configuration package. */
export function dataProtectionInForce(pkg: ConfigurationPackage, today: string): boolean {
  return (pkg.jurisdictions ?? []).some((j) => (j.approved_profiles ?? []).some((p) =>
    p.type === 'data_protection' && !!p.effective_from && p.effective_from <= today && (!p.effective_until || p.effective_until > today)));
}

const SECURITY_FLAGS = ['customer_managed_keys', 'ip_allowlist_required', 'phishing_resistant_mfa'] as const;

function EditEnvironment({ data, onDone }: { data: EnvironmentData; onDone: () => void }) {
  const { api, role } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const e = data.environment;
  const sec = (e.security_requirements ?? {}) as Record<string, unknown>;
  const initial = () => ({
    name: e.name, additional: e.additional_languages ?? [], zones: (e.time_zones ?? []).join(', '), currency: e.default_currency ?? '',
    processing: (e.processing_regions ?? []).join(', '), ai: (e.ai_processing_regions ?? []).join(', '), transfers: e.cross_border_transfers ?? '',
    timeout: typeof sec.session_timeout_minutes === 'number' ? String(sec.session_timeout_minutes) : '',
    flags: Object.fromEntries(SECURITY_FLAGS.map((k) => [k, sec[k] === true])) as Record<string, boolean>,
    defaultLanguage: e.default_language, region: e.data_region ?? '', deployment: e.deployment_id ?? '',
  });
  const [f, setF] = useState(initial);
  const superAdmin = can.superOnly(role);
  const ids = { name: 'ga-ee-name', default_language: 'ga-ee-dl', additional_languages: 'ga-ee-al', time_zones: 'ga-ee-tz', default_currency: 'ga-ee-cur',
    processing_regions: 'ga-ee-pr', ai_processing_regions: 'ga-ee-ai', cross_border_transfers: 'ga-ee-xb', security_requirements: 'ga-ee-st', data_region: 'ga-ee-dr', deployment_id: 'ga-ee-dep' };
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

  return (
    <ActionForm triggerLabel={t('ga.environment.edit')} title={t('ga.environment.editTitle', { name: e.name })} description={t('ga.environment.editHint')}
      submitLabel={t('ga.action.save')} triggerVariant="primary" fields={ids} onOpen={() => setF(initial())}
      validate={() => ({
        name: f.name.trim() ? undefined : t('ga.form.required'),
        time_zones: splitList(f.zones).every(isValidTimeZone) ? undefined : t('ga.environments.zoneInvalid'),
        default_currency: !f.currency || /^[A-Z]{3}$/.test(f.currency) ? undefined : t('ga.environments.currencyInvalid'),
        security_requirements: !f.timeout || (/^\d+$/.test(f.timeout) && +f.timeout >= 5 && +f.timeout <= 720) ? undefined : t('ga.environment.timeoutInvalid'),
      })}
      onSubmit={async (reason) => {
        const body: Record<string, unknown> = { reason };
        if (f.name.trim() !== e.name) body.name = f.name.trim();
        if (!same(f.additional, e.additional_languages ?? [])) body.additional_languages = f.additional;
        if (!same(splitList(f.zones), e.time_zones ?? [])) body.time_zones = splitList(f.zones);
        if ((f.currency || null) !== (e.default_currency ?? null)) body.default_currency = f.currency || null;
        if (!same(splitList(f.processing), e.processing_regions ?? [])) body.processing_regions = splitList(f.processing);
        if (!same(splitList(f.ai), e.ai_processing_regions ?? [])) body.ai_processing_regions = splitList(f.ai);
        if (f.transfers && f.transfers !== e.cross_border_transfers) body.cross_border_transfers = f.transfers;
        const security: Record<string, unknown> = {};
        if (f.timeout && Number(f.timeout) !== sec.session_timeout_minutes) security.session_timeout_minutes = Number(f.timeout);
        for (const k of SECURITY_FLAGS) if (f.flags[k] !== (sec[k] === true)) security[k] = f.flags[k];
        if (Object.keys(security).length > 0) body.security_requirements = { ...sec, ...security };
        if (superAdmin) {
          if (f.defaultLanguage !== e.default_language) body.default_language = f.defaultLanguage;
          if ((f.region || null) !== (e.data_region ?? null)) body.data_region = f.region || null;
          if ((f.deployment || null) !== (e.deployment_id ?? null)) body.deployment_id = f.deployment || null;
        }
        const updated = await api.patch('/national/environments/{environmentId}', { path: { environmentId: e.id }, body: body as never });
        toast.show({ message: t('ga.environment.saved', { version: updated.configuration_version }), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.name} label={t('ga.field.name')} required value={f.name} onChange={(x) => setF({ ...f, name: x.target.value })} error={errors.fieldError('name')} />
          {superAdmin && (
            <Select id={ids.default_language} label={t('ga.field.defaultLanguage')} hint={t('ga.environment.superOnly')} value={f.defaultLanguage}
              onChange={(x) => setF({ ...f, defaultLanguage: x.target.value })} error={errors.fieldError('default_language')}
              options={data.packs.filter((p) => p.status === 'available').map((p) => ({ value: p.code, label: `${p.name} (${p.code})` }))} />
          )}
          <fieldset className="ga-fieldset" id={ids.additional_languages}>
            <legend>{t('ga.field.additionalLanguages')}</legend>
            {data.packs.filter((p) => p.status !== 'withdrawn' && p.code !== f.defaultLanguage).map((p) => (
              <Checkbox key={p.code} label={`${p.name} (${p.code})${p.status === 'beta' ? ` · ${t('ui.status.beta')}` : ''}`} checked={f.additional.includes(p.code)}
                onChange={(x) => setF({ ...f, additional: x.target.checked ? [...f.additional, p.code] : f.additional.filter((c) => c !== p.code) })} />
            ))}
            {errors.fieldError('additional_languages') && <p className="thy-field__error">{errors.fieldError('additional_languages')}</p>}
          </fieldset>
          <TextField id={ids.time_zones} label={t('ga.field.timeZones')} hint={t('ga.environments.zonesHint')} dir="ltr" value={f.zones} onChange={(x) => setF({ ...f, zones: x.target.value })} error={errors.fieldError('time_zones')} />
          <TextField id={ids.default_currency} label={t('ga.field.currency')} hint={t('ga.environments.currencyHint')} dir="ltr" maxLength={3} value={f.currency}
            onChange={(x) => setF({ ...f, currency: x.target.value.toUpperCase() })} error={errors.fieldError('default_currency')} />
          {superAdmin && (
            <>
              <TextField id={ids.data_region} label={t('ga.field.dataRegion')} hint={t('ga.environment.residencyHint')} dir="ltr" value={f.region}
                onChange={(x) => setF({ ...f, region: x.target.value })} error={errors.fieldError('data_region')} />
              <Select id={ids.deployment_id} label={t('ga.field.deployment')} hint={t('ga.environment.residencyHint')} value={f.deployment} placeholder={t('ga.form.none')}
                onChange={(x) => setF({ ...f, deployment: x.target.value })} error={errors.fieldError('deployment_id')}
                options={(data.deployments ?? []).map((d) => ({ value: d.id, label: `${d.code} (${d.region}, ${t(`ui.status.${d.status}`)})` }))} />
            </>
          )}
          <TextField id={ids.processing_regions} label={t('ga.field.processingRegions')} hint={t('ga.form.listHint')} dir="ltr" value={f.processing}
            onChange={(x) => setF({ ...f, processing: x.target.value })} error={errors.fieldError('processing_regions')} />
          <TextField id={ids.ai_processing_regions} label={t('ga.field.aiRegions')} hint={t('ga.form.listHint')} dir="ltr" value={f.ai}
            onChange={(x) => setF({ ...f, ai: x.target.value })} error={errors.fieldError('ai_processing_regions')} />
          <Select id={ids.cross_border_transfers} label={t('ga.field.transfers')} hint={t('ga.environment.transfersHint')} value={f.transfers}
            onChange={(x) => setF({ ...f, transfers: x.target.value })} error={errors.fieldError('cross_border_transfers')}
            options={['prohibited', 'with_safeguards', 'permitted'].map((v) => ({ value: v, label: t(`ga.transfers.${v}`) }))} />
          <fieldset className="ga-fieldset">
            <legend>{t('ga.field.security')}</legend>
            <p className="thy-field__hint">{t('ga.environment.securityHint')}</p>
            <TextField id={ids.security_requirements} label={t('ga.security.session_timeout_minutes')} inputMode="numeric" dir="ltr" value={f.timeout}
              onChange={(x) => setF({ ...f, timeout: x.target.value })} error={errors.fieldError('security_requirements')} />
            {SECURITY_FLAGS.map((k) => (
              <Checkbox key={k} label={t(`ga.security.${k}`)} checked={f.flags[k] ?? false} onChange={(x) => setF({ ...f, flags: { ...f.flags, [k]: x.target.checked } })} />
            ))}
          </fieldset>
        </>
      )}
    </ActionForm>
  );
}

function Activation({ data, onDone }: { data: EnvironmentData; onDone: () => void }) {
  const { api } = useSession();
  const { t, locale } = useI18n();
  const toast = useToast();
  const e = data.environment;
  if (!['pending', 'pending_validation'].includes(e.status)) return null;
  const blockers: string[] = [];
  if (data.country && data.country.status !== 'supported') blockers.push(t('ga.activation.countryNotSupported', { status: t(`ui.status.${data.country.status}`) }));
  if (!dataProtectionInForce(data.pkg, todayIn(locale.timeZone))) blockers.push(t('ga.activation.noProfile'));
  return (
    <div className="ga-activation" id="ga-activation">
      {blockers.length > 0 ? (
        <div className="ga-callout ga-callout--warning" role="note" aria-labelledby="ga-activation-title">
          <h2 id="ga-activation-title" className="ga-callout__title">{t('ga.activation.blockedTitle')}</h2>
          <ul>{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
          <p className="ga-muted">{t('ga.activation.blockedCodes')} <Code>national.no_approved_profile</Code> <Code>national.country_not_supported</Code></p>
        </div>
      ) : (
        <p className="ga-muted">{t('ga.activation.ready')}</p>
      )}
      <ConfirmAction triggerLabel={t('ga.activation.activate')} title={t('ga.activation.title', { name: e.name })} description={t('ga.activation.description')}
        confirmLabel={t('ga.activation.activate')} triggerVariant="primary" disabled={blockers.length > 0}
        onConfirm={async (reason) => {
          await api.post('/national/environments/{environmentId}/activate', { path: { environmentId: e.id }, body: { reason } });
          toast.show({ message: t('ga.activation.done', { name: e.name }), tone: 'success' });
          onDone();
        }} />
    </div>
  );
}

function StatusChange({ env, onDone }: { env: NationalEnvironment; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const [status, setStatus] = useState('');
  const next = env.status === 'active' ? ['suspended', 'retired'] : env.status === 'suspended' ? ['active', 'retired'] : [];
  if (next.length === 0) return null;
  return (
    <ActionForm triggerLabel={t('ga.environment.changeStatus')} title={t('ga.environment.changeStatus')} description={t('ga.environment.statusHint')}
      submitLabel={t('ga.action.save')} tone="danger" fields={{ status: 'ga-es-status' }} onOpen={() => setStatus('')}
      validate={() => ({ status: status ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => { await api.post('/national/environments/{environmentId}/status', { path: { environmentId: env.id }, body: { status: status as 'active', reason } }); }}
      onDone={onDone}>
      {(errors) => (
        <Select id="ga-es-status" label={t('ga.field.newStatus')} required value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.form.choose')}
          options={next.map((s) => ({ value: s, label: s === 'active' ? t('ga.environment.resume') : t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
      )}
    </ActionForm>
  );
}

function ConfigurationTab({ data }: { data: EnvironmentData }) {
  const { t, fmt } = useI18n();
  const p = data.pkg;
  const r = p.data_residency ?? {};
  const sec = p.security_requirements ?? {};
  const list = (xs?: readonly string[]) => (xs && xs.length > 0 ? <Code>{xs.join(', ')}</Code> : '—');
  const packName = (c: string) => data.packs.find((x) => x.code === c)?.name ?? c;
  return (
    <div className="ga-config">
      <Section id="ga-cfg-lang" title={t('ga.config.languageTime')}>
        <Facts items={[
          { label: t('ga.field.defaultLanguage'), value: p.languages?.default ? `${packName(p.languages.default)} (${p.languages.default})` : null },
          { label: t('ga.field.additionalLanguages'), value: (p.languages?.additional ?? []).length ? fmt.list((p.languages?.additional ?? []).map((c) => `${packName(c)} (${c})`)) : null },
          { label: t('ga.field.timeZones'), value: list(p.time_zones) },
          { label: t('ga.field.currency'), value: p.currency ? <><Code>{p.currency}</Code> {fmt.displayName(p.currency, 'currency')}</> : t('ga.environments.noCurrency') },
        ]} />
      </Section>
      <Section id="ga-cfg-res" title={t('ga.config.residency')}>
        <Facts items={[
          { label: t('ga.field.dataRegion'), value: r.data_region ? <Code>{r.data_region}</Code> : null },
          { label: t('ga.field.processingRegions'), value: list(r.processing_regions) },
          { label: t('ga.field.aiRegions'), value: list(r.ai_processing_regions) },
          { label: t('ga.field.transfers'), value: r.cross_border_transfers ? t(`ga.transfers.${r.cross_border_transfers}`) : null },
          { label: t('ga.field.deployment'), value: r.deployment_id ? <Code>{data.deployments?.find((d) => d.id === r.deployment_id)?.code ?? r.deployment_id}</Code> : null },
        ]} />
      </Section>
      <Section id="ga-cfg-sec" title={t('ga.field.security')}>
        <Facts items={Object.entries(sec).map(([k, v]) => ({
          label: t(`ga.security.${k}`), value: typeof v === 'boolean' ? (v ? t('ga.common.yes') : t('ga.common.no')) : typeof v === 'number' ? fmt.number(v) : String(v),
        }))} />
      </Section>
      <Section id="ga-cfg-reg" title={t('ga.config.regulatory')}>
        <p className="ga-muted">{t('ga.config.regulatoryHint')}</p>
        <pre className="ga-json" dir="ltr" tabIndex={0} aria-label={t('ga.config.regulatory')}>{JSON.stringify(p.regulatory_configuration ?? {}, null, 2)}</pre>
      </Section>
    </div>
  );
}

/** A national environment: its configuration package, jurisdictions, rules, availability and history. */
export function EnvironmentPage() {
  const { environmentId = '' } = useParams();
  const { api, role } = useSession();
  const { t } = useI18n();
  const [tab, setTab] = useState('configuration');
  const loaded = useLoad<EnvironmentData>(async () => {
    const [environment, pkg, countries, packs, deployments] = await Promise.all([
      api.get('/national/environments/{environmentId}', { path: { environmentId } }),
      api.get('/national/environments/{environmentId}/package', { path: { environmentId } }),
      all(api.paginate('/global/countries')),
      all(api.paginate('/global/language-packs')),
      can.readPlatform(role) ? all(api.paginate('/global/deployments')) : Promise.resolve(null),
    ]);
    return { environment, pkg: pkg as ConfigurationPackage, country: countries.find((c) => c.id === environment.country_id), packs, deployments };
  }, [environmentId]);
  const d = loaded.data;
  useEffect(() => { document.title = `${d?.environment.name ?? t('ga.environment.title')} · ${t('ga.brand.title')}`; }, [d, t]);
  const notFound = isApiError(loaded.error) && loaded.error.status === 404;

  return (
    <div className="ga-page" aria-busy={loaded.loading}>
      <PageHeader title={d?.environment.name ?? t('ga.environment.title')}
        crumbs={[{ label: t('ga.nav.countries'), href: '/countries' }, { label: d?.environment.name ?? t('ga.environment.title') }]}
        intro={d && <>{d.country?.name ?? d.environment.country_code} · <StatusTag status={d.environment.status} /> · {t('ga.environment.version', { version: d.environment.configuration_version })}</>}
        actions={d && (
          <>
            {can.editNational(role) && d.environment.status !== 'retired' && <EditEnvironment data={d} onDone={loaded.reload} />}
            {can.superOnly(role) && <StatusChange env={d.environment} onDone={loaded.reload} />}
            {role === 'platform_operator' && <Badge tone="neutral">{t('ga.common.readOnly')}</Badge>}
          </>
        )} />
      {loaded.loading && !d && <Loading />}
      {loaded.error !== null && (notFound ? <p role="alert">{t('ga.environment.notFound')}</p> : <LoadError error={loaded.error} onRetry={loaded.reload} />)}
      {d && (
        <>
          {can.superOnly(role) && <Activation data={d} onDone={loaded.reload} />}
          <Tabs label={t('ga.environment.sections')} selectedId={tab} onChange={setTab} tabs={[
            { id: 'configuration', label: t('ga.environment.tab.configuration'), content: <ConfigurationTab data={d} /> },
            { id: 'jurisdictions', label: t('ga.environment.tab.jurisdictions'), content: <JurisdictionsTab environment={d.environment} onChanged={loaded.reload} /> },
            { id: 'rules', label: t('ga.environment.tab.rules'), content: <RulesTab environment={d.environment} onChanged={loaded.reload} /> },
            { id: 'availability', label: t('ga.environment.tab.availability'), content: <AvailabilityTab data={d} onChanged={loaded.reload} /> },
            { id: 'history', label: t('ga.environment.tab.history'), content: <HistoryTab environment={d.environment} /> },
          ]} />
        </>
      )}
    </div>
  );
}
