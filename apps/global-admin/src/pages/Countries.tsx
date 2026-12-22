import { Link, Select, StatusTag, Table, TextField, useI18n, useToast } from '@thyron/ui';
import { isValidTimeZone } from '@thyron/web-core';
import { useEffect, useState } from 'react';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Loading, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, splitList, useLoad } from '../lib/load.js';
import type { Country, LanguagePack, NationalEnvironment } from '../lib/types.js';

const COUNTRY_NEXT: Record<string, string[]> = {
  pending: ['supported', 'withdrawn'], supported: ['suspended', 'withdrawn'], suspended: ['supported', 'withdrawn'], withdrawn: [],
};

function RegisterCountry({ onDone }: { onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const [iso, setIso] = useState('');
  const [name, setName] = useState('');
  return (
    <ActionForm triggerLabel={t('ga.countries.register')} title={t('ga.countries.register')} submitLabel={t('ga.countries.registerSubmit')} triggerVariant="primary"
      reason="none" fields={{ iso_code: 'ga-c-iso', name: 'ga-c-name' }} onOpen={() => { setIso(''); setName(''); }}
      validate={() => ({ iso_code: /^[A-Z]{2}$/.test(iso) ? undefined : t('ga.countries.isoInvalid'), name: name.trim() ? undefined : t('ga.form.required') })}
      onSubmit={async () => { await api.post('/global/countries', { body: { iso_code: iso, name: name.trim() } }); toast.show({ message: t('ga.countries.registered', { name }), tone: 'success' }); }}
      onDone={onDone}>
      {(errors) => (
        <>
          <TextField id="ga-c-iso" label={t('ga.field.isoCode')} hint={t('ga.countries.isoHint')} required value={iso} maxLength={2} dir="ltr"
            onChange={(e) => setIso(e.target.value.toUpperCase())} error={errors.fieldError('iso_code')} />
          <TextField id="ga-c-name" label={t('ga.field.name')} required value={name} onChange={(e) => setName(e.target.value)} error={errors.fieldError('name')} />
        </>
      )}
    </ActionForm>
  );
}

function ChangeCountry({ country, onDone }: { country: Country; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const [name, setName] = useState(country.name);
  const [status, setStatus] = useState('');
  const next = COUNTRY_NEXT[country.status] ?? [];
  return (
    <ActionForm triggerLabel={t('ga.action.change')} title={t('ga.countries.change', { name: country.name })} submitLabel={t('ga.action.save')}
      fields={{ name: `ga-cc-name-${country.id}`, status: `ga-cc-status-${country.id}` }} onOpen={() => { setName(country.name); setStatus(''); }}
      description={t('ga.countries.changeHint')}
      onSubmit={async (reason) => {
        await api.patch('/global/countries/{countryId}', { path: { countryId: country.id },
          body: { reason, ...(name.trim() !== country.name ? { name: name.trim() } : {}), ...(status ? { status: status as Country['status'] } : {}) } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={`ga-cc-name-${country.id}`} label={t('ga.field.name')} value={name} onChange={(e) => setName(e.target.value)} error={errors.fieldError('name')} />
          <Select id={`ga-cc-status-${country.id}`} label={t('ga.field.newStatus')} value={status} onChange={(e) => setStatus(e.target.value)}
            placeholder={t('ga.form.noChange')} options={next.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
        </>
      )}
    </ActionForm>
  );
}

function CreateEnvironment({ countries, packs, onDone }: { countries: Country[]; packs: LanguagePack[]; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const empty = { country: '', name: '', language: '', zones: '', currency: '', region: '', transfers: '' };
  const [f, setF] = useState(empty);
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const ids = { country_code: 'ga-ne-country', name: 'ga-ne-name', default_language: 'ga-ne-lang', time_zones: 'ga-ne-zones', default_currency: 'ga-ne-cur', data_region: 'ga-ne-region', cross_border_transfers: 'ga-ne-transfers' };
  return (
    <ActionForm triggerLabel={t('ga.environments.create')} title={t('ga.environments.create')} description={t('ga.environments.createHint')} submitLabel={t('ga.environments.createSubmit')}
      triggerVariant="primary" fields={ids} onOpen={() => setF(empty)}
      validate={() => ({
        country_code: f.country ? undefined : t('ga.form.required'),
        name: f.name.trim() ? undefined : t('ga.form.required'),
        default_language: f.language ? undefined : t('ga.form.required'),
        time_zones: splitList(f.zones).every(isValidTimeZone) ? undefined : t('ga.environments.zoneInvalid'),
        default_currency: !f.currency || /^[A-Z]{3}$/.test(f.currency) ? undefined : t('ga.environments.currencyInvalid'),
      })}
      onSubmit={async (reason) => {
        const created = await api.post('/national/environments', { body: {
          country_code: f.country, name: f.name.trim(), default_language: f.language, reason,
          ...(f.zones.trim() ? { time_zones: splitList(f.zones) } : {}),
          ...(f.currency ? { default_currency: f.currency } : {}),
          ...(f.region.trim() ? { data_region: f.region.trim() } : {}),
          ...(f.transfers ? { cross_border_transfers: f.transfers as NonNullable<NationalEnvironment['cross_border_transfers']> } : {}),
        } });
        toast.show({ message: t('ga.environments.created', { name: created.name }), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.country_code} label={t('ga.field.country')} required value={f.country} onChange={set('country')} placeholder={t('ga.form.choose')}
            options={countries.filter((c) => c.status === 'supported').map((c) => ({ value: c.iso_code, label: `${c.name} (${c.iso_code})` }))} error={errors.fieldError('country_code')} />
          <TextField id={ids.name} label={t('ga.field.name')} required value={f.name} onChange={set('name')} error={errors.fieldError('name')} />
          <Select id={ids.default_language} label={t('ga.field.defaultLanguage')} required value={f.language} onChange={set('language')} placeholder={t('ga.form.choose')}
            options={packs.filter((p) => p.status === 'available').map((p) => ({ value: p.code, label: `${p.name} (${p.code})` }))} error={errors.fieldError('default_language')} />
          <TextField id={ids.time_zones} label={t('ga.field.timeZones')} hint={t('ga.environments.zonesHint')} value={f.zones} onChange={set('zones')} dir="ltr" error={errors.fieldError('time_zones')} />
          <TextField id={ids.default_currency} label={t('ga.field.currency')} hint={t('ga.environments.currencyHint')} value={f.currency} maxLength={3} dir="ltr"
            onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} error={errors.fieldError('default_currency')} />
          <TextField id={ids.data_region} label={t('ga.field.dataRegion')} hint={t('ga.environments.regionHint')} value={f.region} onChange={set('region')} dir="ltr" error={errors.fieldError('data_region')} />
          <Select id={ids.cross_border_transfers} label={t('ga.field.transfers')} value={f.transfers} onChange={set('transfers')} placeholder={t('ga.form.platformDefault')}
            options={['prohibited', 'with_safeguards', 'permitted'].map((v) => ({ value: v, label: t(`ga.transfers.${v}`) }))} error={errors.fieldError('cross_border_transfers')} />
        </>
      )}
    </ActionForm>
  );
}

/** Countries and their national environments. */
export function Countries() {
  const { api, role } = useSession();
  const { t } = useI18n();
  useEffect(() => { document.title = `${t('ga.nav.countries')} · ${t('ga.brand.title')}`; }, [t]);
  const loaded = useLoad(async () => {
    const [countries, environments, packs] = await Promise.all([
      all(api.paginate('/global/countries')), all(api.paginate('/national/environments')), all(api.paginate('/global/language-packs')),
    ]);
    return { countries, environments, packs };
  }, []);
  const d = loaded.data;
  const superAdmin = can.superOnly(role);
  const countryOf = (id: string) => d?.countries.find((c) => c.id === id);

  return (
    <div className="ga-page" aria-busy={loaded.loading}>
      <PageHeader title={t('ga.countries.title')} intro={t('ga.countries.intro')} />
      {loaded.loading && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {d && (
        <>
          <Section id="ga-environments" title={t('ga.environments.title')} actions={superAdmin && <CreateEnvironment countries={d.countries} packs={d.packs} onDone={loaded.reload} />}>
            <Table caption={t('ga.environments.caption')} rows={d.environments} rowKey={(r) => r.id} empty={t('ga.environments.none')}
              columns={[
                { key: 'name', header: t('ga.field.name'), rowHeader: true, cell: (r) => <Link href={`/environments/${r.id}`}>{r.name}</Link> },
                { key: 'country', header: t('ga.field.country'), cell: (r) => countryOf(r.country_id)?.name ?? r.country_code ?? '—' },
                { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
                { key: 'languages', header: t('ga.field.languages'), cell: (r) => <Code>{[r.default_language, ...(r.additional_languages ?? [])].join(', ')}</Code> },
                { key: 'currency', header: t('ga.field.currency'), cell: (r) => (r.default_currency ? <Code>{r.default_currency}</Code> : t('ga.environments.noCurrency')) },
                { key: 'region', header: t('ga.field.dataRegion'), cell: (r) => (r.data_region ? <Code>{r.data_region}</Code> : '—') },
                { key: 'version', header: t('ga.field.configurationVersion'), align: 'end', cell: (r) => r.configuration_version },
              ]} />
          </Section>
          <Section id="ga-countries" title={t('ga.countries.registry')} actions={superAdmin && <RegisterCountry onDone={loaded.reload} />}>
            <Table caption={t('ga.countries.caption')} rows={d.countries} rowKey={(r) => r.id} empty={t('ga.countries.none')}
              columns={[
                { key: 'name', header: t('ga.field.name'), rowHeader: true, cell: (r) => r.name },
                { key: 'iso', header: t('ga.field.isoCode'), cell: (r) => <Code>{r.iso_code}</Code> },
                { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
                ...(superAdmin ? [{ key: 'actions', header: t('ga.field.actions'), cell: (r: Country) => (r.status === 'withdrawn' ? '—' : <ChangeCountry country={r} onDone={loaded.reload} />) }] : []),
              ]} />
          </Section>
        </>
      )}
    </div>
  );
}
