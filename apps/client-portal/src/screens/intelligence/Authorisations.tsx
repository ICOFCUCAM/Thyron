import { Badge, Button, CalendarMonth, Checkbox, ConfirmAction, Form, StatusTag, Table, TextArea, TextField, useCursorPagination, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { AccessNotice, Facts, Id, Page, ProblemNotice, useLabel } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { AuthorisationCalendarEntry, LegalAuthorisation } from '../../lib/types.js';
import { INTEL_MODULES } from '../../lib/vocabulary.js';
import { When } from '../shared.js';
import { IntelNav, useAction } from './common.js';

const DAY = 86_400_000;

/** Days until an active authorisation lapses: shown as a warning in the last 14 days. */
function Expiry({ a }: { a: LegalAuthorisation }) {
  const { t, fmt } = useI18n();
  if (a.status !== 'active') return null;
  const days = Math.ceil((Date.parse(a.valid_until) - Date.now()) / DAY);
  if (days > 14) return null;
  return <Badge tone={days <= 3 ? 'danger' : 'warning'}>{t('app.intel.auth.expiresIn', { days: fmt.number(Math.max(days, 0)) })}</Badge>;
}

/**
 * Legal authorisations (specification 19 §2): an authorisation officer
 * records one as pending; a second officer (or a compliance officer)
 * verifies it against its document, or rejects it; either revokes it with a
 * reason. Collection under it stops when it lapses or is revoked. Auditors
 * read them.
 */
export function AuthorisationsScreen() {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can, access, me } = useSession();
  const [recording, setRecording] = useState(false);
  const [renewing, setRenewing] = useState<LegalAuthorisation | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const list = useCursorPagination((cursor) => api.page('/intelligence/legal-authorisations', { query: { limit: 20, ...(cursor ? { cursor } : {}) } }), []);
  if (!can('listLegalAuthorisations')) return <Page title={t('app.intel.auth.title')}><IntelNav /><AccessNotice access={access('listLegalAuthorisations')} /></Page>;
  const columns: Column<LegalAuthorisation>[] = [
    { key: 'reference', header: t('app.intel.auth.reference'), rowHeader: true, cell: (a) => (
      <Button variant="ghost" aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)}>{a.reference}</Button>) },
    { key: 'purpose', header: t('app.intel.auth.purpose'), cell: (a) => a.purpose },
    { key: 'modules', header: t('app.intel.auth.modules'), cell: (a) => a.permitted_modules.map((m) => label('module', m)).join(', ') },
    { key: 'individuals', header: t('app.intel.auth.individuals'), cell: (a) => t(a.permits_individuals ? 'app.common.yes' : 'app.common.no') },
    { key: 'period', header: t('app.intel.auth.period'), cell: (a) => <><When value={a.valid_from} style="short" /> – <When value={a.valid_until} style="short" /></> },
    { key: 'status', header: t('app.common.status'), cell: (a) => <><StatusTag status={a.status} /> <Expiry a={a} /></> },
  ];
  const selected = list.items.find((a) => a.id === open) ?? null;
  return (
    <Page title={t('app.intel.auth.title')} intro={t('app.intel.auth.intro')}
      actions={can('recordLegalAuthorisation') && !recording ? <Button variant="primary" onClick={() => setRecording(true)}>{t('app.intel.auth.record')}</Button> : undefined}>
      <IntelNav />
      {recording && <RecordForm onDone={() => { setRecording(false); list.reload(); }} />}
      {renewing && <RecordForm key={renewing.id} renews={renewing} onDone={() => { setRenewing(null); list.reload(); }} />}
      {can('getAuthorisationCalendar') && <ExpiryCalendar onOpen={(id) => setOpen(id)} />}
      {list.error ? <ProblemNotice error={list.error} /> : (
        <Table caption={t('app.intel.auth.caption')} columns={columns} rows={list.items} rowKey={(a) => a.id} loading={list.loading} pagination={list.pagination} empty={t('app.intel.auth.empty')} />
      )}
      {selected && <AuthorisationDetail a={selected} mine={selected.recorded_by === me.user.id} onChanged={() => list.reload()}
        onRenew={can('recordLegalAuthorisation') ? () => setRenewing(selected) : undefined} />}
    </Page>
  );
}

function AuthorisationDetail({ a, mine, onChanged, onRenew }: { a: LegalAuthorisation; mine: boolean; onChanged: () => void; onRenew?: () => void }) {
  const { t } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [note, setNote] = useState('');
  const act = useAction();
  async function verify(decision: 'activate' | 'reject') {
    if (await act.run(async () => {
      await api.post('/intelligence/legal-authorisations/{authorisationId}/verification', { path: { authorisationId: a.id }, body: { decision, ...(note.trim() ? { note: note.trim() } : {}) } });
    })) { toast.show({ message: t(decision === 'activate' ? 'app.intel.auth.activated' : 'app.intel.auth.rejected'), tone: 'success' }); setNote(''); onChanged(); }
  }
  return (
    <section className="cp-panel" aria-labelledby="cp-auth-detail">
      <h2 id="cp-auth-detail">{a.reference}</h2>
      <Facts items={[
        [t('app.intel.auth.legalBasis'), a.legal_basis],
        [t('app.intel.auth.authority'), a.issuing_authority],
        [t('app.intel.auth.scope'), a.subject_scope],
        [t('app.intel.auth.document'), <code dir="ltr">{a.document_ref}</code>],
        a.volume_threshold != null && [t('app.intel.auth.threshold'), a.volume_threshold],
        [t('app.intel.auth.recordedBy'), <Id value={a.recorded_by} />],
        !!a.verified_by && [t('app.intel.auth.verifiedBy'), <><Id value={a.verified_by} /> <When value={a.verified_at} /></>],
        !!a.verification_note && [t('app.intel.auth.verificationNote'), a.verification_note],
        !!a.revoked_at && [t('app.intel.auth.revoked'), <><When value={a.revoked_at} /> {a.revoke_reason}</>],
        !!a.renews_id && [t('app.intel.auth.renews'), <Id value={a.renews_id} />],
        !!a.renewal_id && [t('app.intel.auth.renewal'), <><Id value={a.renewal_id} /> {a.renewal_status ? <StatusTag status={a.renewal_status} /> : null}</>],
      ]} />
      {onRenew && (a.status === 'active' || a.status === 'expired') && !a.renewal_id && (
        <Button onClick={onRenew}>{t('app.intel.auth.renew')}</Button>
      )}
      {a.status === 'pending' && can('verifyLegalAuthorisation') && (mine
        ? <p className="cp-explain">{t('app.intel.auth.secondPerson')}</p>
        : (
          <div className="cp-stack">
            <TextArea id="cp-auth-note" label={t('app.intel.auth.verificationNote')} hint={t('app.intel.auth.verifyHint')} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="cp-row">
              <Button variant="primary" loading={act.busy} onClick={() => void verify('activate')}>{t('app.intel.auth.verify')}</Button>
              <Button loading={act.busy} onClick={() => void verify('reject')}>{t('app.intel.auth.reject')}</Button>
            </div>
          </div>
        ))}
      {(a.status === 'active' || a.status === 'pending') && can('revokeLegalAuthorisation') && (
        <ConfirmAction triggerLabel={t('app.intel.auth.revoke')} tone="danger" title={t('app.intel.auth.revokeTitle', { reference: a.reference })}
          description={t('app.intel.auth.revokeHelp')} confirmLabel={t('app.intel.auth.revoke')}
          onConfirm={async (reason) => {
            await api.post('/intelligence/legal-authorisations/{authorisationId}/revocation', { path: { authorisationId: a.id }, body: { reason } });
            toast.show({ message: t('app.intel.auth.revokedToast'), tone: 'success' }); onChanged();
          }} />
      )}
      {act.error !== null && <ProblemNotice error={act.error} />}
    </section>
  );
}

function RecordForm({ onDone, renews }: { onDone: () => void; renews?: LegalAuthorisation }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api, workspaceId } = useSession();
  const toast = useToast();
  const [f, setF] = useState(renews
    ? { reference: '', legal_basis: renews.legal_basis, issuing_authority: renews.issuing_authority ?? '', purpose: renews.purpose, subject_scope: renews.subject_scope ?? '',
        valid_from: renews.valid_until, valid_until: '', document_ref: '', volume_threshold: renews.volume_threshold != null ? String(renews.volume_threshold) : '' }
    : { reference: '', legal_basis: '', issuing_authority: '', purpose: '', subject_scope: '', valid_from: '', valid_until: '', document_ref: '', volume_threshold: '' });
  const [modules, setModules] = useState<string[]>(renews ? [...renews.permitted_modules] : []);
  const [individuals, setIndividuals] = useState(renews?.permits_individuals ?? false);
  const act = useAction();
  const ids = { reference: 'cp-la-ref', legal_basis: 'cp-la-basis', issuing_authority: 'cp-la-authority', purpose: 'cp-la-purpose', subject_scope: 'cp-la-scope',
    valid_from: 'cp-la-from', valid_until: 'cp-la-until', document_ref: 'cp-la-doc', volume_threshold: 'cp-la-threshold', permitted_modules: 'cp-la-mod-0' };
  const errors = useFormErrors(act.error, ids, { permitted_modules: modules.length === 0 && act.error === 'local' ? t('app.intel.auth.chooseModule') : undefined });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  async function submit() {
    if (modules.length === 0) { act.setError('local'); return; }
    if (await act.run(async () => {
      await api.post('/intelligence/legal-authorisations', { body: {
        workspace_id: workspaceId!, reference: f.reference.trim(), legal_basis: f.legal_basis.trim(), issuing_authority: f.issuing_authority.trim(), purpose: f.purpose.trim(),
        permitted_modules: modules as never, permits_individuals: individuals, subject_scope: f.subject_scope.trim(), valid_from: f.valid_from, valid_until: f.valid_until,
        document_ref: f.document_ref.trim(), ...(f.volume_threshold ? { volume_threshold: Number(f.volume_threshold) } : {}), ...(renews ? { renews_id: renews.id } : {}),
      } });
    })) { toast.show({ message: t('app.intel.auth.recorded'), tone: 'success' }); onDone(); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-la-new" className="cp-panel">
      <h2 id="cp-la-new">{renews ? t('app.intel.auth.renewTitle', { reference: renews.reference }) : t('app.intel.auth.recordTitle')}</h2>
      <p className="cp-muted">{t(renews ? 'app.intel.auth.renewHelp' : 'app.intel.auth.recordHelp')}</p>
      <TextField id={ids.reference} label={t('app.intel.auth.reference')} required dir="ltr" value={f.reference} error={errors.fieldError('reference')} onChange={set('reference')} />
      <TextField id={ids.legal_basis} label={t('app.intel.auth.legalBasis')} required value={f.legal_basis} error={errors.fieldError('legal_basis')} onChange={set('legal_basis')} />
      <TextField id={ids.issuing_authority} label={t('app.intel.auth.authority')} required value={f.issuing_authority} error={errors.fieldError('issuing_authority')} onChange={set('issuing_authority')} />
      <TextArea id={ids.purpose} label={t('app.intel.auth.purpose')} required rows={2} value={f.purpose} error={errors.fieldError('purpose')} onChange={set('purpose')} />
      <fieldset className="cp-fieldset">
        <legend>{t('app.intel.auth.modules')}</legend>
        {errors.fieldError('permitted_modules') && <p className="thy-field__error" role="alert">{errors.fieldError('permitted_modules')}</p>}
        {INTEL_MODULES.map((m, i) => (
          <Checkbox key={m} id={`cp-la-mod-${i}`} label={label('module', m)} checked={modules.includes(m)}
            onChange={(e) => setModules(e.target.checked ? [...modules, m] : modules.filter((x) => x !== m))} />
        ))}
      </fieldset>
      <Checkbox id="cp-la-individuals" label={t('app.intel.auth.permitsIndividuals')} hint={t('app.intel.auth.permitsIndividualsHint')} checked={individuals} onChange={(e) => setIndividuals(e.target.checked)} />
      <TextArea id={ids.subject_scope} label={t('app.intel.auth.scope')} required rows={2} value={f.subject_scope} error={errors.fieldError('subject_scope')} onChange={set('subject_scope')} />
      <TextField id={ids.valid_from} label={t('app.intel.auth.validFrom')} type="date" required value={f.valid_from} error={errors.fieldError('valid_from')} onChange={set('valid_from')} />
      <TextField id={ids.valid_until} label={t('app.intel.auth.validUntil')} type="date" required value={f.valid_until} error={errors.fieldError('valid_until')} onChange={set('valid_until')} />
      <TextField id={ids.document_ref} label={t('app.intel.auth.document')} hint={t('app.intel.auth.documentHint')} required dir="ltr" value={f.document_ref} error={errors.fieldError('document_ref')} onChange={set('document_ref')} />
      <TextField id={ids.volume_threshold} label={t('app.intel.auth.threshold')} hint={t('app.intel.auth.thresholdHint')} type="number" min={1} value={f.volume_threshold} error={errors.fieldError('volume_threshold')} onChange={set('volume_threshold')} />
      <div className="cp-row">
        <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.auth.record')}</Button>
        <Button onClick={onDone} disabled={act.busy}>{t('app.common.cancel')}</Button>
      </div>
    </Form>
  );
}

/**
 * The expiry calendar (M21; review item 148): authorisations by the day
 * they end, with their renewal. Reminders go 30 and 7 days before the end
 * (check_authorisation_expiry), until a renewal is active; a renewal is a new
 * authorisation, verified by a second person like any other.
 */
function ExpiryCalendar({ onOpen }: { onOpen: (id: string) => void }) {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const today = fmt.dayKey(new Date());
  const [month, setMonth] = useState(today.slice(0, 7));
  const q = useQuery((signal) => api.get('/intelligence/legal-authorisations/calendar', { query: { month }, signal }), [month]);
  const entries = (q.data ?? []) as AuthorisationCalendarEntry[];
  const tone = (e: AuthorisationCalendarEntry) => (e.renewal_status === 'active' ? 'success' : e.days_remaining <= 7 ? 'danger' : e.days_remaining <= 30 ? 'warning' : 'info') as 'success' | 'danger' | 'warning' | 'info';
  const status = (e: AuthorisationCalendarEntry) => (e.renewal_status === 'active' ? t('app.intel.auth.renewed') : e.renewal_status === 'pending' ? t('app.intel.auth.renewalPending')
    : e.status === 'active' ? t('app.intel.auth.renewalNeeded') : t(`ui.status.${e.status}`));
  return (
    <CalendarMonth title={t('app.intel.auth.calendarTitle')} description={t('app.intel.auth.calendarHelp')} month={month} onMonthChange={setMonth} today={today}
      loading={q.loading} error={q.error} onRetry={q.reload}
      events={entries.map((e) => ({ id: e.id, at: e.valid_until.slice(0, 10), title: e.reference, tone: tone(e), statusLabel: status(e),
        renderLink: (children) => <Button variant="ghost" size="small" onClick={() => onOpen(e.id)}>{children}</Button> }))}
      emptyTitle={t('app.intel.auth.calendarEmpty')} />
  );
}
