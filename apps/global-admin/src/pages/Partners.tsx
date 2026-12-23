import { DateField, Link, Select, StatusTag, Table, TextField, useCursorPagination, useI18n, useToast } from '@thyron/ui';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Facts, Loading, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, useLoad } from '../lib/load.js';
import {
  CERTIFICATION_ACTIONS, ENGINEER_NEXT, EXPIRY_WINDOWS, LEVELS, MAX_CERTIFICATION_DAYS, PARTNER_NEXT, PARTNER_STATUSES, SCOPES, SUPPORT_TIERS, TERMS_STATUSES,
  type CertificationAction,
} from '../lib/partners.js';
import type { Country, Partner, PartnerCertification, PartnerEngineer } from '../lib/types.js';

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

/** Validity, tiers and evidence: shared by a proposal and a renewal. */
interface Terms { level: string; tiers: string[]; from: string; until: string; evidence: string; issuer: string }
const emptyTerms: Terms = { level: '', tiers: [], from: '', until: '', evidence: '', issuer: '' };

function termsErrors(t: (k: string, v?: Record<string, string>) => string, f: Terms, scope: string) {
  return {
    level: f.level ? undefined : t('ga.form.required'),
    support_tiers: scope === 'support' && f.tiers.length === 0 ? t('ga.certifications.tiersRequired') : undefined,
    valid_from: f.from ? undefined : t('ga.form.required'),
    expires_on: !f.until ? t('ga.form.required') : f.from && f.until <= f.from ? t('ga.rules.untilAfterFrom')
      : f.from && daysBetween(f.from, f.until) > MAX_CERTIFICATION_DAYS ? t('ga.certifications.tooLong') : undefined,
    evidence_reference: f.evidence.trim().length >= 5 ? undefined : t('ga.certifications.evidenceHint'),
    issuer: f.issuer.trim().length >= 2 ? undefined : t('ga.form.required'),
  };
}

function TermsFields({ base, f, set, scope, errors }: { base: string; f: Terms; set: (f: Terms) => void; scope: string; errors: { fieldError(n: string): string | undefined } }) {
  const { t } = useI18n();
  return (
    <>
      <Select id={`${base}-lv`} label={t('ga.field.level')} required value={f.level} onChange={(e) => set({ ...f, level: e.target.value })} placeholder={t('ga.form.choose')}
        options={LEVELS.map((l) => ({ value: l, label: t(`ga.partnerLevel.${l}`) }))} error={errors.fieldError('level')} />
      {scope === 'support' && (
        <fieldset className="ga-fieldset" id={`${base}-tiers`}>
          <legend>{t('ga.field.supportTiers')}</legend>
          <p className="thy-field__hint">{t('ga.certifications.tiersHint')}</p>
          {SUPPORT_TIERS.map((tier) => (
            <label key={tier} className="ga-check">
              <input type="checkbox" checked={f.tiers.includes(tier)}
                onChange={(e) => set({ ...f, tiers: e.target.checked ? [...f.tiers, tier] : f.tiers.filter((x) => x !== tier) })} />
              {' '}{t(`ga.supportTier.${tier}`)}
            </label>
          ))}
          {errors.fieldError('support_tiers') && <p className="thy-field__error" role="alert">{errors.fieldError('support_tiers')}</p>}
        </fieldset>
      )}
      <DateField id={`${base}-from`} label={t('ga.field.validFrom')} required value={f.from} onChange={(v) => set({ ...f, from: v })} error={errors.fieldError('valid_from')} />
      <DateField id={`${base}-until`} label={t('ga.field.expiresOn')} hint={t('ga.certifications.expiresHint')} required value={f.until} onChange={(v) => set({ ...f, until: v })}
        error={errors.fieldError('expires_on')} />
      <TextField id={`${base}-ev`} label={t('ga.field.evidenceReference')} hint={t('ga.certifications.evidenceHint')} required dir="ltr" value={f.evidence}
        onChange={(e) => set({ ...f, evidence: e.target.value })} error={errors.fieldError('evidence_reference')} />
      <TextField id={`${base}-is`} label={t('ga.field.issuer')} required value={f.issuer} onChange={(e) => set({ ...f, issuer: e.target.value })} error={errors.fieldError('issuer')} />
    </>
  );
}

const termsBody = (f: Terms, scope: string) => ({ level: f.level as PartnerCertification['level'], support_tiers: scope === 'support' ? f.tiers as PartnerCertification['support_tiers'] : [],
  valid_from: f.from, expires_on: f.until, evidence_reference: f.evidence.trim(), issuer: f.issuer.trim() });
const termsIds = (base: string) => ({ level: `${base}-lv`, support_tiers: `${base}-tiers`, valid_from: `${base}-from`, expires_on: `${base}-until`, evidence_reference: `${base}-ev`, issuer: `${base}-is` });

function Register({ countries, onDone }: { countries: Country[]; onDone: (id: string) => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const empty = { code: '', name: '', hq: '', registration: '', contact: '' };
  const [f, setF] = useState(empty);
  const created = useRef<string | null>(null);
  const ids = { code: 'ga-pn-code', legal_name: 'ga-pn-name', headquarters_country_id: 'ga-pn-hq', registration_reference: 'ga-pn-reg', contact_reference: 'ga-pn-contact' };
  return (
    <ActionForm triggerLabel={t('ga.partners.register')} title={t('ga.partners.register')} description={t('ga.partners.registerHint')} submitLabel={t('ga.partners.registerSubmit')}
      triggerVariant="primary" reason="optional" fields={ids} onOpen={() => { setF(empty); created.current = null; }}
      validate={() => ({
        code: /^[a-z][a-z0-9-]{2,39}$/.test(f.code) ? undefined : t('ga.partners.codeHint'), legal_name: f.name.trim().length >= 2 ? undefined : t('ga.form.required'),
        headquarters_country_id: f.hq ? undefined : t('ga.form.required'),
      })}
      onSubmit={async (reason) => {
        const r = await api.post('/global/partners', { body: { code: f.code, legal_name: f.name.trim(), headquarters_country_id: f.hq,
          ...(f.registration.trim() ? { registration_reference: f.registration.trim() } : {}), ...(f.contact.trim() ? { contact_reference: f.contact.trim() } : {}),
          ...(reason ? { reason } : {}) } });
        created.current = r.id;
        toast.show({ message: t('ga.partners.registered'), tone: 'success' });
      }} onDone={() => { if (created.current) onDone(created.current); }}>
      {(errors) => (
        <>
          <TextField id={ids.code} label={t('ga.field.code')} hint={t('ga.partners.codeHint')} required dir="ltr" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} error={errors.fieldError('code')} />
          <TextField id={ids.legal_name} label={t('ga.field.legalName')} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={errors.fieldError('legal_name')} />
          <Select id={ids.headquarters_country_id} label={t('ga.field.headquarters')} required value={f.hq} onChange={(e) => setF({ ...f, hq: e.target.value })} placeholder={t('ga.form.choose')}
            options={countries.map((c) => ({ value: c.id, label: c.name }))} error={errors.fieldError('headquarters_country_id')} />
          <TextField id={ids.registration_reference} label={t('ga.field.registrationReference')} dir="ltr" value={f.registration} onChange={(e) => setF({ ...f, registration: e.target.value })} error={errors.fieldError('registration_reference')} />
          <TextField id={ids.contact_reference} label={t('ga.field.contactReference')} hint={t('ga.partners.contactHint')} dir="ltr" value={f.contact} onChange={(e) => setF({ ...f, contact: e.target.value })} error={errors.fieldError('contact_reference')} />
        </>
      )}
    </ActionForm>
  );
}

function RunExpiry({ onDone }: { onDone: () => void }) {
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const toast = useToast();
  const [days, setDays] = useState('');
  return (
    <ActionForm triggerLabel={t('ga.expiry.run')} title={t('ga.expiry.run')} description={t('ga.expiry.runHint')} submitLabel={t('ga.expiry.runSubmit')} reason="none"
      fields={{ notice_days: 'ga-exp-days' }} onOpen={() => setDays('')}
      validate={() => ({ notice_days: /^\d+$/.test(days) && Number(days) >= 1 && Number(days) <= 365 ? undefined : t('ga.expiry.daysHint') })}
      onSubmit={async () => {
        const r = await api.post('/global/partner-certification-expiry/run', { body: { notice_days: Number(days) } });
        toast.show({ message: t('ga.expiry.ran', { expired: fmt.number(r.results.filter((x) => x.outcome === 'expired').length),
          expiring: fmt.number(r.results.filter((x) => x.outcome === 'expiring').length) }), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <TextField id="ga-exp-days" label={t('ga.field.noticeDays')} hint={t('ga.expiry.daysHint')} required inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)}
          error={errors.fieldError('notice_days')} />
      )}
    </ActionForm>
  );
}

/** Certifications that expire within a window, with the live arrangements each one supports. */
function Expiring({ partners }: { partners: Partner[] }) {
  const { api, role } = useSession();
  const { t, fmt } = useI18n();
  const [days, setDays] = useState<string>(String(EXPIRY_WINDOWS[1]));
  const loaded = useLoad(() => api.get('/global/partner-certification-expiry', { query: { within_days: Number(days) } }), [days]);
  const name = (id: string) => partners.find((p) => p.id === id)?.legal_name ?? id;
  return (
    <Section id="ga-expiry" title={t('ga.expiry.title')} actions={can.managePartners(role) && <RunExpiry onDone={loaded.reload} />}>
      <p>{t('ga.expiry.intro')}</p>
      <Select id="ga-exp-window" label={t('ga.expiry.window')} value={days} onChange={(e) => setDays(e.target.value)}
        options={EXPIRY_WINDOWS.map((d) => ({ value: String(d), label: t('ga.expiry.withinDays', { days: fmt.number(d) }) }))} />
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.expiry.caption')} rows={loaded.data?.items ?? []} rowKey={(c) => c.id} loading={loaded.loading} empty={t('ga.expiry.none')}
        columns={[
          { key: 'partner', header: t('ga.field.partner'), rowHeader: true, cell: (c) => <Link href={`/partners/${c.partner_id}`}>{name(c.partner_id)}</Link> },
          { key: 'holder', header: t('ga.field.holder'), cell: (c) => (c.engineer_id ? <Code>{c.engineer_id}</Code> : t('ga.certifications.organisation')) },
          { key: 'scope', header: t('ga.field.scope'), cell: (c) => t(`ga.partnerScope.${c.scope}`) },
          { key: 'status', header: t('ga.field.status'), cell: (c) => <StatusTag status={c.status} /> },
          { key: 'expires', header: t('ga.field.expiresOn'), cell: (c) => fmt.calendarDate(c.expires_on) },
          { key: 'days', header: t('ga.field.daysRemaining'), align: 'end', cell: (c) => (c.past_expiry ? t('ga.expiry.past') : fmt.number(c.days_remaining ?? 0)) },
          { key: 'live', header: t('ga.field.liveArrangements'), align: 'end', cell: (c) => <span data-live-arrangements={c.live_arrangements}>{fmt.number(c.live_arrangements)}</span> },
        ]} />
    </Section>
  );
}

/** The certified-partner registry (M15). Every staff role reads it; national administrators see the partners serving their country. */
export function Partners() {
  const { api, role } = useSession();
  const { t } = useI18n();
  const navigate = useNavigate();
  const [status, setStatus] = useState('');
  useEffect(() => { document.title = `${t('ga.nav.partners')} · ${t('ga.brand.title')}`; }, [t]);
  const refs = useLoad(async () => {
    const [countries, partners] = await Promise.all([all(api.paginate('/global/countries')), all(api.paginate('/global/partners'))]);
    return { countries, partners };
  }, []);
  const pages = useCursorPagination((cursor) => api.page('/global/partners', { query: { limit: 25, ...(status ? { status: status as Partner['status'] } : {}), ...(cursor ? { cursor } : {}) } }), [status]);
  const country = (id: string) => refs.data?.countries.find((c) => c.id === id);
  return (
    <div className="ga-page">
      <PageHeader title={t('ga.partners.title')} intro={t('ga.partners.intro')}
        actions={<>
          <Link href="/support-arrangements">{t('ga.nav.support')}</Link>
          {refs.data && can.managePartners(role) && <Register countries={refs.data.countries} onDone={(id) => navigate(`/partners/${id}`)} />}
        </>} />
      {refs.error !== null && <LoadError error={refs.error} onRetry={refs.reload} />}
      <Select id="ga-pn-filter" label={t('ga.partners.filter')} value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.rules.filterAll')}
        options={PARTNER_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} />
      {pages.error !== null && <LoadError error={pages.error} onRetry={pages.reload} />}
      <Table caption={t('ga.partners.caption')} rows={pages.items} rowKey={(r) => r.id} loading={pages.loading} pagination={pages.pagination} empty={t('ga.partners.none')}
        columns={[
          { key: 'name', header: t('ga.field.legalName'), rowHeader: true, cell: (r) => <Link href={`/partners/${r.id}`}>{r.legal_name}</Link> },
          { key: 'code', header: t('ga.field.code'), cell: (r) => <Code>{r.code}</Code> },
          { key: 'hq', header: t('ga.field.headquarters'), cell: (r) => country(r.headquarters_country_id)?.name ?? <Code>{r.headquarters_country_id}</Code> },
          { key: 'countries', header: t('ga.field.countriesServed'), cell: (r) => {
            const served = r.countries.filter((c) => c.status === 'active').map((c) => country(c.country_id)?.iso_code ?? c.country_id);
            return served.length ? <Code>{served.join(', ')}</Code> : '—';
          } },
          { key: 'terms', header: t('ga.field.agreement'), cell: (r) => <StatusTag status={r.commercial_terms_status} /> },
          { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
        ]} />
      {refs.data && <Expiring partners={refs.data.partners} />}
    </div>
  );
}

function Lifecycle({ partner, onDone }: { partner: Partner; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const [status, setStatus] = useState('');
  const next = PARTNER_NEXT[partner.status] ?? [];
  if (next.length === 0) return null;
  const b = `ga-pnl-${partner.id}`;
  return (
    <ActionForm triggerLabel={t('ga.partners.lifecycle')} title={t('ga.partners.lifecycle')} description={t('ga.partners.lifecycleHint')} submitLabel={t('ga.action.save')}
      tone={status === 'terminated' ? 'danger' : 'primary'} fields={{ status: b }} onOpen={() => setStatus('')} validate={() => ({ status: status ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => { await api.patch('/global/partners/{partnerId}', { path: { partnerId: partner.id }, body: { status: status as 'active', reason } }); }} onDone={onDone}>
      {(errors) => (
        <Select id={b} label={t('ga.field.newStatus')} required value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.form.choose')}
          options={next.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
      )}
    </ActionForm>
  );
}

/** The partner agreement: its reference and state only. Its terms are the owner's open decision and are never entered here. */
function Agreement({ partner, onDone }: { partner: Partner; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const init = () => ({ ref: partner.agreement_reference ?? '', status: partner.commercial_terms_status as string });
  const [f, setF] = useState(init);
  const b = `ga-pna-${partner.id}`;
  if (partner.commercial_terms_status === 'terminated') return null;
  return (
    <ActionForm triggerLabel={t('ga.partners.agreement')} title={t('ga.partners.agreement')} description={t('ga.partners.agreementHint')} submitLabel={t('ga.action.save')}
      fields={{ commercial_terms_status: `${b}-s`, agreement_reference: `${b}-r` }} onOpen={() => setF(init())}
      validate={() => ({ agreement_reference: f.status !== 'none' && f.ref.trim().length < 3 ? t('ga.partners.agreementRefRequired') : undefined })}
      onSubmit={async (reason) => {
        await api.put('/global/partners/{partnerId}/agreement', { path: { partnerId: partner.id },
          body: { agreement_reference: f.ref.trim() || null, commercial_terms_status: f.status as Partner['commercial_terms_status'], reason } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={`${b}-s`} label={t('ga.field.agreementState')} required value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}
            options={TERMS_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('commercial_terms_status')} />
          <TextField id={`${b}-r`} label={t('ga.field.agreementReference')} dir="ltr" value={f.ref} onChange={(e) => setF({ ...f, ref: e.target.value })} error={errors.fieldError('agreement_reference')} />
        </>
      )}
    </ActionForm>
  );
}

function AddCountry({ partner, countries, onDone }: { partner: Partner; countries: Country[]; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const [country, setCountry] = useState('');
  const known = new Set(partner.countries.map((c) => c.country_id));
  const options = countries.filter((c) => !known.has(c.id) && c.status !== 'withdrawn');
  if (options.length === 0) return null;
  return (
    <ActionForm triggerLabel={t('ga.partners.addCountry')} title={t('ga.partners.addCountry')} description={t('ga.partners.addCountryHint')} submitLabel={t('ga.partners.addCountry')}
      reason="optional" fields={{ countryId: 'ga-pnc-new' }} onOpen={() => setCountry('')} validate={() => ({ countryId: country ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => { await api.put('/global/partners/{partnerId}/countries/{countryId}', { path: { partnerId: partner.id, countryId: country }, body: { status: 'active', ...(reason ? { reason } : {}) } }); }}
      onDone={onDone}>
      {(errors) => (
        <Select id="ga-pnc-new" label={t('ga.field.country')} required value={country} onChange={(e) => setCountry(e.target.value)} placeholder={t('ga.form.choose')}
          options={options.map((c) => ({ value: c.id, label: c.name }))} error={errors.fieldError('countryId')} />
      )}
    </ActionForm>
  );
}

function CountryToggle({ partnerId, countryId, status, onDone }: { partnerId: string; countryId: string; status: string; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const to = status === 'active' ? 'withdrawn' : 'active';
  return (
    <ActionForm triggerLabel={to === 'withdrawn' ? t('ga.partners.withdrawCountry') : t('ga.partners.restoreCountry')} triggerVariant="secondary"
      title={to === 'withdrawn' ? t('ga.partners.withdrawCountry') : t('ga.partners.restoreCountry')} description={t('ga.partners.withdrawCountryHint')}
      submitLabel={t('ga.action.save')} tone={to === 'withdrawn' ? 'danger' : 'primary'}
      onSubmit={async (reason) => { await api.put('/global/partners/{partnerId}/countries/{countryId}', { path: { partnerId, countryId }, body: { status: to, reason } }); }} onDone={onDone} />
  );
}

function Enrol({ partnerId, onDone }: { partnerId: string; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const [f, setF] = useState({ name: '', ref: '' });
  const ids = { display_name: 'ga-pne-name', partner_staff_reference: 'ga-pne-ref' };
  return (
    <ActionForm triggerLabel={t('ga.engineers.enrol')} title={t('ga.engineers.enrol')} description={t('ga.engineers.enrolHint')} submitLabel={t('ga.engineers.enrol')}
      reason="optional" fields={ids} onOpen={() => setF({ name: '', ref: '' })}
      validate={() => ({ display_name: f.name.trim().length >= 2 ? undefined : t('ga.form.required'),
        partner_staff_reference: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(f.ref) ? undefined : t('ga.engineers.refHint') })}
      onSubmit={async (reason) => { await api.post('/global/partners/{partnerId}/engineers', { path: { partnerId }, body: { display_name: f.name.trim(), partner_staff_reference: f.ref, ...(reason ? { reason } : {}) } }); }}
      onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.display_name} label={t('ga.field.name')} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={errors.fieldError('display_name')} />
          <TextField id={ids.partner_staff_reference} label={t('ga.field.staffReference')} hint={t('ga.engineers.refHint')} required dir="ltr" value={f.ref}
            onChange={(e) => setF({ ...f, ref: e.target.value })} error={errors.fieldError('partner_staff_reference')} />
        </>
      )}
    </ActionForm>
  );
}

function EngineerStatus({ engineer, onDone }: { engineer: PartnerEngineer; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const [status, setStatus] = useState('');
  const next = ENGINEER_NEXT[engineer.status] ?? [];
  if (next.length === 0) return null;
  const b = `ga-pnes-${engineer.id}`;
  return (
    <ActionForm triggerLabel={t('ga.action.change')} triggerVariant="secondary" title={t('ga.engineers.change', { name: engineer.display_name })} submitLabel={t('ga.action.save')}
      fields={{ status: b }} onOpen={() => setStatus('')} validate={() => ({ status: status ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => { await api.patch('/global/partner-engineers/{engineerId}', { path: { engineerId: engineer.id }, body: { status: status as 'active', reason } }); }} onDone={onDone}>
      {(errors) => (
        <Select id={b} label={t('ga.field.newStatus')} required value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.form.choose')}
          options={next.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
      )}
    </ActionForm>
  );
}

function Propose({ partnerId, engineers, onDone }: { partnerId: string; engineers: PartnerEngineer[]; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const [holder, setHolder] = useState('');
  const [scope, setScope] = useState('');
  const [f, setF] = useState<Terms>(emptyTerms);
  const base = 'ga-pcp';
  return (
    <ActionForm triggerLabel={t('ga.certifications.propose')} title={t('ga.certifications.propose')} description={t('ga.certifications.proposeHint')} submitLabel={t('ga.certifications.proposeSubmit')}
      reason="optional" fields={{ engineer_id: `${base}-h`, scope: `${base}-sc`, ...termsIds(base) }} onOpen={() => { setHolder(''); setScope(''); setF(emptyTerms); }}
      validate={() => ({ scope: scope ? undefined : t('ga.form.required'), ...termsErrors(t, f, scope) })}
      onSubmit={async (reason) => {
        await api.post('/global/partner-certifications', { body: { partner_id: partnerId, ...(holder ? { engineer_id: holder } : {}), scope: scope as PartnerCertification['scope'],
          ...termsBody(f, scope), ...(reason ? { reason } : {}) } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={`${base}-h`} label={t('ga.field.holder')} value={holder} onChange={(e) => setHolder(e.target.value)}
            options={[{ value: '', label: t('ga.certifications.organisation') }, ...engineers.filter((g) => g.status === 'active').map((g) => ({ value: g.id, label: `${g.display_name} · ${g.partner_staff_reference}` }))]}
            error={errors.fieldError('engineer_id')} />
          <Select id={`${base}-sc`} label={t('ga.field.scope')} required value={scope} onChange={(e) => setScope(e.target.value)} placeholder={t('ga.form.choose')}
            options={SCOPES.map((s) => ({ value: s, label: t(`ga.partnerScope.${s}`) }))} error={errors.fieldError('scope')} />
          <TermsFields base={base} f={f} set={setF} scope={scope} errors={errors} />
        </>
      )}
    </ActionForm>
  );
}

function Renew({ certification, onDone }: { certification: PartnerCertification; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const init = (): Terms => ({ ...emptyTerms, level: certification.level, tiers: [...certification.support_tiers], issuer: certification.issuer });
  const [f, setF] = useState<Terms>(init);
  const base = `ga-pcr-${certification.id}`;
  return (
    <ActionForm triggerLabel={t('ga.certifications.action.renew')} triggerVariant="secondary" title={t('ga.certifications.renewTitle')} description={t('ga.certifications.renewHint')}
      submitLabel={t('ga.certifications.proposeSubmit')} reason="optional" fields={termsIds(base)} onOpen={() => setF(init())}
      validate={() => termsErrors(t, f, certification.scope)}
      onSubmit={async (reason) => {
        await api.post('/global/partner-certifications/{certificationId}/renew', { path: { certificationId: certification.id }, body: { ...termsBody(f, certification.scope), ...(reason ? { reason } : {}) } });
      }} onDone={onDone}>
      {(errors) => <TermsFields base={base} f={f} set={setF} scope={certification.scope} errors={errors} />}
    </ActionForm>
  );
}

function CertificationStep({ certification, action, onDone }: { certification: PartnerCertification; action: Exclude<CertificationAction, 'renew'>; onDone: () => void }) {
  const { api, operatorId } = useSession();
  const { t } = useI18n();
  // Two-person rule: the console says so before the API refuses (the API still decides).
  const own = (action === 'issue' && certification.proposed_by === operatorId) || (action === 'reinstate' && certification.suspended_by === operatorId);
  return (
    <ActionForm triggerLabel={t(`ga.certifications.action.${action}`)} triggerVariant="secondary" title={t(`ga.certifications.action.${action}`)}
      description={own ? t('ga.certifications.secondPerson') : t(`ga.certifications.hint.${action}`)} disabled={own}
      tone={action === 'revoke' || action === 'suspend' || action === 'withdraw' ? 'danger' : 'primary'} submitLabel={t(`ga.certifications.action.${action}`)}
      onSubmit={async (reason) => { await api.post(`/global/partner-certifications/{certificationId}/${action}`, { path: { certificationId: certification.id }, body: { reason } }); }}
      onDone={onDone} />
  );
}

export function PartnerPage() {
  const { partnerId = '' } = useParams();
  const { api, role } = useSession();
  const { t, fmt } = useI18n();
  const loaded = useLoad(async () => {
    const [partner, countries, engineers, certifications] = await Promise.all([
      api.get('/global/partners/{partnerId}', { path: { partnerId } }), all(api.paginate('/global/countries')),
      all(api.paginate('/global/partners/{partnerId}/engineers', { path: { partnerId } })),
      all(api.paginate('/global/partner-certifications', { query: { partner_id: partnerId } })),
    ]);
    return { partner, countries, engineers, certifications };
  }, [partnerId]);
  const changes = useCursorPagination((cursor) => api.page('/global/partners/{partnerId}/changes', { path: { partnerId }, query: { limit: 20, ...(cursor ? { cursor } : {}) } }),
    [partnerId, loaded.data?.partner.updated_at, loaded.data?.certifications.length, loaded.data?.engineers.length]);
  const p = loaded.data?.partner;
  const title = p?.legal_name ?? t('ga.partners.one');
  useEffect(() => { document.title = `${title} · ${t('ga.brand.title')}`; }, [title, t]);
  const reload = () => { loaded.reload(); changes.reload(); };
  const country = (id: string) => loaded.data?.countries.find((c) => c.id === id);
  const engineer = (id?: string | null) => (id ? loaded.data?.engineers.find((g) => g.id === id) : undefined);
  const manage = can.managePartners(role);
  return (
    <div className="ga-page" aria-busy={loaded.loading}>
      <PageHeader title={title} crumbs={[{ label: t('ga.nav.partners'), href: '/partners' }, { label: title }]} intro={p && <StatusTag status={p.status} />}
        actions={p && <>
          {manage && <Lifecycle partner={p} onDone={reload} />}
          {can.commercial(role) && <Agreement partner={p} onDone={reload} />}
          <Link href={`/support-arrangements?partner=${p.id}`}>{t('ga.partners.arrangements')}</Link>
        </>} />
      {loaded.loading && !p && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {p && loaded.data && (
        <>
          <Section id="ga-pn-facts" title={t('ga.partners.facts')}>
            <Facts items={[
              { label: t('ga.field.code'), value: <Code>{p.code}</Code> },
              { label: t('ga.field.headquarters'), value: country(p.headquarters_country_id)?.name ?? <Code>{p.headquarters_country_id}</Code> },
              { label: t('ga.field.registrationReference'), value: p.registration_reference ? <Code>{p.registration_reference}</Code> : null },
              { label: t('ga.field.contactReference'), value: p.contact_reference },
              { label: t('ga.field.agreementState'), value: <StatusTag status={p.commercial_terms_status} /> },
              { label: t('ga.field.agreementReference'), value: p.agreement_reference ? <Code>{p.agreement_reference}</Code> : null },
              { label: t('ga.field.commercialTerms'), value: t('ga.partners.termsOpen') },
              { label: t('ga.field.statusReason'), value: p.status_reason },
              { label: t('ga.field.registeredAt'), value: p.created_at ? fmt.dateTime(p.created_at, 'medium', 'short') : null },
            ]} />
          </Section>
          <Section id="ga-pn-countries" title={t('ga.partners.countries')} actions={manage && <AddCountry partner={p} countries={loaded.data.countries} onDone={reload} />}>
            <Table caption={t('ga.partners.countriesCaption')} rows={p.countries} rowKey={(c) => c.country_id} empty={t('ga.partners.noCountries')}
              columns={[
                { key: 'country', header: t('ga.field.country'), rowHeader: true, cell: (c) => country(c.country_id)?.name ?? <Code>{c.country_id}</Code> },
                { key: 'status', header: t('ga.field.status'), cell: (c) => <StatusTag status={c.status} /> },
                { key: 'added', header: t('ga.field.addedAt'), cell: (c) => (c.added_at ? fmt.dateTime(c.added_at, 'medium', 'short') : '—') },
                ...(manage && p.status !== 'terminated' ? [{ key: 'act', header: t('ga.field.actions'), cell: (c: (typeof p.countries)[number]) =>
                  <CountryToggle partnerId={p.id} countryId={c.country_id} status={c.status} onDone={reload} /> }] : []),
              ]} />
          </Section>
          <Section id="ga-pn-engineers" title={t('ga.engineers.title')} actions={manage && p.status !== 'terminated' && <Enrol partnerId={p.id} onDone={reload} />}>
            <Table caption={t('ga.engineers.caption')} rows={loaded.data.engineers} rowKey={(g) => g.id} empty={t('ga.engineers.none')}
              columns={[
                { key: 'name', header: t('ga.field.name'), rowHeader: true, cell: (g) => g.display_name },
                { key: 'ref', header: t('ga.field.staffReference'), cell: (g) => <Code>{g.partner_staff_reference}</Code> },
                { key: 'status', header: t('ga.field.status'), cell: (g) => <StatusTag status={g.status} /> },
                ...(manage ? [{ key: 'act', header: t('ga.field.actions'), cell: (g: PartnerEngineer) => <EngineerStatus engineer={g} onDone={reload} /> }] : []),
              ]} />
          </Section>
          <Section id="ga-pn-certs" title={t('ga.certifications.title')}
            actions={manage && p.status !== 'terminated' && <Propose partnerId={p.id} engineers={loaded.data.engineers} onDone={reload} />}>
            <Table caption={t('ga.certifications.caption')} rows={loaded.data.certifications} rowKey={(c) => c.id} empty={t('ga.certifications.none')}
              columns={[
                { key: 'holder', header: t('ga.field.holder'), rowHeader: true, cell: (c) => engineer(c.engineer_id)?.display_name ?? (c.engineer_id ? <Code>{c.engineer_id}</Code> : t('ga.certifications.organisation')) },
                { key: 'scope', header: t('ga.field.scope'), cell: (c) => t(`ga.partnerScope.${c.scope}`) },
                { key: 'level', header: t('ga.field.level'), cell: (c) => t(`ga.partnerLevel.${c.level}`) },
                { key: 'tiers', header: t('ga.field.supportTiers'), cell: (c) => (c.support_tiers.length ? c.support_tiers.map((x) => t(`ga.supportTier.${x}`)).join(', ') : '—') },
                { key: 'valid', header: t('ga.field.validity'), cell: (c) => `${fmt.calendarDate(c.valid_from)} – ${fmt.calendarDate(c.expires_on)}` },
                { key: 'evidence', header: t('ga.field.evidenceReference'), cell: (c) => <Code>{c.evidence_reference}</Code> },
                { key: 'status', header: t('ga.field.status'), cell: (c) => <span data-certification-status={c.status}><StatusTag status={c.status} /></span> },
                ...(manage ? [{ key: 'act', header: t('ga.field.actions'), cell: (c: PartnerCertification) => (
                  <span className="ga-actions">
                    {(CERTIFICATION_ACTIONS[c.status] ?? []).map((a) => (a === 'renew'
                      ? <Renew key={a} certification={c} onDone={reload} />
                      : <CertificationStep key={a} certification={c} action={a} onDone={reload} />))}
                  </span>
                ) }] : []),
              ]} />
          </Section>
          <Section id="ga-pn-changes" title={t('ga.partners.changes')}>
            {changes.error !== null && <LoadError error={changes.error} onRetry={changes.reload} />}
            <Table caption={t('ga.partners.changesCaption')} rows={changes.items} rowKey={(c) => String(c.id)} loading={changes.loading} pagination={changes.pagination} empty={t('ga.history.none')}
              columns={[
                { key: 'at', header: t('ga.field.at'), rowHeader: true, cell: (c) => fmt.dateTime(c.occurred_at, 'medium', 'short') },
                { key: 'object', header: t('ga.field.object'), cell: (c) => t(`ga.partnerObject.${c.object_type}`) },
                { key: 'type', header: t('ga.field.change'), cell: (c) => t(`ga.changeType.${c.change_type}`) },
                { key: 'status', header: t('ga.field.status'), cell: (c) => (c.to_status ? <>{c.from_status ? <><StatusTag status={c.from_status} /> → </> : null}<StatusTag status={c.to_status} /></> : '—') },
                { key: 'fields', header: t('ga.field.changedFields'), cell: (c) => (c.changed_fields.length ? <Code>{c.changed_fields.join(', ')}</Code> : '—') },
                { key: 'reason', header: t('ga.field.reason'), cell: (c) => c.reason ?? '—' },
                { key: 'by', header: t('ga.field.changedBy'), cell: (c) => (c.actor_id ? <Code>{c.actor_id}</Code> : '—') },
              ]} />
          </Section>
        </>
      )}
    </div>
  );
}
