import { Badge, Button, Checkbox, ConfirmAction, Form, Select, StatusTag, Table, TextArea, TextField, useCursorPagination, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useEffect, useState } from 'react';
import { DataCard, Facts, Id, ProblemNotice, useLabel } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import { listOf } from '../../lib/list.js';
import type { DataSubjectRequest, SubjectLocation } from '../../lib/types.js';
import { DSR_TYPES } from '../../lib/vocabulary.js';
import { When } from '../shared.js';

type DsrType = (typeof DSR_TYPES)[number];

/**
 * Data subject requests (specification 22 §5): received, verified, then
 * worked. Once the subject's identity is verified the compliance officer
 * locates the subject's data across the data classes, exports it (access and
 * portability) or erases it (erasure). Every step is recorded on the request.
 */
export function DataSubjectRequests() {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can } = useSession();
  const [overdue, setOverdue] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const list = useCursorPagination((cursor) => api.page('/compliance/data-subject-requests', { query: { limit: 20, ...(overdue ? { overdue: true } : {}), ...(cursor ? { cursor } : {}) } }), [overdue, nonce]);
  const columns: Column<DataSubjectRequest>[] = [
    { key: 'type', header: t('app.dsr.type'), rowHeader: true, cell: (r) => <Button size="small" variant="ghost" onClick={() => setSelected(r.id)} aria-pressed={selected === r.id}>{label('dsrType', r.request_type)}</Button> },
    { key: 'status', header: t('app.common.status'), cell: (r) => <StatusTag status={r.status} /> },
    { key: 'received', header: t('app.dsr.received'), cell: (r) => <When value={r.received_at} /> },
    { key: 'due', header: t('app.compliance.due'), cell: (r) => <>{<When value={r.due_at} />}{r.overdue ? <> <Badge tone="danger">{t('app.dsr.overdue')}</Badge></> : null}</> },
    { key: 'verified', header: t('app.dsr.identity'), cell: (r) => t(r.identity_verified ? 'app.dsr.verified' : 'app.dsr.notVerified') },
  ];
  return (
    <div className="cp-stack">
      <Checkbox label={t('app.dsr.overdueOnly')} checked={overdue} onChange={(e) => setOverdue(e.target.checked)} />
      {list.error ? <ProblemNotice error={list.error} />
        : <Table caption={t('app.dsr.title')} columns={columns} rows={list.items} rowKey={(r) => r.id} loading={list.loading} pagination={list.pagination} empty={t('app.dsr.none')} />}
      {selected && <RequestDetail key={selected} requestId={selected} onChanged={() => setNonce((n) => n + 1)} />}
      {can('receiveDataSubjectRequest') && <ReceiveRequest onReceived={(id) => { setNonce((n) => n + 1); setSelected(id); }} />}
    </div>
  );
}

function ReceiveRequest({ onReceived }: { onReceived: (id: string) => void }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api } = useSession();
  const [type, setType] = useState<DsrType>('access');
  const [ref, setRef] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { request_type: 'cp-dsr-type', subject_ref: 'cp-dsr-ref', description: 'cp-dsr-desc' });
  async function submit() {
    setBusy(true); setError(null);
    try {
      const r = await api.post('/compliance/data-subject-requests', { body: { request_type: type, subject_ref: ref.trim(), ...(description.trim() ? { description: description.trim() } : {}) } });
      setRef(''); setDescription(''); setBusy(false); onReceived(r.id);
    } catch (e) { setError(e); setBusy(false); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-dsr-new" className="cp-panel">
      <h2 id="cp-dsr-new">{t('app.dsr.receive')}</h2>
      <p>{t('app.dsr.receiveIntro')}</p>
      <Select id="cp-dsr-type" label={t('app.dsr.type')} value={type} onChange={(e) => setType(e.target.value as DsrType)} options={DSR_TYPES.map((x) => ({ value: x, label: label('dsrType', x) }))} />
      <TextField id="cp-dsr-ref" label={t('app.dsr.subjectRef')} hint={t('app.dsr.subjectRefHint')} value={ref} onChange={(e) => setRef(e.target.value)} required maxLength={300} />
      <TextArea id="cp-dsr-desc" label={t('app.dsr.description')} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} />
      <Button variant="primary" type="submit" loading={busy}>{t('app.dsr.receive')}</Button>
    </Form>
  );
}

function RequestDetail({ requestId, onChanged }: { requestId: string; onChanged: () => void }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const request = useQuery((signal) => api.get('/compliance/data-subject-requests/{requestId}', { path: { requestId }, signal }), [requestId, nonce]);
  const actions = useQuery(async (signal) => listOf(await api.get('/compliance/data-subject-requests/{requestId}/actions', { path: { requestId }, signal })), [requestId, nonce], can('listDsrActions'));
  const changed = () => { setNonce((n) => n + 1); onChanged(); };
  async function update(body: { status?: 'verifying' | 'in_progress' | 'completed' | 'refused'; identity_verified?: true; response_ref?: string; refusal_reason?: string }) {
    setBusy(true); setError(null);
    try { await api.patch('/compliance/data-subject-requests/{requestId}', { path: { requestId }, body }); changed(); } catch (e) { setError(e); }
    setBusy(false);
  }
  const r = request.data;
  const working = r && r.status === 'in_progress' && r.identity_verified;
  const open = r && !['completed', 'refused'].includes(r.status);
  return (
    <DataCard title={t('app.dsr.detail')} query={request}>
      {(d) => (
        <div className="cp-stack">
          <Facts items={[
            [t('app.dsr.type'), label('dsrType', d.request_type)],
            [t('app.common.status'), <StatusTag status={d.status} />],
            [t('app.dsr.received'), <When value={d.received_at} />],
            [t('app.compliance.due'), <When value={d.due_at} />],
            [t('app.dsr.identity'), d.identity_verified ? <>{t('app.dsr.verified')} <When value={d.verified_at ?? null} /></> : t('app.dsr.notVerified')],
            [t('app.dsr.case'), <Id value={d.compliance_case_id} />],
          ]} />
          {error ? <ProblemNotice error={error} /> : null}
          {can('updateDataSubjectRequest') && open && (
            <div className="cp-row">
              {d.status === 'received' && <Button onClick={() => void update({ status: 'verifying' })} loading={busy}>{t('app.dsr.startVerifying')}</Button>}
              {d.status === 'verifying' && <Button variant="primary" onClick={() => void update({ identity_verified: true, status: 'in_progress' })} loading={busy}>{t('app.dsr.confirmIdentity')}</Button>}
              {d.status === 'in_progress' && (
                <ConfirmAction triggerLabel={t('app.dsr.complete')} title={t('app.dsr.completeTitle')} description={t('app.dsr.completeIntro')} confirmLabel={t('app.dsr.complete')}
                  reasonLabel={t('app.dsr.responseRef')} minLength={1} onConfirm={async (ref) => { await api.patch('/compliance/data-subject-requests/{requestId}', { path: { requestId }, body: { status: 'completed', response_ref: ref } }); changed(); toast.show({ message: t('app.dsr.completed'), tone: 'success' }); }} />
              )}
              <ConfirmAction triggerLabel={t('app.dsr.refuse')} title={t('app.dsr.refuseTitle')} confirmLabel={t('app.dsr.refuse')} tone="danger" triggerVariant="secondary" maxLength={2000}
                onConfirm={async (reason) => { await api.patch('/compliance/data-subject-requests/{requestId}', { path: { requestId }, body: { status: 'refused', refusal_reason: reason } }); changed(); }} />
            </div>
          )}
          {!working && open && <p className="cp-muted">{t('app.dsr.verifyFirst')}</p>}
          {working && can('locateDataSubject') && <SubjectWork request={d} onDone={changed} />}
          {can('listDsrActions') && (
            <DataCard title={t('app.dsr.steps')} headingLevel={3} query={actions} empty={(a) => a.length === 0}>
              {(a) => (
                <ol className="cp-list">
                  {a.map((x) => <li key={x.id}>{label('dsrAction', x.action)} <span className="cp-muted"><When value={x.performed_at} /> · <Id value={x.performed_by} /></span></li>)}
                </ol>
              )}
            </DataCard>
          )}
        </div>
      )}
    </DataCard>
  );
}

/** Locate, then export or erase. The search terms are sent to the API only; they are not kept in the page's address or storage. */
function SubjectWork({ request, onDone }: { request: DataSubjectRequest; onDone: () => void }) {
  const { t, fmt } = useI18n();
  const label = useLabel();
  const { api, can } = useSession();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [userId, setUserId] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [found, setFound] = useState<{ user_ids: string[]; results: SubjectLocation[] } | null>(null);
  const [download, setDownload] = useState<{ url: string; sha256: string; records: number } | null>(null);
  const [eraseUser, setEraseUser] = useState('');
  const [confirmErase, setConfirmErase] = useState(false);
  const errors = useFormErrors(error, { email: 'cp-subj-email', user_id: 'cp-subj-user', name: 'cp-subj-name' });
  useEffect(() => () => { if (download) URL.revokeObjectURL(download.url); }, [download]);

  async function locate() {
    setBusy(true); setError(null); setFound(null);
    try {
      const body = { ...(email.trim() ? { email: email.trim() } : {}), ...(userId.trim() ? { user_id: userId.trim() } : {}), ...(name.trim() ? { name: name.trim() } : {}) };
      const r = await api.post('/compliance/data-subject-requests/{requestId}/subject-search', { path: { requestId: request.id }, body });
      setFound({ user_ids: r.user_ids, results: r.results }); setEraseUser(r.user_ids[0] ?? ''); onDone();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  async function exportRecords(user: string) {
    setBusy(true); setActionError(null);
    try {
      const x = await api.post('/compliance/data-subject-requests/{requestId}/subject-export', { path: { requestId: request.id }, body: { user_id: user } });
      if (download) URL.revokeObjectURL(download.url);
      setDownload({ url: URL.createObjectURL(new Blob([x.body], { type: 'application/x-ndjson' })), sha256: x.sha256, records: x.records }); onDone();
    } catch (e) { setActionError(e); }
    setBusy(false);
  }
  async function erase() {
    setBusy(true); setActionError(null);
    try {
      const x = await api.post('/compliance/data-subject-requests/{requestId}/erasure', { path: { requestId: request.id }, body: { user_id: eraseUser, confirm: true } });
      toast.show({ message: t(x.identity_anonymised ? 'app.dsr.erased' : 'app.dsr.erasedHere'), tone: 'success' });
      setConfirmErase(false); setFound(null); onDone();
    } catch (e) { setActionError(e); }
    setBusy(false);
  }
  const columns: Column<SubjectLocation>[] = [
    { key: 'class', header: t('app.retention.dataClass'), rowHeader: true, cell: (l) => label('dataClass', l.data_class) },
    { key: 'table', header: t('app.dsr.where'), cell: (l) => <code dir="ltr">{l.table_name}</code> },
    { key: 'records', header: t('app.dsr.records'), cell: (l) => fmt.number(l.records) },
  ];
  const exportable = request.request_type === 'access' || request.request_type === 'portability';
  return (
    <div className="cp-stack">
      <Form onSubmit={() => void locate()} errors={errors} aria-labelledby="cp-subj-search" className="cp-panel">
        <h3 id="cp-subj-search">{t('app.dsr.search')}</h3>
        <p>{t('app.dsr.searchIntro')}</p>
        <TextField id="cp-subj-email" label={t('app.dsr.email')} type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" />
        <TextField id="cp-subj-user" label={t('app.dsr.userId')} autoComplete="off" value={userId} onChange={(e) => setUserId(e.target.value)} dir="ltr" />
        <TextField id="cp-subj-name" label={t('app.dsr.name')} hint={t('app.dsr.nameHint')} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        <Button variant="primary" type="submit" loading={busy} disabled={!email.trim() && !userId.trim() && !name.trim()}>{t('app.dsr.search')}</Button>
      </Form>
      {actionError ? <ProblemNotice error={actionError} /> : null}
      {found && (
        <section className="cp-panel" aria-labelledby="cp-subj-found">
          <h3 id="cp-subj-found">{t('app.dsr.found', { accounts: fmt.number(found.user_ids.length) })}</h3>
          <Table caption={t('app.dsr.foundCaption')} columns={columns} rows={found.results} rowKey={(l) => l.table_name} empty={t('app.dsr.nothingFound')} />
          {found.user_ids.length > 1 && (
            <Select label={t('app.dsr.account')} value={eraseUser} onChange={(e) => setEraseUser(e.target.value)} options={found.user_ids.map((u) => ({ value: u, label: u }))} />
          )}
          {exportable && can('exportDataSubject') && eraseUser && <Button onClick={() => void exportRecords(eraseUser)} loading={busy}>{t('app.dsr.export')}</Button>}
          {request.request_type === 'erasure' && can('eraseDataSubject') && eraseUser && (
            <div className="cp-danger-zone">
              <p>{t('app.dsr.eraseIntro')}</p>
              <Checkbox label={t('app.dsr.eraseConfirm')} checked={confirmErase} onChange={(e) => setConfirmErase(e.target.checked)} />
              <Button variant="danger" disabled={!confirmErase} loading={busy} onClick={() => void erase()}>{t('app.dsr.erase')}</Button>
            </div>
          )}
        </section>
      )}
      {download && (
        <p className="cp-notice" role="status">
          {t('app.dsr.exportReady', { records: fmt.number(download.records) })}{' '}
          <a className="thy-link" href={download.url} download={`subject-${request.id}.jsonl`}>{t('app.dsr.downloadExport')}</a>{' '}
          <span className="cp-muted">{t('app.dsr.sha256')} <code dir="ltr" className="cp-hash">{download.sha256}</code></span>
        </p>
      )}
    </div>
  );
}
