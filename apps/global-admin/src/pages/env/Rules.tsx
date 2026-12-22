import { ConfirmAction, DateField, RadioGroup, Select, StatusTag, TextArea, TextField, useI18n, useToast } from '@thyron/ui';
import { useState } from 'react';
import { can } from '../../app/access.js';
import { useSession } from '../../app/session.js';
import { ActionForm } from '../../components/ActionForm.js';
import { Code, Facts, Loading, Section } from '../../components/Layout.js';
import { LoadError } from '../../components/Problem.js';
import { all, parseObject, useLoad } from '../../lib/load.js';
import type { Jurisdiction, JurisdictionProfile, NationalEnvironment } from '../../lib/types.js';
import { useJurisdictions } from './Jurisdictions.js';

export const PROFILE_TYPES = ['data_protection', 'privacy', 'election', 'political_advertising', 'campaign_finance', 'platform_rules', 'accessibility', 'records', 'intelligence_law', 'evidence'] as const;
const STATUSES = ['draft', 'under_review', 'approved', 'superseded', 'withdrawn'] as const;

function DraftProfile({ environmentId, jurisdictions, onDone }: { environmentId: string; jurisdictions: Jurisdiction[]; onDone: () => void }) {
  const { api, rememberOperator } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const empty = { jurisdiction: '', type: '', rules: '{\n  "counsel_review_required": true\n}', from: '', until: '' };
  const [f, setF] = useState(empty);
  const ids = { jurisdiction_id: 'ga-rp-j', profile_type: 'ga-rp-type', rules: 'ga-rp-rules', effective_from: 'ga-rp-from', effective_until: 'ga-rp-until' };
  return (
    <ActionForm triggerLabel={t('ga.rules.draft')} title={t('ga.rules.draft')} description={t('ga.rules.draftHint')} submitLabel={t('ga.rules.draftSubmit')} triggerVariant="primary"
      fields={ids} onOpen={() => setF(empty)}
      validate={() => ({
        jurisdiction_id: f.jurisdiction ? undefined : t('ga.form.required'), profile_type: f.type ? undefined : t('ga.form.required'),
        rules: parseObject(f.rules) ? undefined : t('ga.form.jsonObject'),
        effective_until: f.from && f.until && f.until <= f.from ? t('ga.rules.untilAfterFrom') : undefined,
      })}
      onSubmit={async (reason) => {
        const created = await api.post('/national/environments/{environmentId}/rules', { path: { environmentId }, body: {
          jurisdiction_id: f.jurisdiction, profile_type: f.type as JurisdictionProfile['profile_type'], rules: parseObject(f.rules)!, reason,
          ...(f.from ? { effective_from: f.from } : {}), ...(f.until ? { effective_until: f.until } : {}),
        } });
        rememberOperator(created.created_by);
        toast.show({ message: t('ga.rules.drafted', { version: created.version }), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.jurisdiction_id} label={t('ga.field.jurisdiction')} required value={f.jurisdiction} onChange={(e) => setF({ ...f, jurisdiction: e.target.value })}
            placeholder={t('ga.form.choose')} options={jurisdictions.map((j) => ({ value: j.id, label: `${j.name} (${j.code})` }))} error={errors.fieldError('jurisdiction_id')} />
          <Select id={ids.profile_type} label={t('ga.field.profileType')} required value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}
            placeholder={t('ga.form.choose')} options={PROFILE_TYPES.map((p) => ({ value: p, label: t(`ga.profile.${p}`) }))} error={errors.fieldError('profile_type')} />
          <TextArea id={ids.rules} label={t('ga.field.rules')} hint={t('ga.rules.rulesHint')} required dir="ltr" rows={6} value={f.rules}
            onChange={(e) => setF({ ...f, rules: e.target.value })} error={errors.fieldError('rules')} />
          <DateField id={ids.effective_from} label={t('ga.field.effectiveFrom')} value={f.from} onChange={(v) => setF({ ...f, from: v })} error={errors.fieldError('effective_from')} />
          <DateField id={ids.effective_until} label={t('ga.field.effectiveUntil')} value={f.until} onChange={(v) => setF({ ...f, until: v })} error={errors.fieldError('effective_until')} />
        </>
      )}
    </ActionForm>
  );
}

function EditDraft({ environmentId, profile, onDone }: { environmentId: string; profile: JurisdictionProfile; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const initial = () => ({ rules: JSON.stringify(profile.rules ?? {}, null, 2), from: profile.effective_from ?? '', until: profile.effective_until ?? '' });
  const [f, setF] = useState(initial);
  const base = `ga-ed-${profile.id}`;
  const ids = { rules: `${base}-rules`, effective_from: `${base}-from`, effective_until: `${base}-until` };
  return (
    <ActionForm triggerLabel={t('ga.rules.edit')} title={t('ga.rules.editTitle', { version: profile.version })} submitLabel={t('ga.action.save')} fields={ids} onOpen={() => setF(initial())}
      validate={() => ({ rules: parseObject(f.rules) ? undefined : t('ga.form.jsonObject') })}
      onSubmit={async (reason) => {
        await api.patch('/national/environments/{environmentId}/rules/{profileId}', { path: { environmentId, profileId: profile.id }, body: {
          rules: parseObject(f.rules)!, effective_from: f.from || null, effective_until: f.until || null, reason } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextArea id={ids.rules} label={t('ga.field.rules')} required dir="ltr" rows={6} value={f.rules} onChange={(e) => setF({ ...f, rules: e.target.value })} error={errors.fieldError('rules')} />
          <DateField id={ids.effective_from} label={t('ga.field.effectiveFrom')} value={f.from} onChange={(v) => setF({ ...f, from: v })} error={errors.fieldError('effective_from')} />
          <DateField id={ids.effective_until} label={t('ga.field.effectiveUntil')} value={f.until} onChange={(v) => setF({ ...f, until: v })} error={errors.fieldError('effective_until')} />
        </>
      )}
    </ActionForm>
  );
}

function Review({ environmentId, profile, onDone }: { environmentId: string; profile: JurisdictionProfile; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const toast = useToast();
  const [decision, setDecision] = useState<string | null>(null);
  const [counsel, setCounsel] = useState('');
  const base = `ga-rv-${profile.id}`;
  return (
    <ActionForm triggerLabel={t('ga.rules.review')} title={t('ga.rules.reviewTitle', { type: t(`ga.profile.${profile.profile_type}`), version: profile.version })}
      description={t('ga.rules.reviewHint')} submitLabel={t('ga.rules.reviewSubmit')} triggerVariant="primary"
      fields={{ decision: `${base}-decision`, reviewed_by: `${base}-counsel` }} onOpen={() => { setDecision(null); setCounsel(''); }}
      validate={() => ({
        decision: decision ? undefined : t('ga.form.required'),
        reviewed_by: decision === 'approve' && !counsel.trim() ? t('ga.rules.counselRequired') : undefined,
        ...(decision === 'approve' && !profile.effective_from ? { decision: t('ga.rules.needsFrom') } : {}),
      })}
      onSubmit={async (reason) => {
        await api.post('/national/environments/{environmentId}/rules/{profileId}/review', { path: { environmentId, profileId: profile.id },
          body: { decision: decision as 'approve' | 'return', reason, ...(counsel.trim() ? { reviewed_by: counsel.trim() } : {}) } });
        toast.show({ message: t(decision === 'approve' ? 'ga.rules.approved' : 'ga.rules.returned'), tone: 'success' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          {!profile.effective_from && <p className="ga-callout ga-callout--warning" role="note">{t('ga.rules.needsFrom')}</p>}
          <RadioGroup id={`${base}-decision`} label={t('ga.rules.decision')} required value={decision} onChange={setDecision} error={errors.fieldError('decision')}
            options={[{ value: 'approve', label: t('ga.rules.decision.approve') }, { value: 'return', label: t('ga.rules.decision.return') }]} />
          <TextField id={`${base}-counsel`} label={t('ga.field.counsel')} hint={t('ga.rules.counselHint')} value={counsel} onChange={(e) => setCounsel(e.target.value)} error={errors.fieldError('reviewed_by')} />
        </>
      )}
    </ActionForm>
  );
}

function Author({ id }: { id: string | null | undefined }) {
  const { operatorId } = useSession();
  const { t } = useI18n();
  if (!id) return <>—</>;
  return <><Code>{id}</Code>{id === operatorId && <strong className="ga-you"> {t('ga.common.you')}</strong>}</>;
}

function ProfileCard({ environment, profile, jurisdiction, onDone }: { environment: NationalEnvironment; profile: JurisdictionProfile; jurisdiction?: Jurisdiction; onDone: () => void }) {
  const { api, role, operatorId } = useSession();
  const { t, fmt } = useI18n();
  const editor = can.editNational(role);
  const superAdmin = can.superOnly(role);
  const own = !!operatorId && profile.created_by === operatorId;
  const path = { environmentId: environment.id, profileId: profile.id };
  const titleId = `ga-profile-${profile.id}`;
  return (
    <article className="ga-profile" aria-labelledby={titleId} data-profile-status={profile.review_status}>
      <header className="ga-profile__head">
        <h3 id={titleId} className="ga-profile__title">{t(`ga.profile.${profile.profile_type}`)} · {jurisdiction ? `${jurisdiction.name} (${jurisdiction.code})` : profile.jurisdiction_id} · {t('ga.rules.versionN', { version: profile.version })}</h3>
        <StatusTag status={profile.review_status} />
      </header>
      {profile.review_status === 'under_review' && (
        <div className="ga-callout ga-callout--pending" role="status">
          <strong>{t('ga.rules.pendingTitle')}</strong> {t('ga.rules.pendingBody')}
          {own && <p>{t('ga.rules.ownDraft')}</p>}
        </div>
      )}
      <Facts items={[
        { label: t('ga.field.draftedBy'), value: <Author id={profile.created_by} /> },
        { label: t('ga.field.approvedBy'), value: profile.approved_by ? <Author id={profile.approved_by} /> : null },
        { label: t('ga.field.counsel'), value: profile.reviewed_by },
        { label: t('ga.field.reviewedAt'), value: profile.reviewed_at ? fmt.dateTime(profile.reviewed_at, 'medium', 'short') : null },
        { label: t('ga.field.effectiveFrom'), value: profile.effective_from ? fmt.calendarDate(profile.effective_from) : null },
        { label: t('ga.field.effectiveUntil'), value: profile.effective_until ? fmt.calendarDate(profile.effective_until) : null },
      ]} />
      <details className="ga-details">
        <summary>{t('ga.rules.showRules')}</summary>
        <pre className="ga-json" dir="ltr">{JSON.stringify(profile.rules ?? {}, null, 2)}</pre>
      </details>
      <div className="ga-actions">
        {profile.review_status === 'draft' && editor && (
          <>
            <EditDraft environmentId={environment.id} profile={profile} onDone={onDone} />
            <ConfirmAction triggerLabel={t('ga.rules.submit')} title={t('ga.rules.submitTitle')} description={t('ga.rules.submitHint')} confirmLabel={t('ga.rules.submit')}
              onConfirm={async (reason) => { await api.post('/national/environments/{environmentId}/rules/{profileId}/submit', { path, body: { reason } }); onDone(); }} />
          </>
        )}
        {profile.review_status === 'under_review' && superAdmin && !own && <Review environmentId={environment.id} profile={profile} onDone={onDone} />}
        {(profile.review_status === 'draft' && editor) || (superAdmin && ['under_review', 'approved'].includes(profile.review_status)) ? (
          <ConfirmAction triggerLabel={t('ga.rules.withdraw')} title={t('ga.rules.withdrawTitle')} confirmLabel={t('ga.rules.withdraw')} tone="danger"
            onConfirm={async (reason) => { await api.post('/national/environments/{environmentId}/rules/{profileId}/withdraw', { path, body: { reason } }); onDone(); }} />
        ) : null}
      </div>
      {profile.review_status === 'under_review' && superAdmin && !own && <p className="ga-muted">{t('ga.rules.secondPersonHint')}</p>}
    </article>
  );
}

/** The rules registry of one environment: drafts, reviews by a second super administrator, approvals (ADR-0026 decision 4). */
export function RulesTab({ environment, onChanged }: { environment: NationalEnvironment; onChanged: () => void }) {
  const { api, role } = useSession();
  const { t } = useI18n();
  const [status, setStatus] = useState('');
  const jurisdictions = useJurisdictions(environment.id);
  const loaded = useLoad(() => all(api.paginate('/national/environments/{environmentId}/rules', { path: { environmentId: environment.id },
    query: status ? { review_status: status as JurisdictionProfile['review_status'] } : {} })), [environment.id, status]);
  const done = () => { loaded.reload(); onChanged(); };
  const byJ = (id: string) => jurisdictions.data?.find((j) => j.id === id);
  const sorted = [...(loaded.data ?? [])].sort((a, b) => (a.review_status === 'under_review' ? -1 : 0) - (b.review_status === 'under_review' ? -1 : 0) || (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  return (
    <Section id="ga-rules" title={t('ga.rules.title')}
      actions={can.editNational(role) && environment.status !== 'retired' && jurisdictions.data && jurisdictions.data.length > 0 &&
        <DraftProfile environmentId={environment.id} jurisdictions={jurisdictions.data} onDone={done} />}>
      <p className="ga-muted">{t('ga.rules.intro')}</p>
      <Select id="ga-rules-filter" label={t('ga.rules.filter')} value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.rules.filterAll')}
        options={STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} />
      {loaded.loading && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {loaded.data && (sorted.length === 0 ? <p>{t('ga.rules.none')}</p> : (
        <div className="ga-profiles">
          {sorted.map((p) => <ProfileCard key={p.id} environment={environment} profile={p} jurisdiction={byJ(p.jurisdiction_id)} onDone={done} />)}
        </div>
      ))}
    </Section>
  );
}
