import { Badge, Button, Checkbox, ConfirmAction, Form, Select, StatusTag, Table, Tabs, TextArea, TextField, useCursorPagination, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { isApiError } from '@thyron/web-core';
import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { AccessNotice, AppLink, DataCard, Facts, Id, Loading, Page, ProblemNotice, useLabel } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { collect, useQuery } from '../../lib/async.js';
import { filterFrom } from '../../lib/list.js';
import type { Case, CaseAccessGrant, CaseExport, EvidenceItem, Finding } from '../../lib/types.js';
import { ACCESS_LEVELS, CASE_STATUSES, CASE_TYPES, CLASSIFICATIONS, CONFIDENCE, CUSTODY_ACTIONS } from '../../lib/vocabulary.js';
import { NotFoundScreenBody } from '../NotFound.js';
import { When } from '../shared.js';
import { AnalysesTab, AssistantTab, BriefingsTab, CapturesTab, ChecklistTab, NotesTab, saveBlob, TasksTab, TemplatesPanel } from './CaseWorkbench.js';
import { downloadJson, instant, IntelNav, sha256Hex, useAction } from './common.js';
import { EvidenceViewer } from './EvidenceViewer.js';
import { CaseGuests, TeamChannel } from '../integrations/Collaboration.js';
import { StoredIn } from '../trust/explain.js';

type CaseType = (typeof CASE_TYPES)[number];
type Classification = (typeof CLASSIFICATIONS)[number];

/**
 * Cases (specification 19 §4; ADR-0033): need-to-know. A case investigator
 * opens one and leads it; the lead (or a `manage` holder) grants others
 * access with a reason. Only members with access see a case at all.
 */
export function CasesScreen() {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can, access } = useSession();
  const [params] = useSearchParams();
  const [status, setStatus] = useState<(typeof CASE_STATUSES)[number] | ''>(() => filterFrom(params, 'status', CASE_STATUSES, 'open'));
  const [opening, setOpening] = useState(false);
  const [templates, setTemplates] = useState(false);
  const list = useCursorPagination((cursor) => api.page('/intelligence/cases', { query: { limit: 20, ...(cursor ? { cursor } : {}), ...(status ? { status } : {}) } }), [status]);
  if (!can('listCases')) return <Page title={t('app.intel.cases.title')}><IntelNav /><AccessNotice access={access('listCases')} /></Page>;
  const columns: Column<Case>[] = [
    { key: 'number', header: t('app.intel.cases.number'), rowHeader: true, cell: (c) => <AppLink to={`/intelligence/cases/${c.id}`}>{c.case_number}</AppLink> },
    { key: 'title', header: t('app.intel.cases.caseTitle'), cell: (c) => c.title },
    { key: 'type', header: t('app.intel.cases.type'), cell: (c) => label('intelCaseType', c.case_type) },
    { key: 'classification', header: t('app.intel.cases.classification'), cell: (c) => <Badge tone={c.classification === 'secret' || c.classification === 'confidential' ? 'danger' : 'neutral'}>{label('classification', c.classification)}</Badge> },
    { key: 'access', header: t('app.intel.cases.myAccess'), cell: (c) => label('caseAccess', c.my_access) },
    { key: 'status', header: t('app.common.status'), cell: (c) => <StatusTag status={c.status} /> },
    { key: 'opened', header: t('app.intel.cases.opened'), cell: (c) => <When value={c.opened_at} /> },
  ];
  return (
    <Page title={t('app.intel.cases.title')} intro={t('app.intel.cases.intro')}
      actions={<div className="cp-row">
        {can('listCaseTemplates') && <Button aria-expanded={templates} onClick={() => setTemplates(!templates)}>{t('app.intel.templates.title')}</Button>}
        {can('openCase') && !opening && <Button variant="primary" onClick={() => setOpening(true)}>{t('app.intel.cases.open')}</Button>}
      </div>}>
      <IntelNav />
      {templates && <TemplatesPanel />}
      {opening && <OpenCase onDone={() => { setOpening(false); list.reload(); }} />}
      <div className="cp-filters">
        <Select label={t('app.common.status')} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}
          options={[{ value: '', label: t('app.common.all') }, ...CASE_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))]} />
      </div>
      {list.error ? <ProblemNotice error={list.error} /> : (
        <Table caption={t('app.intel.cases.caption')} columns={columns} rows={list.items} rowKey={(c) => c.id} loading={list.loading} pagination={list.pagination} empty={t('app.intel.cases.empty')} />
      )}
    </Page>
  );
}

function OpenCase({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api, workspaceId } = useSession();
  const toast = useToast();
  const navigate = useNavigate();
  const [number, setNumber] = useState('');
  const [title, setTitle] = useState('');
  const [type, setType] = useState<CaseType | ''>('');
  const [classification, setClassification] = useState<Classification>('restricted');
  const [authorisation, setAuthorisation] = useState('');
  const [template, setTemplate] = useState('');
  const templates = useQuery((signal) => (type ? api.get('/intelligence/case-templates', { query: { case_type: type, status: 'active' }, signal }) : Promise.resolve([])), [type]);
  const act = useAction();
  const errors = useFormErrors(act.error, { case_number: 'cp-case-number', title: 'cp-case-title', case_type: 'cp-case-type', classification: 'cp-case-class', authorisation_id: 'cp-case-auth', template_id: 'cp-case-template' });
  async function submit() {
    let id = '';
    if (await act.run(async () => {
      id = (await api.post('/intelligence/cases', { body: { workspace_id: workspaceId!, case_number: number.trim(), title: title.trim(), case_type: type as CaseType, classification,
        ...(authorisation.trim() ? { authorisation_id: authorisation.trim() } : {}), ...(template ? { template_id: template } : {}) } })).id;
    })) { toast.show({ message: t('app.intel.cases.openedToast'), tone: 'success' }); onDone(); void navigate(`/intelligence/cases/${id}`); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-case-new" className="cp-panel">
      <h2 id="cp-case-new">{t('app.intel.cases.openTitle')}</h2>
      <TextField id="cp-case-number" label={t('app.intel.cases.number')} required dir="ltr" value={number} error={errors.fieldError('case_number')} onChange={(e) => setNumber(e.target.value)} />
      <TextField id="cp-case-title" label={t('app.intel.cases.caseTitle')} required value={title} error={errors.fieldError('title')} onChange={(e) => setTitle(e.target.value)} />
      <Select id="cp-case-type" label={t('app.intel.cases.type')} required value={type} placeholder={t('app.intel.cases.chooseType')} error={errors.fieldError('case_type')}
        onChange={(e) => setType(e.target.value as CaseType)} options={CASE_TYPES.map((c) => ({ value: c, label: label('intelCaseType', c) }))} />
      {(templates.data ?? []).length > 0 && (
        <Select id="cp-case-template" label={t('app.intel.templates.choose')} hint={t('app.intel.templates.chooseHint')} value={template} onChange={(e) => setTemplate(e.target.value)}
          options={[{ value: '', label: t('app.intel.templates.none') }, ...(templates.data ?? []).map((x) => ({ value: x.id, label: `${x.name} (v${x.version})` }))]} />
      )}
      <Select id="cp-case-class" label={t('app.intel.cases.classification')} value={classification} onChange={(e) => setClassification(e.target.value as Classification)}
        options={CLASSIFICATIONS.map((c) => ({ value: c, label: label('classification', c) }))} />
      <TextField id="cp-case-auth" label={t('app.intel.tasks.authorisation')} hint={t('app.intel.cases.authorisationHint')} dir="ltr" value={authorisation} error={errors.fieldError('authorisation_id')} onChange={(e) => setAuthorisation(e.target.value)} />
      <div className="cp-row">
        <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.cases.open')}</Button>
        <Button onClick={onDone} disabled={act.busy}>{t('app.common.cancel')}</Button>
      </div>
    </Form>
  );
}

/** One case: its facts and access, findings, evidence with the chain of custody, and court exports. */
export function CaseDetailScreen() {
  const { t } = useI18n();
  const label = useLabel();
  const { caseId = '' } = useParams();
  const { api, can } = useSession();
  const [nonce, setNonce] = useState(0);
  const q = useQuery((signal) => api.get('/intelligence/cases/{caseId}', { path: { caseId }, signal }), [caseId, nonce]);
  if (q.error) return isApiError(q.error) && q.error.status === 404 ? <NotFoundScreenBody /> : <Page title={t('app.intel.cases.title')}><ProblemNotice error={q.error} /></Page>;
  if (!q.data) return <Page title={t('app.intel.cases.title')}><Loading /></Page>;
  const c = q.data;
  const tabs = [
    { id: 'findings', label: t('app.intel.findings.title'), content: <Findings c={c} /> },
    ...(can('listCaseChecklist') ? [{ id: 'checklist', label: t('app.intel.checklist.title'), content: <ChecklistTab c={c} /> }] : []),
    ...(can('listCaseNotes') ? [{ id: 'notes', label: t('app.intel.notes.title'), content: <NotesTab c={c} /> }] : []),
    ...(can('listCaseTasks') ? [{ id: 'tasks', label: t('app.intel.caseTasks.title'), content: <TasksTab c={c} /> }] : []),
    ...(can('listCaseAnalyses') ? [{ id: 'analyses', label: t('app.intel.analyses.title'), content: <AnalysesTab c={c} /> }] : []),
    ...(can('listAiTasks') ? [{ id: 'assistant', label: t('app.intel.assistant.title'), content: <AssistantTab c={c} /> }] : []),
    ...(can('listEvidence') ? [{ id: 'evidence', label: t('app.intel.evidence.title'), content: <Evidence c={c} /> }] : []),
    ...(can('listWebCaptures') ? [{ id: 'captures', label: t('app.intel.captures.title'), content: <CapturesTab c={c} /> }] : []),
    ...(can('listBriefingNotes') ? [{ id: 'briefings', label: t('app.intel.briefings.title'), content: <BriefingsTab c={c} /> }] : []),
    ...(can('listCaseExports') ? [{ id: 'exports', label: t('app.intel.exports.title'), content: <Exports c={c} /> }] : []),
    { id: 'access', label: t('app.intel.grants.title'), content: <Grants c={c} onChanged={() => setNonce((n) => n + 1)} /> },
  ];
  return (
    <Page title={`${c.case_number} · ${c.title}`}>
      <p className="cp-breadcrumb"><AppLink to="/intelligence/cases">{t('app.intel.cases.back')}</AppLink></p>
      <Facts items={[
        [t('app.common.status'), <StatusTag status={c.status} />],
        [t('app.intel.cases.type'), label('intelCaseType', c.case_type)],
        [t('app.intel.cases.classification'), label('classification', c.classification)],
        [t('app.intel.cases.lead'), <Id value={c.lead_investigator} />],
        [t('app.intel.cases.myAccess'), label('caseAccess', c.my_access)],
        !!c.authorisation_id && [t('app.intel.tasks.authorisation'), <Id value={c.authorisation_id} />],
        [t('app.intel.cases.opened'), <When value={c.opened_at} />],
        [t('app.trust.residency.storedIn'), <StoredIn type="case" id={c.id} />],
        !!c.status_reason && [t('app.intel.cases.statusReason'), c.status_reason],
        c.checklist_open_required != null && c.checklist_open_required > 0 && [t('app.intel.checklist.openRequired'), <Badge tone="warning">{c.checklist_open_required}</Badge>],
      ]} />
      <Tabs label={t('app.intel.cases.parts')} tabs={tabs} />
      {can('listCaseChannelMessages') && <TeamChannel subject="case" id={c.id} closed={c.status !== 'open'} />}
      {can('listCaseGuests') && <CaseGuests caseId={c.id} />}
    </Page>
  );
}

function Findings({ c }: { c: Case }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can, me } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const list = useQuery((signal) => collect(api.paginate('/intelligence/cases/{caseId}/findings', { path: { caseId: c.id }, signal })), [c.id, nonce]);
  const [statement, setStatement] = useState('');
  const [confidence, setConfidence] = useState<(typeof CONFIDENCE)[number]>('moderate');
  const [consequential, setConsequential] = useState(true);
  const act = useAction();
  const errors = useFormErrors(act.error, { statement: 'cp-fd-statement', confidence: 'cp-fd-conf' });
  const writer = can('createFinding') && c.status === 'open' && c.my_access !== 'read';
  async function create(status: 'draft' | 'pending_review') {
    if (await act.run(async () => {
      await api.post('/intelligence/cases/{caseId}/findings', { path: { caseId: c.id }, body: { statement: statement.trim(), confidence, consequential, status } });
    })) { toast.show({ message: t(status === 'draft' ? 'app.intel.findings.drafted' : 'app.intel.findings.submitted'), tone: 'success' }); setStatement(''); setNonce((n) => n + 1); }
  }
  const review = useAction();
  async function decide(f: Finding, decision: 'submit' | 'release', ) {
    if (await review.run(async () => { await api.post('/intelligence/findings/{findingId}/review', { path: { findingId: f.id }, body: { decision } }); })) {
      toast.show({ message: t(`app.intel.findings.decided.${decision}`), tone: 'success' }); setNonce((n) => n + 1);
    }
  }
  const columns: Column<Finding>[] = [
    { key: 'statement', header: t('app.intel.findings.statement'), rowHeader: true, cell: (f) => f.statement },
    { key: 'confidence', header: t('app.intel.findings.confidence'), cell: (f) => label('confidence', f.confidence) },
    { key: 'flags', header: t('app.intel.findings.flags'), cell: (f) => <>{f.consequential && <Badge tone="warning">{t('app.intel.findings.consequential')}</Badge>} {f.ai_assisted && <Badge tone="info">{t('app.intel.findings.aiAssisted')}</Badge>}</> },
    { key: 'status', header: t('app.common.status'), cell: (f) => <><StatusTag status={f.status} />{f.reviewed_by ? <> <Id value={f.reviewed_by} /></> : null}</> },
    ...(writer ? [{ key: 'actions', header: t('app.common.actions'), cell: (f: Finding) => (
      <div className="cp-row">
        {f.status === 'draft' && f.created_by === me.user.id && <Button size="small" loading={review.busy} onClick={() => void decide(f, 'submit')}>{t('app.intel.findings.submit')}</Button>}
        {f.status === 'pending_review' && (f.created_by === me.user.id && f.consequential
          ? <span className="cp-muted">{t('app.intel.findings.awaitsSecond')}</span>
          : <Button size="small" variant="primary" loading={review.busy} onClick={() => void decide(f, 'release')}>{t('app.intel.findings.release')}</Button>)}
        {f.status !== 'withdrawn' && (
          <ConfirmAction triggerLabel={t('app.intel.findings.withdraw')} triggerVariant="secondary" tone="danger" title={t('app.intel.findings.withdrawTitle')}
            description={t('app.intel.findings.withdrawHelp')} confirmLabel={t('app.intel.findings.withdraw')}
            onConfirm={async (note) => {
              await api.post('/intelligence/findings/{findingId}/review', { path: { findingId: f.id }, body: { decision: 'withdraw', note } });
              toast.show({ message: t('app.intel.findings.decided.withdraw'), tone: 'success' }); setNonce((n) => n + 1);
            }} />
        )}
      </div>) }] : []),
  ];
  return (
    <div className="cp-stack">
      <p className="cp-muted">{t('app.intel.findings.intro')}</p>
      {review.error !== null && <ProblemNotice error={review.error} />}
      <DataCard title={t('app.intel.findings.title')} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.intel.findings.title')} columns={columns} rows={d} rowKey={(f) => f.id} />}
      </DataCard>
      {writer && (
        <Form onSubmit={() => void create('pending_review')} errors={errors} aria-labelledby="cp-fd-new" className="cp-panel">
          <h2 id="cp-fd-new">{t('app.intel.findings.add')}</h2>
          <TextArea id="cp-fd-statement" label={t('app.intel.findings.statement')} required rows={3} value={statement} error={errors.fieldError('statement')} onChange={(e) => setStatement(e.target.value)} />
          <Select id="cp-fd-conf" label={t('app.intel.findings.confidence')} value={confidence} onChange={(e) => setConfidence(e.target.value as typeof confidence)}
            options={CONFIDENCE.map((x) => ({ value: x, label: label('confidence', x) }))} />
          <Checkbox id="cp-fd-consequential" label={t('app.intel.findings.consequential')} hint={t('app.intel.findings.consequentialHint')} checked={consequential} onChange={(e) => setConsequential(e.target.checked)} />
          <div className="cp-row">
            <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.findings.submitForReview')}</Button>
            <Button onClick={() => void create('draft')} loading={act.busy}>{t('app.intel.findings.saveDraft')}</Button>
          </div>
        </Form>
      )}
    </div>
  );
}

function Evidence({ c }: { c: Case }) {
  const { t, fmt } = useI18n();
  const { api, can } = useSession();
  const [nonce, setNonce] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery((signal) => collect(api.paginate('/intelligence/cases/{caseId}/evidence', { path: { caseId: c.id }, signal })), [c.id, nonce]);
  const columns: Column<EvidenceItem>[] = [
    { key: 'number', header: t('app.intel.evidence.number'), rowHeader: true, cell: (e) => (
      <Button variant="ghost" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)}>{e.evidence_number}</Button>) },
    { key: 'description', header: t('app.intel.evidence.description'), cell: (e) => <>{e.description}{e.derived_from ? <> <Badge tone="info">{t('app.intel.viewer.redactedCopy')}</Badge></> : null}{e.capture_id ? <> <Badge tone="info">{t('app.intel.viewer.kinds.web_capture')}</Badge></> : null}</> },
    { key: 'sha', header: t('app.intel.evidence.sha256'), cell: (e) => <code dir="ltr" className="cp-id" title={e.sha256}>{e.sha256.slice(0, 16)}</code> },
    { key: 'size', header: t('app.intel.evidence.size'), cell: (e) => fmt.number(Number(e.size_bytes)) },
    { key: 'acquired', header: t('app.intel.evidence.acquired'), cell: (e) => <When value={e.acquired_at} /> },
  ];
  const item = (list.data ?? []).find((e) => e.id === open) ?? null;
  return (
    <div className="cp-stack">
      <p className="cp-muted">{t('app.intel.evidence.intro')}</p>
      <DataCard title={t('app.intel.evidence.title')} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.intel.evidence.title')} columns={columns} rows={d} rowKey={(e) => e.id} />}
      </DataCard>
      {item && <EvidenceViewer c={c} item={item} onRedacted={() => setNonce((n) => n + 1)} />}
      {item && <Custody item={item} />}
      {can('uploadEvidence') && c.status === 'open' && c.my_access !== 'read' && <RegisterEvidence c={c} onDone={() => setNonce((n) => n + 1)} />}
    </div>
  );
}

/** Upload (write-once store), then register with the hash computed here; the server re-reads the object and refuses a mismatch. */
function RegisterEvidence({ c, onDone }: { c: Case; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [number, setNumber] = useState('');
  const [description, setDescription] = useState('');
  const [method, setMethod] = useState('');
  const [acquiredAt, setAcquiredAt] = useState('');
  const act = useAction();
  const errors = useFormErrors(act.error, { evidence_number: 'cp-ev-number', description: 'cp-ev-desc', acquisition_method: 'cp-ev-method', acquired_at: 'cp-ev-at', upload_ref: 'cp-ev-file', sha256: 'cp-ev-file' },
    { upload_ref: act.error === 'no-file' ? t('app.intel.evidence.chooseFile') : undefined });
  async function submit() {
    if (!file) { act.setError('no-file'); return; }
    if (await act.run(async () => {
      const bytes = await file.arrayBuffer();
      const sha256 = await sha256Hex(bytes);
      const up = await api.post('/intelligence/cases/{caseId}/evidence-uploads', { path: { caseId: c.id }, body: new Uint8Array(bytes) });
      await api.post('/intelligence/cases/{caseId}/evidence', { path: { caseId: c.id }, body: {
        evidence_number: number.trim(), description: description.trim(), upload_ref: up.upload_ref, sha256, acquired_at: instant(acquiredAt) ?? acquiredAt, acquisition_method: method.trim() } });
    })) { toast.show({ message: t('app.intel.evidence.registered'), tone: 'success' }); setFile(null); setNumber(''); setDescription(''); setMethod(''); onDone(); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-ev-new" className="cp-panel">
      <h2 id="cp-ev-new">{t('app.intel.evidence.register')}</h2>
      <div className="thy-field">
        <label htmlFor="cp-ev-file" className="thy-field__label">{t('app.intel.evidence.file')}</label>
        <p id="cp-ev-file-hint" className="thy-field__hint">{t('app.intel.evidence.fileHint')}</p>
        <input id="cp-ev-file" type="file" aria-describedby="cp-ev-file-hint" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        {errors.fieldError('upload_ref') && <p className="thy-field__error" role="alert">{errors.fieldError('upload_ref')}</p>}
      </div>
      <TextField id="cp-ev-number" label={t('app.intel.evidence.number')} required dir="ltr" value={number} error={errors.fieldError('evidence_number')} onChange={(e) => setNumber(e.target.value)} />
      <TextArea id="cp-ev-desc" label={t('app.intel.evidence.description')} required rows={2} value={description} error={errors.fieldError('description')} onChange={(e) => setDescription(e.target.value)} />
      <TextField id="cp-ev-method" label={t('app.intel.evidence.method')} hint={t('app.intel.evidence.methodHint')} required value={method} error={errors.fieldError('acquisition_method')} onChange={(e) => setMethod(e.target.value)} />
      <TextField id="cp-ev-at" label={t('app.intel.evidence.acquired')} type="datetime-local" required value={acquiredAt} error={errors.fieldError('acquired_at')} onChange={(e) => setAcquiredAt(e.target.value)} />
      <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.evidence.registerButton')}</Button>
    </Form>
  );
}

/** The chain of custody of one item, its verification, and recording a handling. */
export function Custody({ item }: { item: EvidenceItem }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const log = useQuery((signal) => api.get('/intelligence/evidence/{evidenceId}/custody-events', { path: { evidenceId: item.id }, signal }), [item.id, nonce]);
  const [action, setAction] = useState<(typeof CUSTODY_ACTIONS)[number]>('accessed');
  const [reason, setReason] = useState('');
  const [to, setTo] = useState('');
  const verify = useAction();
  const [result, setResult] = useState<{ intact: boolean; object_intact: boolean; events: number; first_broken_seq: number | null } | null>(null);
  const act = useAction();
  const errors = useFormErrors(act.error, { action: 'cp-cu-action', reason: 'cp-cu-reason', to_custodian: 'cp-cu-to' });
  async function record() {
    if (await act.run(async () => {
      await api.post('/intelligence/evidence/{evidenceId}/custody-events', { path: { evidenceId: item.id }, body: { action, reason: reason.trim(), ...(action === 'transferred' ? { to_custodian: to.trim() } : {}) } });
    })) { toast.show({ message: t('app.intel.custody.recorded'), tone: 'success' }); setReason(''); setNonce((n) => n + 1); }
  }
  return (
    <section className="cp-panel" aria-labelledby="cp-custody">
      <h2 id="cp-custody">{t('app.intel.custody.title', { number: item.evidence_number })}</h2>
      <DataCard title={t('app.intel.custody.log')} headingLevel={3} query={log} empty={(d) => d.length === 0}>
        {(d) => (
          <ol className="cp-timeline">
            {d.map((e) => (
              <li key={e.seq}>
                <When value={e.occurred_at} /> <Badge>{label('custodyAction', e.action)}</Badge> <Id value={e.actor_id} />{e.to_custodian ? <> → <Id value={e.to_custodian} /></> : null} {e.reason}
              </li>
            ))}
          </ol>
        )}
      </DataCard>
      {can('verifyCustodyChain') && (
        <div className="cp-row">
          <Button loading={verify.busy} onClick={() => void verify.run(async () => { setResult(await api.post('/intelligence/evidence/{evidenceId}/verification', { path: { evidenceId: item.id } })); })}>
            {t('app.intel.custody.verify')}
          </Button>
          {result && (result.intact && result.object_intact
            ? <Badge tone="success">{t('app.intel.custody.intact', { events: result.events })}</Badge>
            : <Badge tone="danger">{t('app.intel.custody.broken', { seq: result.first_broken_seq ?? 0 })}</Badge>)}
          {verify.error !== null && <ProblemNotice error={verify.error} />}
        </div>
      )}
      {can('recordCustodyEvent') && (
        <Form onSubmit={() => void record()} errors={errors} aria-labelledby="cp-cu-new">
          <h3 id="cp-cu-new">{t('app.intel.custody.record')}</h3>
          <Select id="cp-cu-action" label={t('app.intel.custody.action')} hint={t('app.intel.custody.actionHint')} value={action} onChange={(e) => setAction(e.target.value as typeof action)}
            options={CUSTODY_ACTIONS.map((a) => ({ value: a, label: label('custodyAction', a) }))} />
          {action === 'transferred' && <TextField id="cp-cu-to" label={t('app.intel.custody.to')} hint={t('app.intel.custody.toHint')} required dir="ltr" value={to} error={errors.fieldError('to_custodian')} onChange={(e) => setTo(e.target.value)} />}
          <TextArea id="cp-cu-reason" label={t('ui.confirm.reasonLabel')} required rows={2} value={reason} error={errors.fieldError('reason')} onChange={(e) => setReason(e.target.value)} />
          <Button type="submit" loading={act.busy}>{t('app.intel.custody.recordButton')}</Button>
        </Form>
      )}
    </section>
  );
}

function Exports({ c }: { c: Case }) {
  const { t, fmt } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const list = useQuery((signal) => api.get('/intelligence/cases/{caseId}/exports', { path: { caseId: c.id }, signal }), [c.id, nonce]);
  const [purpose, setPurpose] = useState('');
  const act = useAction();
  const dl = useAction();
  const errors = useFormErrors(act.error, { purpose: 'cp-ex-purpose' });
  async function create() {
    if (await act.run(async () => { await api.post('/intelligence/cases/{caseId}/exports', { path: { caseId: c.id }, body: { purpose: purpose.trim() } }); })) {
      toast.show({ message: t('app.intel.exports.built'), tone: 'success' }); setPurpose(''); setNonce((n) => n + 1);
    }
  }
  const columns: Column<CaseExport>[] = [
    { key: 'created', header: t('app.intel.exports.created'), rowHeader: true, cell: (x) => <When value={x.created_at} /> },
    { key: 'purpose', header: t('app.intel.exports.purpose'), cell: (x) => x.purpose },
    { key: 'items', header: t('app.intel.exports.items'), cell: (x) => fmt.number(x.item_count) },
    { key: 'manifest', header: t('app.intel.exports.manifest'), cell: (x) => <code dir="ltr" className="cp-id" title={x.manifest_sha256}>{x.manifest_sha256.slice(0, 16)}</code> },
    ...(can('getCaseExportPackage') ? [{ key: 'download', header: t('app.common.actions'), cell: (x: CaseExport) => (
      <div className="cp-row">
      <Button size="small" loading={dl.busy} onClick={() => void dl.run(async () => {
        downloadJson(`${c.case_number}-export-${x.id.slice(0, 8)}.json`, await api.get('/intelligence/case-exports/{exportId}/package', { path: { exportId: x.id } }));
      })}>{t('app.intel.exports.download')}</Button>
      <Button size="small" loading={dl.busy} onClick={() => void dl.run(async () => {
        const pkg = await api.get('/intelligence/case-exports/{exportId}/package', { path: { exportId: x.id } });
        const b64 = pkg.files['custody-report.pdf'];
        if (b64) saveBlob(`${c.case_number}-custody-report.pdf`, new Blob([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))]));
      })}>{t('app.intel.exports.report')}</Button>
      </div>) }] : []),
  ];
  return (
    <div className="cp-stack">
      <p className="cp-muted">{t('app.intel.exports.intro')}</p>
      {dl.error !== null && <ProblemNotice error={dl.error} />}
      <DataCard title={t('app.intel.exports.title')} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.intel.exports.title')} columns={columns} rows={d} rowKey={(x) => x.id} />}
      </DataCard>
      {can('exportCase') && (
        <Form onSubmit={() => void create()} errors={errors} aria-labelledby="cp-ex-new" className="cp-panel">
          <h2 id="cp-ex-new">{t('app.intel.exports.build')}</h2>
          <TextArea id="cp-ex-purpose" label={t('app.intel.exports.purpose')} hint={t('app.intel.exports.purposeHint')} required rows={2} value={purpose} error={errors.fieldError('purpose')} onChange={(e) => setPurpose(e.target.value)} />
          <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.exports.buildButton')}</Button>
        </Form>
      )}
    </div>
  );
}

function Grants({ c, onChanged }: { c: Case; onChanged: () => void }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const list = useQuery((signal) => collect(api.paginate('/intelligence/cases/{caseId}/access-grants', { path: { caseId: c.id }, signal })), [c.id, nonce]);
  const [user, setUser] = useState('');
  const [level, setLevel] = useState<(typeof ACCESS_LEVELS)[number]>('read');
  const [reason, setReason] = useState('');
  const [expires, setExpires] = useState('');
  const act = useAction();
  const errors = useFormErrors(act.error, { user_id: 'cp-gr-user', access_level: 'cp-gr-level', reason: 'cp-gr-reason', expires_at: 'cp-gr-expires' });
  const manage = c.my_access === 'lead' || c.my_access === 'manage';
  async function grant() {
    if (await act.run(async () => {
      await api.post('/intelligence/cases/{caseId}/access-grants', { path: { caseId: c.id }, body: { user_id: user.trim(), access_level: level, reason: reason.trim(), ...(instant(expires) ? { expires_at: instant(expires)! } : {}) } });
    })) { toast.show({ message: t('app.intel.grants.granted'), tone: 'success' }); setUser(''); setReason(''); setNonce((n) => n + 1); onChanged(); }
  }
  const columns: Column<CaseAccessGrant>[] = [
    { key: 'user', header: t('app.intel.grants.person'), rowHeader: true, cell: (g) => <Id value={g.user_id} /> },
    { key: 'level', header: t('app.intel.grants.level'), cell: (g) => label('caseAccess', g.access_level) },
    { key: 'reason', header: t('app.intel.grants.reason'), cell: (g) => g.reason ?? '' },
    { key: 'expires', header: t('app.intel.grants.expires'), cell: (g) => <When value={g.expires_at} /> },
    { key: 'status', header: t('app.common.status'), cell: (g) => <StatusTag status={g.revoked_at ? 'revoked' : 'active'} /> },
    ...(manage ? [{ key: 'actions', header: t('app.common.actions'), cell: (g: CaseAccessGrant) => (g.revoked_at ? null : (
      <ConfirmAction triggerLabel={t('app.intel.grants.revoke')} triggerVariant="secondary" tone="danger" title={t('app.intel.grants.revokeTitle')} confirmLabel={t('app.intel.grants.revoke')}
        onConfirm={async (r) => {
          await api.post('/intelligence/cases/{caseId}/access-grants/{grantId}/revoke', { path: { caseId: c.id, grantId: g.id }, body: { reason: r } });
          toast.show({ message: t('app.intel.grants.revoked'), tone: 'success' }); setNonce((n) => n + 1);
        }} />)) }] : []),
  ];
  return (
    <div className="cp-stack">
      <p className="cp-muted">{t('app.intel.grants.intro')}</p>
      <DataCard title={t('app.intel.grants.title')} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.intel.grants.title')} columns={columns} rows={d} rowKey={(g) => g.id} />}
      </DataCard>
      {manage && (
        <Form onSubmit={() => void grant()} errors={errors} aria-labelledby="cp-gr-new" className="cp-panel">
          <h2 id="cp-gr-new">{t('app.intel.grants.grant')}</h2>
          <TextField id="cp-gr-user" label={t('app.intel.grants.person')} hint={t('app.intel.grants.personHint')} required dir="ltr" value={user} error={errors.fieldError('user_id')} onChange={(e) => setUser(e.target.value)} />
          <Select id="cp-gr-level" label={t('app.intel.grants.level')} value={level} onChange={(e) => setLevel(e.target.value as typeof level)}
            options={ACCESS_LEVELS.map((x) => ({ value: x, label: label('caseAccess', x) }))} />
          <TextArea id="cp-gr-reason" label={t('app.intel.grants.reason')} hint={t('app.intel.grants.reasonHint')} required rows={2} value={reason} error={errors.fieldError('reason')} onChange={(e) => setReason(e.target.value)} />
          <TextField id="cp-gr-expires" label={t('app.intel.grants.expires')} type="datetime-local" value={expires} error={errors.fieldError('expires_at')} onChange={(e) => setExpires(e.target.value)} />
          <Button type="submit" loading={act.busy}>{t('app.intel.grants.grantButton')}</Button>
        </Form>
      )}
    </div>
  );
}
