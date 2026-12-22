import { Checkbox, DateField, Select, StatusTag, Table, TextArea, TextField, useI18n, useToast } from '@thyron/ui';
import { FALLBACK_LANGUAGE } from '@thyron/web-core';
import { useState } from 'react';
import { useSession } from '../../app/session.js';
import { ActionForm } from '../../components/ActionForm.js';
import { Code, Facts, Loading, Section } from '../../components/Layout.js';
import { LoadError } from '../../components/Problem.js';
import { graceEnds, licenceStanding } from '../../lib/licence.js';
import { all, splitList, todayIn, useLoad } from '../../lib/load.js';
import type { Contract, Licence, LicenceTerms, ModuleEntitlement, ServiceModule, Tenant } from '../../lib/types.js';
import { EDITIONS } from '../Tenants.js';

const CONTRACT_TYPES = ['master_services', 'programme', 'agency_partner', 'enterprise', 'pilot'] as const;
const AUTHORITIES = ['commercial_management', 'commercial_and_legal', 'executive_and_legal', 'board_or_delegated', 'board', 'executive_legal_security'] as const;
const CONTRACT_NEXT: Record<string, string[]> = {
  draft: ['negotiation', 'signed', 'terminated'], negotiation: ['signed', 'terminated'], signed: ['active', 'terminated'], active: ['expired', 'terminated'], expired: [], terminated: [],
};
const DEPLOYMENT_MODELS = ['vendor_operated', 'customer_operated', 'hybrid'] as const;

/** Minor units of a currency (ISO 4217), from the platform's own number formatting. */
function minorDigits(currency: string): number {
  try { return new Intl.NumberFormat(FALLBACK_LANGUAGE, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { return 2; }
}

/** An amount typed in major units ("1250.50") as minor units, for a currency. */
function toMinor(text: string, currency: string): number | null {
  const s = text.trim().replace(/\s/g, '');
  if (!/^\d+([.,]\d+)?$/.test(s)) return null;
  const digits = minorDigits(currency);
  const [whole, frac = ''] = s.split(/[.,]/);
  if (frac.length > digits) return null;
  return Number(whole) * 10 ** digits + Number(frac.padEnd(digits, '0') || 0);
}

function RecordContract({ tenant, onDone }: { tenant: Tenant; onDone: () => void }) {
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const toast = useToast();
  const empty = { reference: '', type: '', authority: '', status: '', start: '', end: '' };
  const [f, setF] = useState(empty);
  const ids = { reference: 'ga-ct-ref', contract_type: 'ga-ct-type', approval_authority: 'ga-ct-auth', status: 'ga-ct-status', term_start: 'ga-ct-start', term_end: 'ga-ct-end' };
  return (
    <ActionForm triggerLabel={t('ga.contracts.record')} title={t('ga.contracts.recordTitle', { name: tenant.legal_name })} description={t('ga.contracts.currencyFromEnvironment')}
      submitLabel={t('ga.contracts.recordSubmit')} triggerVariant="primary" reason="none" fields={ids} onOpen={() => setF(empty)}
      validate={() => ({
        reference: f.reference.trim() ? undefined : t('ga.form.required'), contract_type: f.type ? undefined : t('ga.form.required'),
        approval_authority: f.authority ? undefined : t('ga.form.required'), term_end: f.start && f.end && f.end <= f.start ? t('ga.rules.untilAfterFrom') : undefined,
      })}
      onSubmit={async () => {
        // No currency is sent: the database takes the customer's national environment's currency (migration 0027).
        const c = await api.post('/global/contracts', { body: { tenant_id: tenant.id, reference: f.reference.trim(), contract_type: f.type as Contract['contract_type'],
          approval_authority: f.authority as NonNullable<Contract['approval_authority']>, ...(f.status ? { status: f.status as 'draft' } : {}),
          ...(f.start ? { term_start: f.start } : {}), ...(f.end ? { term_end: f.end } : {}) } });
        toast.show({ message: t('ga.contracts.recorded', { reference: c.reference, currency: `${c.currency} (${fmt.displayName(c.currency, 'currency')})` }), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.reference} label={t('ga.field.reference')} required dir="ltr" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} error={errors.fieldError('reference')} />
          <Select id={ids.contract_type} label={t('ga.field.contractType')} required value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} placeholder={t('ga.form.choose')}
            options={CONTRACT_TYPES.map((x) => ({ value: x, label: t(`ga.contractType.${x}`) }))} error={errors.fieldError('contract_type')} />
          <Select id={ids.approval_authority} label={t('ga.field.approvalAuthority')} required value={f.authority} onChange={(e) => setF({ ...f, authority: e.target.value })} placeholder={t('ga.form.choose')}
            options={AUTHORITIES.map((x) => ({ value: x, label: t(`ga.authority.${x}`) }))} error={errors.fieldError('approval_authority')} />
          <Select id={ids.status} label={t('ga.field.status')} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} placeholder={t('ga.form.platformDefault')}
            options={['draft', 'negotiation'].map((x) => ({ value: x, label: t(`ui.status.${x}`) }))} error={errors.fieldError('status')} />
          <DateField id={ids.term_start} label={t('ga.field.termStart')} value={f.start} onChange={(v) => setF({ ...f, start: v })} error={errors.fieldError('term_start')} />
          <DateField id={ids.term_end} label={t('ga.field.termEnd')} value={f.end} onChange={(v) => setF({ ...f, end: v })} error={errors.fieldError('term_end')} />
        </>
      )}
    </ActionForm>
  );
}

function ChangeContract({ contract, onDone }: { contract: Contract; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const next = CONTRACT_NEXT[contract.status] ?? [];
  const signedTerms = ['signed', 'active', 'expired', 'terminated'].includes(contract.status);
  const init = () => ({ status: '', approvedBy: '', value: '', start: contract.term_start ?? '', end: contract.term_end ?? '' });
  const [f, setF] = useState(init);
  const b = `ga-cc-${contract.id}`;
  const ids = { status: `${b}-s`, approved_by: `${b}-a`, total_contract_value_minor: `${b}-v`, term_start: `${b}-ts`, term_end: `${b}-te` };
  if (next.length === 0) return null;
  return (
    <ActionForm triggerLabel={t('ga.action.change')} title={t('ga.contracts.changeTitle', { reference: contract.reference })} description={t('ga.contracts.changeHint')}
      submitLabel={t('ga.action.save')} fields={ids} onOpen={() => setF(init())}
      validate={() => ({
        approved_by: f.status === 'signed' && !f.approvedBy.trim() ? t('ga.contracts.approvedByRequired') : undefined,
        total_contract_value_minor: f.value && toMinor(f.value, contract.currency) === null ? t('ga.contracts.valueInvalid') : undefined,
      })}
      onSubmit={async (reason) => {
        const minor = f.value ? toMinor(f.value, contract.currency) : null;
        await api.patch('/global/contracts/{contractId}', { path: { contractId: contract.id }, body: { reason,
          ...(f.status ? { status: f.status as 'signed' } : {}), ...(f.approvedBy.trim() ? { approved_by: f.approvedBy.trim() } : {}),
          ...(!signedTerms && minor !== null ? { total_contract_value_minor: minor } : {}),
          ...(!signedTerms && f.start && f.start !== contract.term_start ? { term_start: f.start } : {}),
          ...(!signedTerms && f.end && f.end !== contract.term_end ? { term_end: f.end } : {}) } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.status} label={t('ga.field.newStatus')} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} placeholder={t('ga.form.noChange')}
            options={next.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
          <TextField id={ids.approved_by} label={t('ga.field.approvedBy')} hint={t('ga.contracts.approvedByHint')} value={f.approvedBy} onChange={(e) => setF({ ...f, approvedBy: e.target.value })} error={errors.fieldError('approved_by')} />
          {!signedTerms && (
            <>
              <TextField id={ids.total_contract_value_minor} label={t('ga.contracts.value', { currency: contract.currency })} hint={t('ga.contracts.valueHint', { currency: contract.currency })}
                inputMode="decimal" dir="ltr" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} error={errors.fieldError('total_contract_value_minor')} />
              <DateField id={ids.term_start} label={t('ga.field.termStart')} value={f.start} onChange={(v) => setF({ ...f, start: v })} error={errors.fieldError('term_start')} />
              <DateField id={ids.term_end} label={t('ga.field.termEnd')} value={f.end} onChange={(v) => setF({ ...f, end: v })} error={errors.fieldError('term_end')} />
            </>
          )}
          {signedTerms && <p className="thy-field__hint">{t('ga.contracts.signedFixed')}</p>}
        </>
      )}
    </ActionForm>
  );
}

function IssueLicence({ tenant, contracts, onDone }: { tenant: Tenant; contracts: Contract[]; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const signed = contracts.filter((c) => c.status === 'signed' || c.status === 'active');
  const empty = { contract: '', model: '', edition: tenant.edition as string, entity: tenant.legal_name, scope: '', months: '', start: '', exclusive: false, transferable: false };
  const [f, setF] = useState(empty);
  const ids = { contract_id: 'ga-li-c', licence_model: 'ga-li-m', edition: 'ga-li-e', licensed_entity: 'ga-li-ent', licensed_version_scope: 'ga-li-scope', term_months: 'ga-li-months', term_start: 'ga-li-start' };
  return (
    <ActionForm triggerLabel={t('ga.licences.issue')} title={t('ga.licences.issue')} description={t('ga.licences.issueHint')} submitLabel={t('ga.licences.issueSubmit')} reason="none"
      fields={ids} disabled={signed.length === 0} onOpen={() => setF(empty)}
      validate={() => ({
        contract_id: f.contract ? undefined : t('ga.form.required'), licence_model: f.model ? undefined : t('ga.form.required'),
        licensed_entity: f.entity.trim() ? undefined : t('ga.form.required'), term_start: f.start ? undefined : t('ga.form.required'),
        term_months: f.model === 'subscription' && !f.months ? t('ga.form.required') : undefined,
        licensed_version_scope: f.model === 'perpetual' && !f.scope.trim() ? t('ga.form.required') : undefined,
      })}
      onSubmit={async () => {
        await api.post('/global/licences', { body: { contract_id: f.contract, licence_model: f.model as Licence['licence_model'], edition: f.edition as Licence['edition'],
          licensed_entity: f.entity.trim(), term_start: f.start, exclusive: f.exclusive, transferable: f.transferable,
          ...(f.model === 'subscription' ? { term_months: Number(f.months) as 12 } : { licensed_version_scope: f.scope.trim() }) } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.contract_id} label={t('ga.field.contract')} required value={f.contract} onChange={(e) => setF({ ...f, contract: e.target.value })} placeholder={t('ga.form.choose')}
            options={signed.map((c) => ({ value: c.id, label: `${c.reference} (${t(`ui.status.${c.status}`)})` }))} error={errors.fieldError('contract_id')} />
          <Select id={ids.licence_model} label={t('ga.field.licenceModel')} required value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} placeholder={t('ga.form.choose')}
            options={['subscription', 'perpetual'].map((x) => ({ value: x, label: t(`ga.licenceModel.${x}`) }))} error={errors.fieldError('licence_model')} />
          <Select id={ids.edition} label={t('ga.field.edition')} required value={f.edition} onChange={(e) => setF({ ...f, edition: e.target.value })}
            options={EDITIONS.map((x) => ({ value: x, label: t(`ga.edition.${x}`) }))} error={errors.fieldError('edition')} />
          <TextField id={ids.licensed_entity} label={t('ga.field.licensedEntity')} required value={f.entity} onChange={(e) => setF({ ...f, entity: e.target.value })} error={errors.fieldError('licensed_entity')} />
          {f.model === 'subscription' && <Select id={ids.term_months} label={t('ga.field.termMonths')} required value={f.months} onChange={(e) => setF({ ...f, months: e.target.value })} placeholder={t('ga.form.choose')}
            options={['12', '36', '60'].map((m) => ({ value: m, label: t('ga.licences.months', { months: Number(m) }) }))} error={errors.fieldError('term_months')} />}
          {f.model === 'perpetual' && <TextField id={ids.licensed_version_scope} label={t('ga.field.versionScope')} required dir="ltr" value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })} error={errors.fieldError('licensed_version_scope')} />}
          <DateField id={ids.term_start} label={t('ga.field.termStart')} required value={f.start} onChange={(v) => setF({ ...f, start: v })} error={errors.fieldError('term_start')} />
          <Checkbox label={t('ga.field.exclusive')} checked={f.exclusive} onChange={(e) => setF({ ...f, exclusive: e.target.checked })} />
          <Checkbox label={t('ga.field.transferable')} checked={f.transferable} onChange={(e) => setF({ ...f, transferable: e.target.checked })} />
        </>
      )}
    </ActionForm>
  );
}

function LicenceStatus({ licence, onDone }: { licence: Licence; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const next = licence.status === 'pending' ? ['active', 'terminated'] : licence.status === 'active' ? ['suspended', 'terminated'] : licence.status === 'suspended' ? ['active', 'terminated'] : [];
  const [status, setStatus] = useState('');
  if (next.length === 0) return null;
  const b = `ga-ls-${licence.id}`;
  return (
    <ActionForm triggerLabel={t('ga.licences.changeStatus')} title={t('ga.licences.changeStatus')} submitLabel={t('ga.action.save')} tone="danger" fields={{ status: b }}
      onOpen={() => setStatus('')} validate={() => ({ status: status ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => { await api.patch('/global/licences/{licenceId}', { path: { licenceId: licence.id }, body: { status: status as 'active', reason } }); }} onDone={onDone}>
      {(errors) => (
        <Select id={b} label={t('ga.field.newStatus')} required value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.form.choose')}
          options={next.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
      )}
    </ActionForm>
  );
}

function TermsForm({ licence, terms, onDone }: { licence: Licence; terms: LicenceTerms | null; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const init = () => ({ jurisdictions: (terms?.jurisdictions ?? []).join(', '), environments: String(terms?.environments ?? 1), users: String(terms?.institutional_users ?? ''),
    accounts: String(terms?.connected_accounts ?? 0), rpm: String(terms?.api_requests_per_minute ?? ''), model: terms?.deployment_model ?? '',
    support: terms?.support_entitlement ?? '', audit: terms?.audit_rights ?? '', renewal: terms?.renewal_terms ?? '' });
  const [f, setF] = useState(init);
  const b = `ga-lt-${licence.id}`;
  const ids = { jurisdictions: `${b}-j`, environments: `${b}-e`, institutional_users: `${b}-u`, connected_accounts: `${b}-a`, api_requests_per_minute: `${b}-r`,
    deployment_model: `${b}-m`, support_entitlement: `${b}-s`, audit_rights: `${b}-au`, renewal_terms: `${b}-rt` };
  const int = (s: string) => (/^\d+$/.test(s) ? Number(s) : null);
  return (
    <ActionForm triggerLabel={terms ? t('ga.licences.changeTerms') : t('ga.licences.recordTerms')} title={t('ga.licences.termsTitle')} description={t('ga.licences.termsHint')}
      submitLabel={t('ga.action.save')} fields={ids} onOpen={() => setF(init())}
      validate={() => ({
        jurisdictions: splitList(f.jurisdictions).length ? undefined : t('ga.form.required'), environments: int(f.environments) ? undefined : t('ga.form.number'),
        institutional_users: int(f.users) !== null ? undefined : t('ga.form.number'), connected_accounts: int(f.accounts) !== null ? undefined : t('ga.form.number'),
        api_requests_per_minute: !f.rpm || int(f.rpm) !== null ? undefined : t('ga.form.number'), deployment_model: f.model ? undefined : t('ga.form.required'),
        support_entitlement: f.support.trim().length >= 2 ? undefined : t('ga.form.required'), audit_rights: f.audit.trim().length >= 2 ? undefined : t('ga.form.required'),
      })}
      onSubmit={async (reason) => {
        await api.put('/global/licences/{licenceId}/terms', { path: { licenceId: licence.id }, body: {
          jurisdictions: splitList(f.jurisdictions), environments: int(f.environments)!, institutional_users: int(f.users)!, connected_accounts: int(f.accounts)!,
          ...(f.rpm ? { api_requests_per_minute: int(f.rpm)! } : {}), deployment_model: f.model as LicenceTerms['deployment_model'],
          support_entitlement: f.support.trim(), audit_rights: f.audit.trim(), renewal_terms: f.renewal.trim() || null, reason } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.jurisdictions} label={t('ga.field.jurisdictions')} hint={t('ga.licences.jurisdictionsHint')} required dir="ltr" value={f.jurisdictions} onChange={(e) => setF({ ...f, jurisdictions: e.target.value })} error={errors.fieldError('jurisdictions')} />
          <TextField id={ids.environments} label={t('ga.field.environments')} required inputMode="numeric" dir="ltr" value={f.environments} onChange={(e) => setF({ ...f, environments: e.target.value })} error={errors.fieldError('environments')} />
          <TextField id={ids.institutional_users} label={t('ga.field.institutionalUsers')} required inputMode="numeric" dir="ltr" value={f.users} onChange={(e) => setF({ ...f, users: e.target.value })} error={errors.fieldError('institutional_users')} />
          <TextField id={ids.connected_accounts} label={t('ga.field.connectedAccounts')} inputMode="numeric" dir="ltr" value={f.accounts} onChange={(e) => setF({ ...f, accounts: e.target.value })} error={errors.fieldError('connected_accounts')} />
          <TextField id={ids.api_requests_per_minute} label={t('ga.field.apiRate')} hint={t('ga.form.platformDefault')} inputMode="numeric" dir="ltr" value={f.rpm} onChange={(e) => setF({ ...f, rpm: e.target.value })} error={errors.fieldError('api_requests_per_minute')} />
          <Select id={ids.deployment_model} label={t('ga.field.deploymentModel')} required value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} placeholder={t('ga.form.choose')}
            options={DEPLOYMENT_MODELS.map((m) => ({ value: m, label: t(`ga.deploymentModel.${m}`) }))} error={errors.fieldError('deployment_model')} />
          <TextArea id={ids.support_entitlement} label={t('ga.field.support')} required value={f.support} onChange={(e) => setF({ ...f, support: e.target.value })} error={errors.fieldError('support_entitlement')} />
          <TextArea id={ids.audit_rights} label={t('ga.field.auditRights')} required value={f.audit} onChange={(e) => setF({ ...f, audit: e.target.value })} error={errors.fieldError('audit_rights')} />
          <TextArea id={ids.renewal_terms} label={t('ga.field.renewalTerms')} value={f.renewal} onChange={(e) => setF({ ...f, renewal: e.target.value })} error={errors.fieldError('renewal_terms')} />
        </>
      )}
    </ActionForm>
  );
}

function LicenceCard({ licence, contract, onDone }: { licence: Licence; contract?: Contract; onDone: () => void }) {
  const { api } = useSession();
  const { t, fmt, locale } = useI18n();
  const terms = useLoad(() => api.get('/global/licences/{licenceId}/terms', { path: { licenceId: licence.id } }).catch((e: unknown) => {
    if ((e as { status?: number }).status === 404) return null;
    throw e;
  }), [licence.id]);
  const standing = licenceStanding(licence.term_start, licence.term_end, todayIn(locale.timeZone));
  const tm = terms.data;
  const titleId = `ga-lic-${licence.id}`;
  return (
    <article className="ga-profile" aria-labelledby={titleId}>
      <header className="ga-profile__head">
        <h3 id={titleId} className="ga-profile__title">{licence.licensed_entity} · {t(`ga.licenceModel.${licence.licence_model}`)} · {t(`ga.edition.${licence.edition}`)}</h3>
        <StatusTag status={licence.status} />
        <StatusTag status={standing} tone={standing === 'in_grace' ? 'warning' : standing === 'ended' ? 'danger' : standing === 'in_term' ? 'success' : 'info'} />
      </header>
      {standing === 'in_grace' && licence.term_end && <p className="ga-callout ga-callout--warning" role="note">{t('ga.licence.graceExplained', { date: fmt.calendarDate(graceEnds(licence.term_end)) })}</p>}
      <Facts items={[
        { label: t('ga.field.contract'), value: contract?.reference },
        { label: t('ga.field.termStart'), value: fmt.calendarDate(licence.term_start) },
        { label: t('ga.field.termEnd'), value: licence.term_end ? fmt.calendarDate(licence.term_end) : t('ga.licences.perpetual') },
        { label: t('ga.field.versionScope'), value: licence.licensed_version_scope },
        { label: t('ga.field.exclusive'), value: licence.exclusive ? t('ga.common.yes') : t('ga.common.no') },
        { label: t('ga.field.transferable'), value: licence.transferable ? t('ga.common.yes') : t('ga.common.no') },
      ]} />
      <h4 className="ga-subtitle">{t('ga.licences.terms')}</h4>
      {terms.loading && <Loading />}
      {terms.error !== null && <LoadError error={terms.error} onRetry={terms.reload} />}
      {!terms.loading && terms.error === null && (tm ? (
        <Facts items={[
          { label: t('ga.field.jurisdictions'), value: <Code>{tm.jurisdictions.join(', ')}</Code> },
          { label: t('ga.field.environments'), value: fmt.number(tm.environments) },
          { label: t('ga.field.institutionalUsers'), value: fmt.number(tm.institutional_users) },
          { label: t('ga.field.connectedAccounts'), value: fmt.number(tm.connected_accounts ?? 0) },
          { label: t('ga.field.apiRate'), value: tm.api_requests_per_minute !== undefined ? fmt.number(tm.api_requests_per_minute) : null },
          { label: t('ga.field.deploymentModel'), value: t(`ga.deploymentModel.${tm.deployment_model}`) },
          { label: t('ga.field.support'), value: tm.support_entitlement },
          { label: t('ga.field.auditRights'), value: tm.audit_rights },
          { label: t('ga.field.renewalTerms'), value: tm.renewal_terms },
        ]} />
      ) : <p className="ga-muted">{t('ga.licences.noTerms')}</p>)}
      <div className="ga-actions">
        {!terms.loading && terms.error === null && <TermsForm licence={licence} terms={tm ?? null} onDone={terms.reload} />}
        <LicenceStatus licence={licence} onDone={onDone} />
      </div>
    </article>
  );
}

function ActivateModule({ licences, contracts, modules, onDone }: { licences: Licence[]; contracts: Contract[]; modules: ServiceModule[]; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const active = licences.filter((l) => l.status === 'active');
  const empty = { licence: '', module: '', workspace: '', amount: '', period: '' };
  const [f, setF] = useState(empty);
  const ids = { licence_id: 'ga-em-l', module_code: 'ga-em-m', workspace_id: 'ga-em-w', charge: 'ga-em-c' };
  const mod = modules.find((m) => m.code === f.module);
  const addOn = mod?.billing_class === 'add_on';
  const currency = contracts.find((c) => c.id === licences.find((l) => l.id === f.licence)?.contract_id)?.currency ?? null;
  return (
    <ActionForm triggerLabel={t('ga.entitlements.activate')} title={t('ga.entitlements.activate')} description={t('ga.entitlements.activateHint')} submitLabel={t('ga.entitlements.activateSubmit')}
      fields={ids} disabled={active.length === 0} onOpen={() => setF(empty)}
      validate={() => ({
        licence_id: f.licence ? undefined : t('ga.form.required'), module_code: f.module ? undefined : t('ga.form.required'),
        workspace_id: !f.workspace || /^[0-9a-f-]{36}$/i.test(f.workspace) ? undefined : t('ga.form.uuid'),
        charge: addOn && (!currency || toMinor(f.amount, currency) === null || !f.period) ? t('ga.entitlements.chargeRequired') : undefined,
      })}
      onSubmit={async (reason) => {
        await api.post('/global/entitlements', { body: { licence_id: f.licence, module_code: f.module, reason, ...(f.workspace ? { workspace_id: f.workspace } : {}),
          ...(addOn && currency ? { charge: { amount_minor: toMinor(f.amount, currency)!, currency, period: f.period as 'monthly' } } : {}) } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.licence_id} label={t('ga.field.licence')} required value={f.licence} onChange={(e) => setF({ ...f, licence: e.target.value })} placeholder={t('ga.form.choose')}
            options={active.map((l) => ({ value: l.id, label: `${l.licensed_entity} · ${t(`ga.edition.${l.edition}`)}` }))} error={errors.fieldError('licence_id')} />
          <Select id={ids.module_code} label={t('ga.field.module')} required value={f.module} onChange={(e) => setF({ ...f, module: e.target.value })} placeholder={t('ga.form.choose')}
            options={modules.filter((m) => m.status !== 'withdrawn').map((m) => ({ value: m.code, label: `${m.name}${m.billing_class === 'add_on' ? ` · ${t('ga.billing.add_on')}` : ''}` }))} error={errors.fieldError('module_code')} />
          <TextField id={ids.workspace_id} label={t('ga.field.workspace')} hint={t('ga.entitlements.workspaceHint')} dir="ltr" value={f.workspace} onChange={(e) => setF({ ...f, workspace: e.target.value })} error={errors.fieldError('workspace_id')} />
          {addOn && (
            <fieldset className="ga-fieldset" id={ids.charge}>
              <legend>{t('ga.entitlements.charge')}</legend>
              <p className="thy-field__hint">{currency ? t('ga.entitlements.chargeCurrency', { currency }) : t('ga.entitlements.chooseLicence')}</p>
              <TextField label={t('ga.entitlements.amount', { currency: currency ?? '—' })} inputMode="decimal" dir="ltr" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
              <Select label={t('ga.entitlements.period')} value={f.period} onChange={(e) => setF({ ...f, period: e.target.value })} placeholder={t('ga.form.choose')}
                options={['monthly', 'annual', 'one_off'].map((p) => ({ value: p, label: t(`ga.period.${p}`) }))} />
              {errors.fieldError('charge') && <p className="thy-field__error">{errors.fieldError('charge')}</p>}
            </fieldset>
          )}
        </>
      )}
    </ActionForm>
  );
}

function SwitchEntitlement({ entitlement, onDone }: { entitlement: ModuleEntitlement; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  return (
    <ActionForm triggerLabel={entitlement.enabled ? t('ga.entitlements.deactivate') : t('ga.entitlements.reactivate')} tone={entitlement.enabled ? 'danger' : 'primary'}
      title={entitlement.enabled ? t('ga.entitlements.deactivate') : t('ga.entitlements.reactivate')} description={t('ga.entitlements.switchHint')} submitLabel={t('ga.action.save')}
      onSubmit={async (reason) => { await api.post('/global/entitlements/{entitlementId}/switch', { path: { entitlementId: entitlement.id }, body: { enabled: !entitlement.enabled, reason } }); }}
      onDone={onDone} />
  );
}

/** Contracts, licences and module entitlements of a customer (commercial administrators, ADR-0027 decision 5). */
export function Commercial({ tenant }: { tenant: Tenant }) {
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const q = { query: { tenant_id: tenant.id } };
  const loaded = useLoad(async () => {
    const [contracts, licences, entitlements, modules] = await Promise.all([
      all(api.paginate('/global/contracts', q)), all(api.paginate('/global/licences', q)), all(api.paginate('/global/entitlements', q)), all(api.paginate('/global/modules')),
    ]);
    return { contracts, licences, entitlements, modules };
  }, [tenant.id]);
  const d = loaded.data;
  if (loaded.loading && !d) return <Loading />;
  if (loaded.error !== null) return <LoadError error={loaded.error} onRetry={loaded.reload} />;
  if (!d) return null;
  const moduleName = (code: string) => d.modules.find((m) => m.code === code)?.name ?? code;
  return (
    <>
      <Section id="ga-contracts" title={t('ga.contracts.title')} actions={<RecordContract tenant={tenant} onDone={loaded.reload} />}>
        <p className="ga-muted">{t('ga.contracts.currencyFromEnvironment')}</p>
        <Table caption={t('ga.contracts.caption')} rows={d.contracts} rowKey={(r) => r.id} empty={t('ga.contracts.none')}
          columns={[
            { key: 'ref', header: t('ga.field.reference'), rowHeader: true, cell: (r) => <Code>{r.reference}</Code> },
            { key: 'type', header: t('ga.field.contractType'), cell: (r) => t(`ga.contractType.${r.contract_type}`) },
            { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
            { key: 'currency', header: t('ga.field.currency'), cell: (r) => <span data-contract-currency={r.currency}><Code>{r.currency}</Code> {fmt.displayName(r.currency, 'currency')}</span> },
            { key: 'value', header: t('ga.field.value'), align: 'end', cell: (r) => (r.total_contract_value_minor !== null && r.total_contract_value_minor !== undefined ? fmt.moneyMinor(r.total_contract_value_minor, r.currency) : '—') },
            { key: 'term', header: t('ga.field.term'), cell: (r) => (r.term_start ? `${fmt.calendarDate(r.term_start)} – ${r.term_end ? fmt.calendarDate(r.term_end) : '…'}` : '—') },
            { key: 'approved', header: t('ga.field.approvedBy'), cell: (r) => r.approved_by ?? '—' },
            { key: 'act', header: t('ga.field.actions'), cell: (r) => <ChangeContract contract={r} onDone={loaded.reload} /> },
          ]} />
      </Section>
      <Section id="ga-licences" title={t('ga.licences.title')} actions={<IssueLicence tenant={tenant} contracts={d.contracts} onDone={loaded.reload} />}>
        <p className="ga-muted">{t('ga.licences.standingHint')}</p>
        {d.licences.length === 0 ? <p>{t('ga.licences.none')}</p> : (
          <div className="ga-profiles">{d.licences.map((l) => <LicenceCard key={l.id} licence={l} contract={d.contracts.find((c) => c.id === l.contract_id)} onDone={loaded.reload} />)}</div>
        )}
      </Section>
      <Section id="ga-entitlements" title={t('ga.entitlements.title')} actions={<ActivateModule licences={d.licences} contracts={d.contracts} modules={d.modules} onDone={loaded.reload} />}>
        <p className="ga-muted">{t('ga.entitlements.hint')}</p>
        <Table caption={t('ga.entitlements.caption')} rows={d.entitlements} rowKey={(r) => r.id} empty={t('ga.entitlements.none')}
          columns={[
            { key: 'module', header: t('ga.field.module'), rowHeader: true, cell: (r) => <>{moduleName(r.module_code)} <Code>{r.module_code}</Code></> },
            { key: 'scope', header: t('ga.field.workspace'), cell: (r) => (r.workspace_id ? <Code>{r.workspace_id}</Code> : t('ga.entitlements.wholeCustomer')) },
            { key: 'enabled', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.enabled ? 'active' : 'disabled'} /> },
            { key: 'charge', header: t('ga.entitlements.charge'), cell: (r) => (r.charge_minor && r.charge_currency ? `${fmt.moneyMinor(r.charge_minor, r.charge_currency)}${r.charge_period ? ` · ${t(`ga.period.${r.charge_period}`)}` : ''}` : '—') },
            { key: 'since', header: t('ga.field.activatedAt'), cell: (r) => (r.activated_at ? fmt.date(r.activated_at) : '—') },
            { key: 'act', header: t('ga.field.actions'), cell: (r) => <SwitchEntitlement entitlement={r} onDone={loaded.reload} /> },
          ]} />
      </Section>
    </>
  );
}
