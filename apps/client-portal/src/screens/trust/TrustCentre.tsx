import { Badge, Button, Checkbox, ConfirmAction, Form, Select, StatusTag, Table, Tabs, TextArea, TextField, useAuth, useFormErrors, useI18n, useToast, VisuallyHidden, type Column, type TabItem } from '@thyron/ui';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { AccessNotice, DataCard, Facts, Id, Page, ProblemNotice } from '../../app/components.js';
import { useRuntime } from '../../app/context.js';
import { useSession } from '../../app/session.js';
import { collect, useQuery } from '../../lib/async.js';
import type { EthicsReview, KnownDevice, PolicyInForce, SignInEvent, TransparencyReport } from '../../lib/types.js';
import { StaffAccess } from '../Compliance.js';
import { ApiKeys } from '../integrations/Integrations.js';
import { downloadFrom } from '../integrations/shown-once.js';
import { useAction } from '../intelligence/common.js';
import { When } from '../shared.js';

const TAB_IDS = ['security', 'passkeys', 'keys', 'staff', 'reports', 'chain', 'ethics', 'transparency', 'policies'] as const;
type TabId = (typeof TAB_IDS)[number];
const USE_CASES = ['coordinated_activity', 'forensic_web_capture', 'individual_watchlists', 'guest_access'] as const;
const REPORTS = ['data_subject_requests', 'retention', 'legal_holds'] as const;
const REPORT_LANGUAGES = ['en', 'fr', 'ar'] as const;

/**
 * The trust centre (M22 workstream A): everyone's own security (sign-ins,
 * devices, live sessions, passkeys), and, for the roles that may see them,
 * the workspace API keys, THYRON staff access, compliance reports, the
 * verifiable audit chain, ethics reviews of sensitive use cases, THYRON's
 * transparency reports and the plain-language policy summaries. Each part is
 * the one place of its feature; the API keys and staff access are their
 * existing panels. The API decides on every call.
 */
export function TrustCentreScreen() {
  const { t } = useI18n();
  const { can, access } = useSession();
  const [search, setSearch] = useSearchParams();
  const all: (TabItem & { id: TabId; show: boolean })[] = [
    { id: 'security', label: t('app.trust.tab.security'), content: <Security />, show: can('listSignIns') },
    { id: 'passkeys', label: t('app.trust.tab.passkeys'), content: <PasskeysPanel />, show: can('listPasskeys') },
    { id: 'keys', label: t('app.trust.tab.keys'), content: <ApiKeys />, show: can('listApiKeys') },
    { id: 'staff', label: t('app.trust.tab.staff'), content: <StaffAccess />, show: can('listTenantStaffAccess') },
    { id: 'reports', label: t('app.trust.tab.reports'), content: <Reports />, show: can('getComplianceReport') },
    { id: 'chain', label: t('app.trust.tab.chain'), content: <AuditChain />, show: can('exportAuditChain') },
    { id: 'ethics', label: t('app.trust.tab.ethics'), content: <Ethics />, show: can('listEthicsReviews') },
    { id: 'transparency', label: t('app.trust.tab.transparency'), content: <Transparency />, show: can('listTransparencyReports') },
    { id: 'policies', label: t('app.trust.tab.policies'), content: <Policies />, show: can('listPoliciesInForce') },
  ];
  const tabs = all.filter((x) => x.show);
  if (tabs.length === 0) return <Page title={t('app.trust.title')}><AccessNotice access={access('listSignIns')} /></Page>;
  const asked = search.get('tab');
  const selected = tabs.find((x) => x.id === asked)?.id ?? tabs[0]!.id;
  return (
    <Page title={t('app.trust.title')} intro={t('app.trust.intro')}>
      <Tabs label={t('app.trust.sections')} tabs={tabs} selectedId={selected} onChange={(id) => setSearch({ tab: id }, { replace: true })} />
    </Page>
  );
}

// ---------------------------------------------------------------- security: sign-ins, devices, live sessions
function Security() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const [everyone, setEveryone] = useState(false);
  const overview = useQuery((signal) => api.get('/security/overview', { signal }), []);
  const query = everyone ? { people: 'all' as const } : {};
  const signIns = useQuery((signal) => api.get('/security/sign-ins', { query, signal }), [nonce, everyone]);
  const devices = useQuery((signal) => api.get('/security/devices', { query, signal }), [nonce, everyone]);
  const done = (key: string) => { toast.show({ message: t(key), tone: 'success' }); setNonce((n) => n + 1); };
  const risk = (r: SignInEvent['risk']) => (r.length === 0 ? t('app.common.none') : fmt.list(r.map((x) => t(`app.trust.risk.${x}`))));
  const signInColumns: Column<SignInEvent>[] = [
    { key: 'when', header: t('app.trust.signIns.when'), rowHeader: true, cell: (s) => <When value={s.signed_in_at ?? s.seen_at} /> },
    ...(everyone ? [{ key: 'who', header: t('app.trust.person'), cell: (s: SignInEvent) => s.user_name ?? <Id value={s.user_id} /> }] : []),
    { key: 'device', header: t('app.trust.device'), cell: (s) => s.device ?? '' },
    { key: 'country', header: t('app.trust.country'), cell: (s) => (s.country ? fmt.displayName(s.country, 'region') : t('app.trust.countryUnknown')) },
    { key: 'mfa', header: t('app.trust.signIns.mfa'), cell: (s) => t(s.multi_factor ? 'app.common.yes' : 'app.common.no') },
    { key: 'risk', header: t('app.trust.signIns.risk'), cell: (s) => <>{risk(s.risk)}{s.step_up_required && <> <Badge tone={s.step_up_satisfied_at ? 'success' : 'warning'}>
      {t(s.step_up_satisfied_at ? 'app.trust.signIns.steppedUp' : 'app.trust.signIns.stepUpNeeded')}</Badge></>}</> },
    { key: 'status', header: t('app.common.status'), cell: (s) => <StatusTag status={s.revoked_at ? 'revoked' : 'active'} /> },
    { key: 'act', header: t('app.common.actions'), cell: (s) => (s.revoked_at ? '' : (
      <ConfirmAction triggerLabel={t('app.trust.signIns.revoke')} title={t('app.trust.signIns.revoke')} description={t('app.trust.signIns.revokeIntro')}
        confirmLabel={t('app.trust.signIns.revoke')} tone="danger" triggerVariant="secondary"
        onConfirm={async (reason) => { await api.post('/security/sign-ins/{signInId}/revoke', { path: { signInId: s.id }, body: { reason } }); done('app.trust.signIns.revoked'); }} />
    )) },
  ];
  const deviceColumns: Column<KnownDevice>[] = [
    { key: 'label', header: t('app.trust.device'), rowHeader: true, cell: (d) => d.label },
    ...(everyone ? [{ key: 'who', header: t('app.trust.person'), cell: (d: KnownDevice) => d.user_name ?? <Id value={d.user_id} /> }] : []),
    { key: 'first', header: t('app.trust.devices.first'), cell: (d) => <When value={d.first_seen_at} /> },
    { key: 'last', header: t('app.trust.devices.last'), cell: (d) => <When value={d.last_seen_at} /> },
    { key: 'sessions', header: t('app.trust.devices.sessions'), align: 'end', cell: (d) => fmt.number(d.open_sessions) },
    { key: 'status', header: t('app.common.status'), cell: (d) => <StatusTag status={d.revoked_at ? 'revoked' : d.trusted_at ? 'active' : 'pending'} /> },
    { key: 'act', header: t('app.common.actions'), cell: (d) => (d.revoked_at ? '' : (
      <ConfirmAction triggerLabel={t('app.trust.devices.revoke')} title={t('app.trust.devices.revoke')} description={t('app.trust.devices.revokeIntro')}
        confirmLabel={t('app.trust.devices.revoke')} tone="danger" triggerVariant="secondary"
        onConfirm={async (reason) => { await api.post('/security/devices/{deviceId}/revoke', { path: { deviceId: d.id }, body: { reason } }); done('app.trust.devices.revoked'); }} />
    )) },
  ];
  return (
    <div className="cp-stack">
      <DataCard title={t('app.trust.security.title')} query={overview}>
        {(o) => (
          <>
            <p>{t('app.trust.security.intro')}</p>
            <Facts items={[
              [t('app.trust.security.risk'), t(o.risk_based_sign_in ? 'app.trust.on' : 'app.trust.off')],
              [t('app.trust.security.country'), t(o.country_from_edge ? 'app.trust.security.countryEdge' : 'app.trust.security.countryNone')],
              [t('app.trust.security.passkeys'), t(o.passkeys_offered ? 'app.trust.on' : 'app.trust.off')],
            ]} />
            {o.oversees_others && <Checkbox id="cp-trust-everyone" label={t('app.trust.security.everyone')} checked={everyone} onChange={(e) => setEveryone(e.target.checked)} />}
          </>
        )}
      </DataCard>
      <DataCard title={t('app.trust.signIns.title')} query={signIns} empty={(d) => d.length === 0}>
        {(d) => <Table caption={<VisuallyHidden>{t('app.trust.signIns.title')}</VisuallyHidden>} columns={signInColumns} rows={d} rowKey={(s) => s.id} />}
      </DataCard>
      <DataCard title={t('app.trust.devices.title')} query={devices} empty={(d) => d.length === 0}>
        {(d) => <Table caption={<VisuallyHidden>{t('app.trust.devices.title')}</VisuallyHidden>} columns={deviceColumns} rows={d} rowKey={(x) => x.id} />}
      </DataCard>
      <LiveSessions nonce={nonce} onChanged={() => done('app.trust.sessions.ended')} />
    </div>
  );
}

function LiveSessions({ nonce, onChanged }: { nonce: number; onChanged: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const q = useQuery((signal) => api.get('/security/sessions', { signal }), [nonce]);
  return (
    <DataCard title={t('app.trust.sessions.title')} query={q}>
      {(d) => !d.available ? <p className="cp-muted">{t('app.trust.sessions.unavailable')}</p> : d.sessions.length === 0 ? <p>{t('app.trust.sessions.none')}</p> : (
        <ul className="cp-list">
          {d.sessions.map((s) => (
            <li key={s.id} className="cp-row">
              <span>{t('app.trust.sessions.started')} <When value={s.started_at ?? null} /> · {t('app.trust.sessions.lastUsed')} <When value={s.last_access_at ?? null} /></span>
              <ConfirmAction triggerLabel={t('app.trust.sessions.end')} title={t('app.trust.sessions.end')} description={t('app.trust.sessions.endIntro')}
                confirmLabel={t('app.trust.sessions.end')} tone="danger" triggerVariant="secondary"
                onConfirm={async (reason) => { await api.post('/security/sessions/revoke', { body: { session_id: s.id, reason } }); onChanged(); }} />
            </li>
          ))}
        </ul>
      )}
    </DataCard>
  );
}

// ---------------------------------------------------------------- passkeys
function PasskeysPanel() {
  const { t } = useI18n();
  const { api } = useSession();
  const { auth } = useAuth();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const q = useQuery((signal) => api.get('/security/passkeys', { signal }), [nonce]);
  const act = useAction();
  return (
    <DataCard title={t('app.trust.passkeys.title')} query={q}>
      {(d) => !d.offered ? <p className="cp-notice" role="status">{t('app.trust.passkeys.notOffered')}</p> : (
        <div className="cp-stack">
          <p>{t('app.trust.passkeys.intro')}</p>
          {act.error !== null && <ProblemNotice error={act.error} />}
          {d.passkeys.length === 0 ? <p>{t('app.trust.passkeys.none')}</p> : (
            <ul className="cp-list">
              {d.passkeys.map((k) => (
                <li key={k.id} className="cp-row">
                  <span>{k.label ?? t('app.trust.passkeys.unnamed')} · <When value={k.created_at ?? null} /></span>
                  <ConfirmAction triggerLabel={t('app.trust.passkeys.remove')} title={t('app.trust.passkeys.remove')} description={t('app.trust.passkeys.removeIntro')}
                    confirmLabel={t('app.trust.passkeys.remove')} tone="danger" triggerVariant="secondary"
                    onConfirm={async (reason) => { await api.post('/security/passkeys/{passkeyId}/remove', { path: { passkeyId: k.id }, body: { reason } }); toast.show({ message: t('app.trust.passkeys.removed'), tone: 'success' }); setNonce((n) => n + 1); }} />
                </li>
              ))}
            </ul>
          )}
          {/* Registration happens at the identity provider, which asks the browser for the passkey; THYRON never sees its private key. */}
          <Button variant="primary" loading={act.busy}
            onClick={() => void act.run(() => auth.signIn({ action: 'webauthn-register', returnTo: '/trust?tab=passkeys' }))}>{t('app.trust.passkeys.add')}</Button>
        </div>
      )}
    </DataCard>
  );
}

// ---------------------------------------------------------------- compliance reports
function Reports() {
  const { t } = useI18n();
  const runtime = useRuntime();
  const { locale } = useI18n();
  const own = REPORT_LANGUAGES.find((l) => locale.language === l || locale.language.startsWith(`${l}-`));
  const [language, setLanguage] = useState<string>(own ?? '');
  const act = useAction();
  return (
    <section className="cp-panel cp-stack" aria-labelledby="cp-trust-reports">
      <h2 id="cp-trust-reports">{t('app.trust.reports.title')}</h2>
      <p>{t('app.trust.reports.intro')}</p>
      <Select id="cp-trust-report-lang" label={t('app.trust.reports.language')} value={language} onChange={(e) => setLanguage(e.target.value)}
        options={[{ value: '', label: t('app.trust.reports.chooseLanguage') }, ...REPORT_LANGUAGES.map((l) => ({ value: l, label: t(`app.trust.reports.lang.${l}`) }))]} />
      {act.error !== null && <ProblemNotice error={act.error} />}
      <ul className="cp-list">
        {REPORTS.map((r) => (
          <li key={r} className="cp-row">
            <span>{t(`app.trust.reports.${r}`)}</span>
            <Button variant="secondary" loading={act.busy} onClick={() => void act.run(() => downloadFrom(runtime, `/compliance/reports/${r}?format=csv`, `${r}.csv`))}>
              {t('app.trust.reports.csv')}</Button>
            <Button variant="secondary" disabled={!language} loading={act.busy}
              onClick={() => void act.run(() => downloadFrom(runtime, `/compliance/reports/${r}?format=html&language=${language}`, `${r}.html`))}>
              {t('app.trust.reports.printable')}</Button>
          </li>
        ))}
      </ul>
      <p className="cp-muted">{t('app.trust.reports.watermark')}</p>
    </section>
  );
}

// ---------------------------------------------------------------- the verifiable audit chain
function AuditChain() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [last, setLast] = useState<{ events: number; hash: string | null; to: number } | null>(null);
  const act = useAction();
  async function exportIt() {
    await act.run(async () => {
      const doc = await api.get('/compliance/audit-chain/export', { query: { ...(from ? { from_seq: Number(from) } : {}), ...(to ? { to_seq: Number(to) } : {}) } });
      const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `audit-chain-${doc.segment.from_seq}-${doc.segment.to_seq}.json`; a.click();
      URL.revokeObjectURL(url);
      setLast({ events: doc.events.length, hash: doc.events[doc.events.length - 1]?.row_hash ?? null, to: doc.segment.to_seq ?? 0 });
    });
  }
  return (
    <section className="cp-panel cp-stack" aria-labelledby="cp-trust-chain">
      <h2 id="cp-trust-chain">{t('app.trust.chain.title')}</h2>
      <p>{t('app.trust.chain.intro')}</p>
      <Form onSubmit={() => void exportIt()} aria-labelledby="cp-trust-chain">
        <div className="cp-filters">
          <TextField id="cp-chain-from" label={t('app.trust.chain.from')} type="number" inputMode="numeric" min={1} value={from} onChange={(e) => setFrom(e.target.value)} />
          <TextField id="cp-chain-to" label={t('app.trust.chain.to')} type="number" inputMode="numeric" min={1} value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <Button variant="primary" type="submit" loading={act.busy}>{t('app.trust.chain.export')}</Button>
      </Form>
      {act.error !== null && <ProblemNotice error={act.error} />}
      {last && (
        <div role="status">
          <Facts items={[[t('app.trust.chain.events'), fmt.number(last.events)], [t('app.trust.chain.lastHash'), <code dir="ltr" className="cp-id cp-break">{last.hash ?? '—'}</code>]]} />
          <p>{t('app.trust.chain.keepHash')}</p>
        </div>
      )}
      <p className="cp-muted">{t('app.trust.chain.verify')}</p>
      <pre dir="ltr" className="cp-code">{'python3 -I verify_audit_chain.py audit-chain.json\nnode src/verify-audit-chain.ts audit-chain.json'}</pre>
    </section>
  );
}

// ---------------------------------------------------------------- ethics review
function Ethics() {
  const { t } = useI18n();
  const { api, can, me } = useSession();
  const [nonce, setNonce] = useState(0);
  const q = useQuery((signal) => api.get('/compliance/ethics-reviews', { signal }), [nonce]);
  const columns: Column<EthicsReview>[] = [
    { key: 'use', header: t('app.trust.ethics.useCase'), rowHeader: true, cell: (r) => t(`app.trust.ethics.case.${r.use_case}`) },
    { key: 'status', header: t('app.common.status'), cell: (r) => <><StatusTag status={r.status} />{r.in_force && <> <Badge tone="success">{t('app.trust.ethics.inForce')}</Badge></>}</> },
    { key: 'requested', header: t('app.trust.ethics.requested'), cell: (r) => <When value={r.requested_at ?? null} /> },
    { key: 'until', header: t('app.trust.ethics.validUntil'), cell: (r) => r.valid_until ?? t('app.trust.ethics.noEnd') },
    { key: 'conditions', header: t('app.trust.ethics.conditions'), cell: (r) => r.conditions ?? t('app.common.none') },
  ];
  return (
    <div className="cp-stack">
      <DataCard title={t('app.trust.ethics.title')} query={q}>
        {(d) => (
          <>
            <p>{t('app.trust.ethics.intro')}</p>
            <p className="cp-muted">{t('app.trust.ethics.extraGate')}</p>
            {d.reviews.length === 0 ? <p>{t('app.trust.ethics.none')}</p> : <Table caption={<VisuallyHidden>{t('app.trust.ethics.title')}</VisuallyHidden>} columns={columns} rows={d.reviews} rowKey={(r) => r.id} />}
            {d.reviews.filter((r) => r.status === 'in_review' && (r.reviewers ?? []).includes(me.user.id)).map((r) => (
              <Decide key={r.id} review={r} onDone={() => setNonce((n) => n + 1)} />
            ))}
            {can('requestEthicsReview') && <RequestReview settings={d.settings as { reviewer_roles?: string[]; min_reviewers?: number }} onDone={() => setNonce((n) => n + 1)} />}
          </>
        )}
      </DataCard>
    </div>
  );
}

function RequestReview({ settings, onDone }: { settings: { reviewer_roles?: string[]; min_reviewers?: number }; onDone: () => void }) {
  const { t } = useI18n();
  const { api, can, me } = useSession();
  const toast = useToast();
  const roles = settings.reviewer_roles ?? [];
  const members = useQuery(async (signal) => (await collect(api.paginate('/memberships', { signal })))
    .filter((m) => m.status === 'active' && roles.includes(m.role_code) && m.user_id !== me.user.id), [roles.join(',')], can('listMemberships'));
  const [useCase, setUseCase] = useState<string>('');
  const [purpose, setPurpose] = useState('');
  const [safeguards, setSafeguards] = useState('');
  const [reviewers, setReviewers] = useState<string[]>([]);
  const act = useAction();
  const errors = useFormErrors(act.error, { use_case: 'cp-eth-case', purpose: 'cp-eth-purpose', safeguards: 'cp-eth-safeguards', reviewers: 'cp-eth-reviewers' });
  const people = [...new Set((members.data ?? []).map((m) => m.user_id))];
  async function submit() {
    if (await act.run(async () => {
      await api.post('/compliance/ethics-reviews', { body: { use_case: useCase as EthicsReview['use_case'], purpose: purpose.trim(), safeguards: safeguards.trim(), reviewers } });
    })) { toast.show({ message: t('app.trust.ethics.requestedToast'), tone: 'success' }); setPurpose(''); setSafeguards(''); setReviewers([]); onDone(); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-eth-new">
      <h3 id="cp-eth-new">{t('app.trust.ethics.request')}</h3>
      <p className="cp-muted">{t('app.trust.ethics.reviewerRule', { n: String(settings.min_reviewers ?? 1) })}</p>
      <Select id="cp-eth-case" label={t('app.trust.ethics.useCase')} required value={useCase} error={errors.fieldError('use_case')} onChange={(e) => setUseCase(e.target.value)}
        options={[{ value: '', label: t('app.trust.ethics.choose') }, ...USE_CASES.map((u) => ({ value: u, label: t(`app.trust.ethics.case.${u}`) }))]} />
      <TextArea id="cp-eth-purpose" label={t('app.trust.ethics.purpose')} required rows={3} minLength={20} maxLength={4000} value={purpose} error={errors.fieldError('purpose')} onChange={(e) => setPurpose(e.target.value)} />
      <TextArea id="cp-eth-safeguards" label={t('app.trust.ethics.safeguards')} required rows={3} minLength={20} maxLength={4000} value={safeguards} error={errors.fieldError('safeguards')} onChange={(e) => setSafeguards(e.target.value)} />
      <fieldset id="cp-eth-reviewers" className="cp-fieldset">
        <legend>{t('app.trust.ethics.reviewers')}</legend>
        {people.length === 0 ? <p className="cp-muted">{t('app.trust.ethics.noReviewers')}</p> : people.map((u) => (
          <Checkbox key={u} label={<Id value={u} />} checked={reviewers.includes(u)} onChange={(e) => setReviewers((c) => (e.target.checked ? [...c, u] : c.filter((x) => x !== u)))} />
        ))}
      </fieldset>
      <Button variant="primary" type="submit" loading={act.busy}>{t('app.trust.ethics.requestButton')}</Button>
    </Form>
  );
}

function Decide({ review, onDone }: { review: EthicsReview; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [decision, setDecision] = useState<'approve' | 'reject' | ''>('');
  const [comment, setComment] = useState('');
  const [conditions, setConditions] = useState('');
  const act = useAction();
  const id = `cp-eth-d-${review.id}`;
  const errors = useFormErrors(act.error, { decision: `${id}-decision`, comment: `${id}-comment`, conditions: `${id}-conditions` });
  async function submit() {
    if (await act.run(async () => {
      await api.post('/compliance/ethics-reviews/{reviewId}/decision', { path: { reviewId: review.id }, body: {
        decision: decision as 'approve' | 'reject', comment: comment.trim(), ...(conditions.trim() ? { conditions: conditions.trim() } : {}) } });
    })) { toast.show({ message: t('app.trust.ethics.decidedToast'), tone: 'success' }); onDone(); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby={id}>
      <h3 id={id}>{t('app.trust.ethics.decide', { useCase: t(`app.trust.ethics.case.${review.use_case}`) })}</h3>
      <Facts items={[[t('app.trust.ethics.purpose'), review.purpose], [t('app.trust.ethics.safeguards'), review.safeguards]]} />
      <Select id={`${id}-decision`} label={t('app.trust.ethics.decision')} required value={decision} error={errors.fieldError('decision')}
        onChange={(e) => setDecision(e.target.value as 'approve' | 'reject' | '')}
        options={[{ value: '', label: t('app.trust.ethics.choose') }, { value: 'approve', label: t('app.trust.ethics.approve') }, { value: 'reject', label: t('app.trust.ethics.reject') }]} />
      <TextArea id={`${id}-comment`} label={t('app.trust.ethics.comment')} required rows={2} value={comment} error={errors.fieldError('comment')} onChange={(e) => setComment(e.target.value)} />
      <TextArea id={`${id}-conditions`} label={t('app.trust.ethics.conditions')} rows={2} value={conditions} error={errors.fieldError('conditions')} onChange={(e) => setConditions(e.target.value)} />
      <Button variant="primary" type="submit" loading={act.busy}>{t('app.trust.ethics.record')}</Button>
    </Form>
  );
}

// ---------------------------------------------------------------- transparency reports and policies
function Transparency() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const q = useQuery((signal) => api.get('/transparency/reports', { signal }), []);
  return (
    <DataCard title={t('app.trust.transparency.title')} query={q}>
      {(d) => (
        <div className="cp-stack">
          <p>{t('app.trust.transparency.intro')}</p>
          {!d.publishing ? <p className="cp-notice" role="status">{t('app.trust.transparency.notPublishing')}</p>
            : d.reports.length === 0 ? <p>{t('app.trust.transparency.none')}</p>
              : d.reports.map((r: TransparencyReport) => (
                <section key={r.id} className="cp-panel" aria-labelledby={`cp-tr-${r.id}`}>
                  <h3 id={`cp-tr-${r.id}`}>{t('app.trust.transparency.period', { from: fmt.date(r.period_start), to: fmt.date(r.period_end) })}</h3>
                  <Facts items={[
                    [t('app.trust.transparency.scope'), r.environment_name ?? t('app.trust.transparency.everywhere')],
                    [t('app.trust.transparency.records'), fmt.number(r.records)],
                    ...Object.entries((r.figures ?? {}) as Record<string, number | Record<string, number>>).map(([group, counts]) => [
                      t(`app.trust.transparency.by.${group}`), typeof counts === 'number' ? fmt.number(counts) : Object.keys(counts).length === 0 ? t('app.common.none')
                        : fmt.list(Object.entries(counts).map(([k, n]) => `${t(`app.trust.transparency.value.${k}`)}: ${fmt.number(n)}`)),
                    ] as const),
                  ]} />
                </section>
              ))}
        </div>
      )}
    </DataCard>
  );
}

function Policies() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const q = useQuery((signal) => api.get('/policies', { signal }), []);
  return (
    <DataCard title={t('app.trust.policies.title')} query={q}>
      {(d) => (
        <div className="cp-stack">
          <p>{t('app.trust.policies.intro')}</p>
          {d.length === 0 ? <p>{t('app.trust.policies.none')}</p> : d.map((p: PolicyInForce) => (
            <section key={p.id} className="cp-panel" aria-labelledby={`cp-pol-${p.id}`} lang={p.language}>
              <h3 id={`cp-pol-${p.id}`}>{t(`app.trust.policies.kind.${p.policy_kind}`)} <Badge>{t('app.trust.policies.version', { n: p.version })}</Badge></h3>
              <p>{p.summary}</p>
              <details>
                <summary>{t('app.trust.policies.legalText')}</summary>
                <div className="cp-legal">{p.legal_text}</div>
              </details>
              <p className="cp-muted">{t('app.trust.policies.prevails', { date: p.effective_from ? fmt.date(p.effective_from) : '' })}</p>
            </section>
          ))}
        </div>
      )}
    </DataCard>
  );
}
