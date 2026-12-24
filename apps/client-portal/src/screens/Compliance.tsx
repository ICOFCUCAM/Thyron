import {
  Button, Checkbox, ConfirmAction, Form, Select, StatusTag, Table, Tabs, TextArea, TextField, useCursorPagination, useFormErrors, useI18n, useToast, type Column, type TabItem,
} from '@thyron/ui';
import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { AccessNotice, DataCard, Facts, Id, Page, ProblemNotice, useLabel } from '../app/components.js';
import { useSession } from '../app/session.js';
import { useQuery } from '../lib/async.js';
import { listOf } from '../lib/list.js';
import type { AuditEvent, ComplianceCase, LegalHold, RetentionPolicy, RetentionReview, RetentionRun, TenantStaffAccessGrant } from '../lib/types.js';
import { todayIn, zonedToInstant } from '../lib/time.js';
import { DATA_CLASSES, RETENTION_ACTIONS } from '../lib/vocabulary.js';
import { KeyProtection } from './compliance/KeyProtection.js';
import { DataSubjectRequests } from './compliance/Requests.js';
import { When } from './shared.js';

const TAB_IDS = ['cases', 'requests', 'holds', 'retention', 'audit', 'staff-access', 'keys'] as const;
type TabId = (typeof TAB_IDS)[number];

/**
 * Compliance (M18): the tenant's compliance cases, data subject requests
 * (subject search, export and erasure, specification 22 §5), legal holds,
 * retention (policies, what the nightly rounds did, reviews), the audit log
 * with chain verification, THYRON staff access to the tenant, and (M22)
 * customer-managed key protection. Each part
 * is shown to the roles that may use it; the API decides on each call.
 */
export function ComplianceScreen() {
  const { t } = useI18n();
  const { can, access } = useSession();
  const [search, setSearch] = useSearchParams();
  const all: (TabItem & { id: TabId; show: boolean })[] = [
    { id: 'cases', label: t('app.compliance.cases'), content: <Cases />, show: can('listComplianceCases') },
    { id: 'requests', label: t('app.dsr.title'), content: <DataSubjectRequests />, show: can('listDataSubjectRequests') },
    { id: 'holds', label: t('app.compliance.holds'), content: <Holds />, show: can('listLegalHolds') },
    { id: 'retention', label: t('app.retention.title'), content: <Retention />, show: can('listRetentionPolicies') },
    { id: 'audit', label: t('app.audit.title'), content: <AuditLog />, show: can('queryAuditEvents') },
    { id: 'staff-access', label: t('app.staffAccess.title'), content: <StaffAccess />, show: can('listTenantStaffAccess') },
    { id: 'keys', label: t('app.cmk.title'), content: <KeyProtection />, show: can('getKeyProtection') },
  ];
  const tabs = all.filter((x) => x.show);
  if (tabs.length === 0) return <Page title={t('app.compliance.title')}><AccessNotice access={access('listComplianceCases')} /></Page>;
  const asked = search.get('tab');
  const selected = tabs.find((x) => x.id === asked)?.id ?? tabs[0]!.id;
  return (
    <Page title={t('app.compliance.title')} intro={t('app.compliance.intro')}>
      <Tabs label={t('app.compliance.sections')} tabs={tabs} selectedId={selected} onChange={(id) => setSearch({ tab: id }, { replace: true })} />
    </Page>
  );
}

function Cases() {
  const { t } = useI18n();
  const label = useLabel();
  const { api } = useSession();
  const cases = useCursorPagination((cursor) => api.page('/compliance/cases', { query: { limit: 20, ...(cursor ? { cursor } : {}) } }), []);
  const columns: Column<ComplianceCase>[] = [
    { key: 'type', header: t('app.compliance.caseType'), rowHeader: true, cell: (c) => label('caseType', c.case_type) },
    { key: 'subject', header: t('app.compliance.subject'), cell: (c) => c.subject_ref },
    { key: 'status', header: t('app.common.status'), cell: (c) => <StatusTag status={c.status} /> },
    { key: 'due', header: t('app.compliance.due'), cell: (c) => <When value={c.due_at} /> },
    { key: 'opened', header: t('app.compliance.opened'), cell: (c) => <When value={c.opened_at} /> },
  ];
  if (cases.error) return <ProblemNotice error={cases.error} />;
  return <Table caption={t('app.compliance.cases')} columns={columns} rows={cases.items} rowKey={(c) => c.id} loading={cases.loading} pagination={cases.pagination} empty={t('app.compliance.noCases')} />;
}

/** Legal holds: placed on a workspace or a compliance case; while one is in force, retention and deletion skip what it covers. */
function Holds() {
  const { t } = useI18n();
  const { api, can, workspaces } = useSession();
  const toast = useToast();
  const [activeOnly, setActiveOnly] = useState(true);
  const [nonce, setNonce] = useState(0);
  const holds = useCursorPagination((cursor) => api.page('/compliance/legal-holds', { query: { limit: 20, ...(activeOnly ? { active: true } : {}), ...(cursor ? { cursor } : {}) } }), [activeOnly, nonce]);
  const scopeText = (h: LegalHold) => {
    const s = (h.scope ?? {}) as Record<string, unknown>;
    if (typeof s.workspace_id === 'string') return t('app.holds.scopeWorkspace', { name: workspaces.find((w) => w.id === s.workspace_id)?.name ?? s.workspace_id.slice(0, 8) });
    if (typeof s.compliance_case_id === 'string') return t('app.holds.scopeCase', { id: s.compliance_case_id.slice(0, 8) });
    return t('app.holds.scopeOther');
  };
  const columns: Column<LegalHold>[] = [
    { key: 'scope', header: t('app.holds.scope'), rowHeader: true, cell: scopeText },
    { key: 'reason', header: t('app.holds.reason'), cell: (h) => h.reason },
    { key: 'placed', header: t('app.holds.placed'), cell: (h) => <When value={h.placed_at} /> },
    { key: 'released', header: t('app.compliance.released'), cell: (h) => <When value={h.released_at ?? null} /> },
    {
      key: 'actions', header: t('app.common.actions'), cell: (h) => (!h.released_at && can('releaseLegalHold') ? (
        <ConfirmAction triggerLabel={t('app.holds.release')} title={t('app.holds.releaseTitle')} description={t('app.holds.releaseIntro')} confirmLabel={t('app.holds.release')}
          tone="danger" triggerVariant="secondary" onConfirm={async (reason) => {
            await api.post('/compliance/legal-holds/{holdId}/release', { path: { holdId: h.id }, body: { reason } });
            toast.show({ message: t('app.holds.released'), tone: 'success' }); setNonce((n) => n + 1);
          }} />
      ) : ''),
    },
  ];
  return (
    <div className="cp-stack">
      <Checkbox label={t('app.holds.activeOnly')} checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} />
      {holds.error ? <ProblemNotice error={holds.error} />
        : <Table caption={t('app.compliance.holds')} columns={columns} rows={holds.items} rowKey={(h) => h.id} loading={holds.loading} pagination={holds.pagination} empty={t('app.holds.none')} />}
      {can('placeLegalHold') && <PlaceHold onPlaced={() => setNonce((n) => n + 1)} />}
    </div>
  );
}

function PlaceHold({ onPlaced }: { onPlaced: () => void }) {
  const { t } = useI18n();
  const { api, workspaces } = useSession();
  const toast = useToast();
  const [kind, setKind] = useState<'workspace' | 'case'>('workspace');
  const [target, setTarget] = useState(workspaces[0]?.id ?? '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { reason: 'cp-hold-reason', scope: 'cp-hold-target' });
  async function submit() {
    setBusy(true); setError(null);
    try {
      const scope = kind === 'workspace' ? { workspace_id: target } : { compliance_case_id: target.trim() };
      await api.post('/compliance/legal-holds', { body: { scope, reason: reason.trim() } });
      setReason(''); setBusy(false); onPlaced();
      toast.show({ message: t('app.holds.placedToast'), tone: 'success' });
    } catch (e) { setError(e); setBusy(false); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-hold-new" className="cp-panel">
      <h2 id="cp-hold-new">{t('app.holds.place')}</h2>
      <p>{t('app.holds.placeIntro')}</p>
      <Select label={t('app.holds.scope')} value={kind} onChange={(e) => { const k = e.target.value as 'workspace' | 'case'; setKind(k); setTarget(k === 'workspace' ? workspaces[0]?.id ?? '' : ''); }}
        options={[{ value: 'workspace', label: t('app.holds.kindWorkspace') }, { value: 'case', label: t('app.holds.kindCase') }]} />
      {kind === 'workspace'
        ? <Select id="cp-hold-target" label={t('app.shell.workspace')} value={target} onChange={(e) => setTarget(e.target.value)} options={workspaces.map((w) => ({ value: w.id, label: w.name }))} />
        : <TextField id="cp-hold-target" label={t('app.holds.caseId')} value={target} onChange={(e) => setTarget(e.target.value)} required dir="ltr" />}
      <TextArea id="cp-hold-reason" label={t('app.holds.reason')} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={5} maxLength={2000} />
      <Button variant="primary" type="submit" loading={busy}>{t('app.holds.place')}</Button>
    </Form>
  );
}

/** Retention (NFR-PR-04): the policies in force, what each nightly round did per data class, and data past its period that needs a person's review. */
function Retention() {
  const { t, fmt } = useI18n();
  const label = useLabel();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const policies = useCursorPagination((cursor) => api.page('/compliance/retention-policies', { query: { limit: 50, ...(cursor ? { cursor } : {}) } }), [nonce]);
  const runs = useCursorPagination((cursor) => api.page('/compliance/retention-runs', { query: { limit: 14, ...(cursor ? { cursor } : {}) } }), []);
  const reviews = useQuery(async (signal) => listOf(await api.get('/compliance/retention-reviews', { query: { open: true }, signal })), [nonce], can('listRetentionReviews'));
  const policyCols: Column<RetentionPolicy>[] = [
    { key: 'class', header: t('app.retention.dataClass'), rowHeader: true, cell: (p) => label('dataClass', p.data_class) },
    { key: 'days', header: t('app.retention.days'), cell: (p) => fmt.number(p.retention_days) },
    { key: 'action', header: t('app.retention.action'), cell: (p) => label('retentionAction', p.action) },
    { key: 'basis', header: t('app.retention.legalBasis'), cell: (p) => p.legal_basis },
    { key: 'from', header: t('app.retention.effectiveFrom'), cell: (p) => fmt.date(p.effective_from) },
    { key: 'inForce', header: t('app.common.status'), cell: (p) => <StatusTag status={p.in_force ? 'active' : 'superseded'} /> },
  ];
  const runCols: Column<RetentionRun>[] = [
    { key: 'class', header: t('app.retention.dataClass'), rowHeader: true, cell: (r) => label('dataClass', r.data_class) },
    { key: 'action', header: t('app.retention.action'), cell: (r) => label('retentionAction', r.action) },
    { key: 'eligible', header: t('app.retention.eligible'), cell: (r) => fmt.number(r.eligible) },
    { key: 'done', header: t('app.retention.done'), cell: (r) => fmt.number((r.deleted ?? 0) + (r.anonymised ?? 0)) },
    { key: 'held', header: t('app.retention.held'), cell: (r) => fmt.number(r.held ?? 0) },
    { key: 'ran', header: t('app.retention.ranAt'), cell: (r) => <When value={r.ran_at} /> },
  ];
  return (
    <div className="cp-stack">
      <section className="cp-panel" aria-labelledby="cp-ret-policies">
        <h2 id="cp-ret-policies">{t('app.retention.policies')}</h2>
        <p className="cp-muted">{t('app.retention.defaultsNote')}</p>
        {policies.error ? <ProblemNotice error={policies.error} />
          : <Table caption={t('app.retention.policies')} columns={policyCols} rows={policies.items} rowKey={(p) => p.id} loading={policies.loading} pagination={policies.pagination} empty={t('app.retention.noPolicies')} />}
      </section>
      {can('approveRetentionPolicy') && <ApprovePolicy onApproved={() => { setNonce((n) => n + 1); toast.show({ message: t('app.retention.approved'), tone: 'success' }); }} />}
      <section className="cp-panel" aria-labelledby="cp-ret-runs">
        <h2 id="cp-ret-runs">{t('app.retention.runs')}</h2>
        {runs.error ? <ProblemNotice error={runs.error} />
          : <Table caption={t('app.retention.runs')} columns={runCols} rows={runs.items} rowKey={(r) => r.id} loading={runs.loading} pagination={runs.pagination} empty={t('app.retention.noRuns')} />}
      </section>
      {can('listRetentionReviews') && (
        <DataCard title={t('app.retention.reviews')} query={reviews} empty={(d) => d.length === 0}>
          {(d) => <ReviewList items={d} onResolved={() => setNonce((n) => n + 1)} />}
        </DataCard>
      )}
    </div>
  );
}

function ReviewList({ items, onResolved }: { items: RetentionReview[]; onResolved: () => void }) {
  const { t, fmt } = useI18n();
  const label = useLabel();
  const { api, can } = useSession();
  return (
    <ul className="cp-list">
      {items.map((r) => (
        <li key={r.id}>
          <p>{t('app.retention.reviewLine', { dataClass: label('dataClass', r.data_class), eligible: fmt.number(r.eligible), held: fmt.number(r.held ?? 0), cutoff: fmt.date(r.cutoff) })}</p>
          {can('resolveRetentionReview') && (
            <ConfirmAction triggerLabel={t('app.retention.resolve')} title={t('app.retention.resolveTitle')} description={t('app.retention.resolveIntro')} confirmLabel={t('app.retention.resolve')}
              reasonLabel={t('app.retention.resolution')} triggerVariant="secondary" maxLength={2000}
              onConfirm={async (resolution) => { await api.post('/compliance/retention-reviews/{reviewId}/resolution', { path: { reviewId: r.id }, body: { resolution } }); onResolved(); }} />
          )}
        </li>
      ))}
    </ul>
  );
}

function ApprovePolicy({ onApproved }: { onApproved: () => void }) {
  const { t, locale } = useI18n();
  const label = useLabel();
  const { api } = useSession();
  const [dataClass, setDataClass] = useState<(typeof DATA_CLASSES)[number]>('draft_content');
  const [days, setDays] = useState('');
  const [action, setAction] = useState<(typeof RETENTION_ACTIONS)[number]>('delete');
  const [basis, setBasis] = useState('');
  const [from, setFrom] = useState(() => todayIn(locale.timeZone));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { data_class: 'cp-ret-class', retention_days: 'cp-ret-days', action: 'cp-ret-action', legal_basis: 'cp-ret-basis', effective_from: 'cp-ret-from' });
  async function submit() {
    setBusy(true); setError(null);
    try {
      await api.post('/compliance/retention-policies', { body: { data_class: dataClass, retention_days: Number(days), action, legal_basis: basis.trim(), effective_from: from } });
      setDays(''); setBasis(''); setBusy(false); onApproved();
    } catch (e) { setError(e); setBusy(false); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-ret-new" className="cp-panel">
      <h2 id="cp-ret-new">{t('app.retention.approve')}</h2>
      <p>{t('app.retention.approveIntro')}</p>
      <Select id="cp-ret-class" label={t('app.retention.dataClass')} value={dataClass} onChange={(e) => setDataClass(e.target.value as typeof dataClass)}
        options={DATA_CLASSES.map((c) => ({ value: c, label: label('dataClass', c) }))} />
      <TextField id="cp-ret-days" label={t('app.retention.days')} type="number" inputMode="numeric" min={1} max={36500} value={days} onChange={(e) => setDays(e.target.value)} required />
      <Select id="cp-ret-action" label={t('app.retention.action')} value={action} onChange={(e) => setAction(e.target.value as typeof action)}
        options={RETENTION_ACTIONS.map((a) => ({ value: a, label: label('retentionAction', a) }))} />
      <TextArea id="cp-ret-basis" label={t('app.retention.legalBasis')} value={basis} onChange={(e) => setBasis(e.target.value)} required minLength={3} maxLength={500} />
      <TextField id="cp-ret-from" label={t('app.retention.effectiveFrom')} type="date" min={todayIn(locale.timeZone)} value={from} onChange={(e) => setFrom(e.target.value)} required />
      <Button variant="primary" type="submit" loading={busy}>{t('app.retention.approve')}</Button>
    </Form>
  );
}

/** The audit log of the tenant, filtered, and a verification of its hash chain (tamper evidence). */
function AuditLog() {
  const { t, fmt, locale } = useI18n();
  const { api, can } = useSession();
  const [draft, setDraft] = useState({ action: '', object_type: '', from: '', to: '' });
  const [filters, setFilters] = useState(draft);
  const [selected, setSelected] = useState<AuditEvent | null>(null);
  const [verification, setVerification] = useState<{ intact: boolean; first_broken_seq?: number | null; events: number; verified_at: string } | null>(null);
  const [verifyError, setVerifyError] = useState<unknown>(null);
  const [verifying, setVerifying] = useState(false);
  const events = useCursorPagination((cursor) => api.page('/compliance/audit-events', { query: {
    limit: 25, ...(cursor ? { cursor } : {}),
    ...(filters.action ? { action: filters.action } : {}), ...(filters.object_type ? { object_type: filters.object_type } : {}),
    ...(filters.from ? { from: zonedToInstant(filters.from, '00:00', locale.timeZone) ?? undefined } : {}),
    ...(filters.to ? { to: zonedToInstant(filters.to, '23:59', locale.timeZone) ?? undefined } : {}),
  } }), [filters]);
  async function verify() {
    setVerifying(true); setVerifyError(null);
    try { setVerification(await api.post('/compliance/audit-chain/verification')); } catch (e) { setVerifyError(e); }
    setVerifying(false);
  }
  const columns: Column<AuditEvent>[] = [
    { key: 'when', header: t('app.audit.when'), rowHeader: true, cell: (e) => <When value={e.occurred_at} /> },
    { key: 'action', header: t('app.audit.action'), cell: (e) => <code dir="ltr">{e.action}</code> },
    { key: 'object', header: t('app.audit.object'), cell: (e) => <>{e.object_type} <Id value={e.object_id ?? null} /></> },
    { key: 'actor', header: t('app.audit.actor'), cell: (e) => <>{e.actor_type} <Id value={e.actor_id ?? null} /></> },
    { key: 'outcome', header: t('app.audit.outcome'), cell: (e) => <StatusTag status={e.outcome} /> },
    { key: 'seq', header: t('app.audit.seq'), cell: (e) => <Button size="small" variant="ghost" onClick={() => setSelected(e)} aria-label={t('app.audit.showEvent', { seq: fmt.number(e.seq) })}>{fmt.number(e.seq)}</Button> },
  ];
  return (
    <div className="cp-stack">
      {can('verifyAuditChain') && (
        <section className="cp-panel" aria-labelledby="cp-audit-chain">
          <h2 id="cp-audit-chain">{t('app.audit.chain')}</h2>
          <p>{t('app.audit.chainIntro')}</p>
          <Button onClick={() => void verify()} loading={verifying}>{t('app.audit.verify')}</Button>
          {verifyError ? <ProblemNotice error={verifyError} /> : null}
          {verification && (
            <p role="status" className={verification.intact ? 'cp-notice' : 'cp-problem'}>
              {verification.intact
                ? t('app.audit.intact', { events: fmt.number(verification.events), when: fmt.dateTime(verification.verified_at, 'medium', 'short') })
                : t('app.audit.broken', { seq: fmt.number(verification.first_broken_seq ?? 0) })}
            </p>
          )}
        </section>
      )}
      <Form onSubmit={() => setFilters(draft)} aria-label={t('app.audit.filters')} className="cp-filters">
        <TextField label={t('app.audit.action')} value={draft.action} onChange={(e) => setDraft({ ...draft, action: e.target.value.trim() })} dir="ltr" />
        <TextField label={t('app.audit.objectType')} value={draft.object_type} onChange={(e) => setDraft({ ...draft, object_type: e.target.value.trim() })} dir="ltr" />
        <TextField label={t('app.audit.from')} type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
        <TextField label={t('app.audit.to')} type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
        <Button type="submit">{t('app.audit.apply')}</Button>
      </Form>
      {events.error ? <ProblemNotice error={events.error} />
        : <Table caption={t('app.audit.title')} columns={columns} rows={events.items} rowKey={(e) => `${e.chain_id}:${e.seq}`} loading={events.loading} pagination={events.pagination} empty={t('app.audit.none')} />}
      {selected && <AuditDetail event={selected} />}
    </div>
  );
}

function AuditDetail({ event }: { event: AuditEvent }) {
  const { t, fmt } = useI18n();
  const rows: [ReactNode, ReactNode][] = [
    [t('app.audit.seq'), fmt.number(event.seq)],
    [t('app.audit.action'), <code dir="ltr">{event.action}</code>],
    [t('app.audit.reason'), event.reason ?? t('app.common.none')],
    [t('app.audit.requestId'), <Id value={event.request_id ?? null} />],
    [t('app.audit.rowHash'), <code dir="ltr" className="cp-hash">{event.row_hash}</code>],
    [t('app.audit.prevHash'), <code dir="ltr" className="cp-hash">{event.prev_hash}</code>],
  ];
  return (
    <section className="cp-panel" aria-labelledby="cp-audit-detail">
      <h2 id="cp-audit-detail">{t('app.audit.event', { seq: fmt.number(event.seq) })}</h2>
      <Facts items={rows} />
      {event.details && Object.keys(event.details).length > 0 && <pre dir="ltr" className="cp-pre">{JSON.stringify(event.details, null, 2)}</pre>}
    </section>
  );
}

/** Every request by THYRON staff for time-limited access to this tenant, with its reason and period (NFR-SE-09). */
/** THYRON staff access to the tenant, read-only; also shown in the trust centre (M22). */
export function StaffAccess() {
  const { t, fmt } = useI18n();
  const label = useLabel();
  const { api } = useSession();
  const grants = useQuery(async (signal) => listOf(await api.get('/compliance/staff-access-grants', { signal })), []);
  const columns: Column<TenantStaffAccessGrant>[] = [
    { key: 'requested', header: t('app.staffAccess.requested'), rowHeader: true, cell: (g) => <When value={g.requested_at} /> },
    { key: 'scopes', header: t('app.staffAccess.scopes'), cell: (g) => fmt.list((g.scopes ?? []).map((s) => label('staffScope', s))) },
    { key: 'reason', header: t('app.staffAccess.reason'), cell: (g) => g.reason },
    { key: 'status', header: t('app.common.status'), cell: (g) => <StatusTag status={g.status} /> },
    { key: 'period', header: t('app.staffAccess.period'), cell: (g) => (g.starts_at ? <><When value={g.starts_at} /> – <When value={g.revoked_at ?? g.expires_at ?? null} /></> : t('app.common.none')) },
  ];
  return (
    <DataCard title={t('app.staffAccess.title')} query={grants} empty={(d) => d.length === 0}>
      {(d) => (
        <>
          <p>{t('app.staffAccess.intro')}</p>
          <Table caption={t('app.staffAccess.title')} columns={columns} rows={d} rowKey={(g) => g.id} />
        </>
      )}
    </DataCard>
  );
}
