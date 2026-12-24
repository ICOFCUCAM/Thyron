import { Badge, Button, Checkbox, ConfirmAction, Form, Select, StatusTag, Table, TextArea, TextField, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { DataCard, Id, ProblemNotice, useLabel } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { AiTask, BriefingNote, Case, CaseAnalysis, CaseNote, CaseTask, ChecklistItem, Finding, WebCapture } from '../../lib/types.js';
import { CASE_TYPES as CASE_TYPE_LIST } from '../../lib/vocabulary.js';
import { When } from '../shared.js';
import { useAction } from './common.js';

/**
 * The case workbench (M21 workstream B; specification 19 §4.6–§4.9): the
 * checklist from the case's template, analyst notes with mentions, tasks,
 * structured analyses, the case assistant, briefing notes and forensic web
 * captures. Every part reads and writes under the case's need-to-know.
 */

const writerOf = (c: Case) => c.status === 'open' && c.my_access !== 'read';

/** Saves bytes the API returned as a file: never opened in the page. */
export function saveBlob(name: string, data: Blob): void {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

// ---------------------------------------------------------------- checklist
export function ChecklistTab({ c }: { c: Case }) {
  const { t, fmt } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const list = useQuery((signal) => api.get('/intelligence/cases/{caseId}/checklist', { path: { caseId: c.id }, signal }), [c.id, nonce]);
  const act = useAction();
  const writer = writerOf(c) && can('changeChecklistItem');
  async function change(i: ChecklistItem, status: 'done' | 'open' | 'not_applicable', note?: string) {
    await api.patch('/intelligence/checklist-items/{itemId}', { path: { itemId: i.id }, body: { status, ...(note ? { note } : {}) } });
    toast.show({ message: t('app.intel.checklist.changed'), tone: 'success' }); setNonce((n) => n + 1);
  }
  const items = list.data ?? [];
  const required = items.filter((i) => i.required);
  const done = required.filter((i) => i.status !== 'open').length;
  const columns: Column<ChecklistItem>[] = [
    { key: 'label', header: t('app.intel.checklist.item'), rowHeader: true, cell: (i) => <>{i.label}{i.guidance ? <span className="cp-muted"> · {i.guidance}</span> : null}</> },
    { key: 'required', header: t('app.intel.checklist.required'), cell: (i) => (i.required ? <Badge tone="warning">{t('app.intel.checklist.required')}</Badge> : t('app.intel.checklist.optional')) },
    { key: 'status', header: t('app.common.status'), cell: (i) => <><StatusTag status={i.status} />{i.completed_by ? <> <Id value={i.completed_by} /> <When value={i.completed_at} /></> : null}{i.note ? <> · {i.note}</> : null}</> },
    ...(writer ? [{ key: 'actions', header: t('app.common.actions'), cell: (i: ChecklistItem) => (
      <div className="cp-row">
        {i.status === 'open' && <Button size="small" loading={act.busy} onClick={() => void act.run(() => change(i, 'done'))}>{t('app.intel.checklist.markDone')}</Button>}
        {i.status === 'open' && (
          <ConfirmAction triggerLabel={t('app.intel.checklist.notApplicable')} triggerVariant="secondary" title={t('app.intel.checklist.notApplicableTitle')}
            confirmLabel={t('app.intel.checklist.notApplicable')} onConfirm={(note) => change(i, 'not_applicable', note)} />
        )}
        {i.status !== 'open' && (
          <ConfirmAction triggerLabel={t('app.intel.checklist.reopen')} triggerVariant="secondary" title={t('app.intel.checklist.reopenTitle')}
            confirmLabel={t('app.intel.checklist.reopen')} onConfirm={(note) => change(i, 'open', note)} />
        )}
      </div>) }] : []),
  ];
  return (
    <div className="cp-stack">
      <p className="cp-muted">{t('app.intel.checklist.intro')}</p>
      {list.data && <p role="status">{t('app.intel.checklist.progress', { done: fmt.number(done), total: fmt.number(required.length) })}</p>}
      {act.error !== null && <ProblemNotice error={act.error} />}
      <DataCard title={t('app.intel.checklist.title')} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.intel.checklist.title')} columns={columns} rows={d} rowKey={(i) => i.id} />}
      </DataCard>
      {writer && can('addCaseChecklistItem') && <AddChecklistItem c={c} onDone={() => setNonce((n) => n + 1)} />}
    </div>
  );
}

/** A key for a checklist item from its label: lower-case Latin letters, digits and underscores, else a numbered key. */
export function itemKey(label: string, n: number): string {
  const k = label.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^[^a-z]+/, '').slice(0, 60);
  return k.length >= 2 ? k : `item_${n}`;
}

function AddChecklistItem({ c, onDone }: { c: Case; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [label, setLabel] = useState('');
  const [required, setRequired] = useState(false);
  const act = useAction();
  const errors = useFormErrors(act.error, { label: 'cp-ck-label', item_key: 'cp-ck-label' });
  async function submit() {
    if (await act.run(async () => {
      await api.post('/intelligence/cases/{caseId}/checklist', { path: { caseId: c.id }, body: { item_key: itemKey(label, Date.now() % 100000), label: label.trim(), required } });
    })) { toast.show({ message: t('app.intel.checklist.added'), tone: 'success' }); setLabel(''); onDone(); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-ck-new" className="cp-panel">
      <h2 id="cp-ck-new">{t('app.intel.checklist.add')}</h2>
      <TextField id="cp-ck-label" label={t('app.intel.checklist.item')} required value={label} error={errors.fieldError('label')} onChange={(e) => setLabel(e.target.value)} />
      <Checkbox id="cp-ck-required" label={t('app.intel.checklist.required')} checked={required} onChange={(e) => setRequired(e.target.checked)} />
      <Button type="submit" loading={act.busy}>{t('app.intel.checklist.addButton')}</Button>
    </Form>
  );
}

// ---------------------------------------------------------------- notes
export function NotesTab({ c }: { c: Case }) {
  const { t } = useI18n();
  const { api, can, me } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const [replyTo, setReplyTo] = useState<CaseNote | null>(null);
  const list = useQuery((signal) => api.get('/intelligence/cases/{caseId}/notes', { path: { caseId: c.id }, signal }), [c.id, nonce]);
  const dl = useAction();
  const notes = list.data ?? [];
  const threads = notes.filter((n) => !n.parent_id);
  const replies = (id: string) => notes.filter((n) => n.parent_id === id);
  const writer = writerOf(c) && can('createCaseNote');
  function Note({ n }: { n: CaseNote }) {
    return (
      <article className="cp-note" aria-labelledby={`cp-note-${n.id}`}>
        <p id={`cp-note-${n.id}`} className="cp-muted"><Id value={n.author_id} /> · <When value={n.created_at} />{n.ai_task_id ? <> <Badge tone="info">{t('app.intel.notes.fromAssistant')}</Badge></> : null}</p>
        {n.retracted_at
          ? <p><Badge tone="neutral">{t('app.intel.notes.retracted')}</Badge> {n.retract_reason}</p>
          : <p className="cp-prewrap">{n.body}</p>}
        {(n.mentions ?? []).length > 0 && <p className="cp-muted">{t('app.intel.notes.mentions')}: {(n.mentions ?? []).map((m) => <Id key={m} value={m} />)}</p>}
        {(n.attachments ?? []).length > 0 && (
          <ul className="cp-row" aria-label={t('app.intel.notes.attachments')}>
            {(n.attachments ?? []).map((a) => (
              <li key={a.id}>
                <Button size="small" loading={dl.busy} onClick={() => void dl.run(async () => {
                  saveBlob(a.file_name, await api.get('/intelligence/note-attachments/{attachmentId}/content', { path: { attachmentId: a.id }, query: { download: 'true' } }) as unknown as Blob);
                })}>{t('app.intel.notes.download', { name: a.file_name })}</Button>
              </li>
            ))}
          </ul>
        )}
        {!n.retracted_at && writer && (
          <div className="cp-row">
            {!n.parent_id && <Button size="small" variant="ghost" onClick={() => setReplyTo(n)}>{t('app.intel.notes.reply')}</Button>}
            {(n.author_id === me.user.id || c.my_access === 'lead' || c.my_access === 'manage') && (
              <ConfirmAction triggerLabel={t('app.intel.notes.retract')} triggerVariant="ghost" tone="danger" title={t('app.intel.notes.retractTitle')} confirmLabel={t('app.intel.notes.retract')}
                onConfirm={async (reason) => {
                  await api.post('/intelligence/case-notes/{noteId}/retraction', { path: { noteId: n.id }, body: { reason } });
                  toast.show({ message: t('app.intel.notes.retractedToast'), tone: 'success' }); setNonce((x) => x + 1);
                }} />
            )}
          </div>
        )}
      </article>
    );
  }
  return (
    <div className="cp-stack">
      <p className="cp-muted">{t('app.intel.notes.intro')}</p>
      {dl.error !== null && <ProblemNotice error={dl.error} />}
      <DataCard title={t('app.intel.notes.title')} query={list} empty={(d) => d.length === 0}>
        {() => (
          <ol className="cp-thread-list">
            {threads.map((n) => (
              <li key={n.id}>
                <Note n={n} />
                {replies(n.id).length > 0 && <ol className="cp-thread-replies">{replies(n.id).map((r) => <li key={r.id}><Note n={r} /></li>)}</ol>}
              </li>
            ))}
          </ol>
        )}
      </DataCard>
      {writer && <WriteNote c={c} replyTo={replyTo} onCancelReply={() => setReplyTo(null)} onDone={() => { setReplyTo(null); setNonce((n) => n + 1); }} />}
    </div>
  );
}

function WriteNote({ c, replyTo, onCancelReply, onDone }: { c: Case; replyTo: CaseNote | null; onCancelReply: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [body, setBody] = useState('');
  const [mentions, setMentions] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const act = useAction();
  const errors = useFormErrors(act.error, { body: 'cp-nt-body', mentions: 'cp-nt-mentions', attachments: 'cp-nt-file' });
  async function submit() {
    if (await act.run(async () => {
      const attachments = [];
      if (file) {
        const up = await api.post('/intelligence/cases/{caseId}/note-uploads', { path: { caseId: c.id }, body: new Uint8Array(await file.arrayBuffer()) as never });
        attachments.push({ upload_ref: up.upload_ref, file_name: file.name.slice(0, 255) });
      }
      const ids = [...new Set(mentions.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];
      await api.post('/intelligence/cases/{caseId}/notes', { path: { caseId: c.id }, body: { body, mentions: ids, attachments, ...(replyTo ? { parent_id: replyTo.id } : {}) } });
    })) { toast.show({ message: t('app.intel.notes.written'), tone: 'success' }); setBody(''); setMentions(''); setFile(null); onDone(); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-nt-new" className="cp-panel">
      <h2 id="cp-nt-new">{replyTo ? t('app.intel.notes.replyTitle') : t('app.intel.notes.write')}</h2>
      {replyTo && <p className="cp-muted">{t('app.intel.notes.replyingTo')} <Id value={replyTo.author_id} /> <Button size="small" variant="ghost" onClick={onCancelReply}>{t('app.common.cancel')}</Button></p>}
      <TextArea id="cp-nt-body" label={t('app.intel.notes.body')} required rows={3} value={body} error={errors.fieldError('body')} onChange={(e) => setBody(e.target.value)} />
      <TextField id="cp-nt-mentions" label={t('app.intel.notes.mentions')} hint={t('app.intel.notes.mentionsHint')} dir="ltr" value={mentions} error={errors.fieldError('mentions')} onChange={(e) => setMentions(e.target.value)} />
      <div className="thy-field">
        <label htmlFor="cp-nt-file" className="thy-field__label">{t('app.intel.notes.attach')}</label>
        <p id="cp-nt-file-hint" className="thy-field__hint">{t('app.intel.notes.attachHint')}</p>
        <input id="cp-nt-file" type="file" aria-describedby="cp-nt-file-hint" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </div>
      <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.notes.post')}</Button>
    </Form>
  );
}

// ---------------------------------------------------------------- tasks
const TASK_STATUSES = ['open', 'in_progress', 'done', 'cancelled'] as const;
const PRIORITIES = ['low', 'normal', 'high'] as const;

export function TasksTab({ c }: { c: Case }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can, me } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const list = useQuery((signal) => api.get('/intelligence/cases/{caseId}/tasks', { path: { caseId: c.id }, signal }), [c.id, nonce]);
  const act = useAction();
  const writer = writerOf(c) && can('changeCaseTask');
  async function setStatus(x: CaseTask, status: (typeof TASK_STATUSES)[number], reason?: string) {
    await api.patch('/intelligence/case-tasks/{taskId}', { path: { taskId: x.id }, body: { status, ...(reason ? { reason } : {}) } });
    toast.show({ message: t('app.intel.caseTasks.changed'), tone: 'success' }); setNonce((n) => n + 1);
  }
  const columns: Column<CaseTask>[] = [
    { key: 'title', header: t('app.intel.caseTasks.task'), rowHeader: true, cell: (x) => x.title },
    { key: 'assignee', header: t('app.intel.caseTasks.assignee'), cell: (x) => (x.assignee_id ? <Id value={x.assignee_id} /> : t('app.intel.caseTasks.unassigned')) },
    { key: 'due', header: t('app.intel.caseTasks.due'), cell: (x) => <When value={x.due_on} style="short" /> },
    { key: 'priority', header: t('app.intel.caseTasks.priority'), cell: (x) => label('taskPriority', x.priority) },
    { key: 'status', header: t('app.common.status'), cell: (x) => <StatusTag status={x.status} /> },
    ...(writer ? [{ key: 'actions', header: t('app.common.actions'), cell: (x: CaseTask) => (
      <div className="cp-row">
        {x.status === 'open' && <Button size="small" onClick={() => void act.run(() => setStatus(x, 'in_progress'))}>{t('app.intel.caseTasks.start')}</Button>}
        {(x.status === 'open' || x.status === 'in_progress') && (x.assignee_id === me.user.id || c.my_access !== 'read') &&
          <Button size="small" variant="primary" onClick={() => void act.run(() => setStatus(x, 'done'))}>{t('app.intel.caseTasks.complete')}</Button>}
        {(x.status === 'open' || x.status === 'in_progress') && (
          <ConfirmAction triggerLabel={t('app.intel.caseTasks.cancel')} triggerVariant="secondary" tone="danger" title={t('app.intel.caseTasks.cancelTitle')}
            confirmLabel={t('app.intel.caseTasks.cancel')} onConfirm={(reason) => setStatus(x, 'cancelled', reason)} />
        )}
      </div>) }] : []),
  ];
  return (
    <div className="cp-stack">
      <p className="cp-muted">{t('app.intel.caseTasks.intro')}</p>
      {act.error !== null && <ProblemNotice error={act.error} />}
      <DataCard title={t('app.intel.caseTasks.title')} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.intel.caseTasks.title')} columns={columns} rows={d} rowKey={(x) => x.id} />}
      </DataCard>
      {writerOf(c) && can('createCaseTask') && <CreateTask c={c} onDone={() => setNonce((n) => n + 1)} />}
    </div>
  );
}

function CreateTask({ c, onDone }: { c: Case; onDone: () => void }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api } = useSession();
  const toast = useToast();
  const [f, setF] = useState({ title: '', assignee_id: '', due_on: '', priority: 'normal' as (typeof PRIORITIES)[number] });
  const act = useAction();
  const errors = useFormErrors(act.error, { title: 'cp-tk-title', assignee_id: 'cp-tk-assignee', due_on: 'cp-tk-due', priority: 'cp-tk-priority' });
  async function submit() {
    if (await act.run(async () => {
      await api.post('/intelligence/cases/{caseId}/tasks', { path: { caseId: c.id }, body: { title: f.title.trim(), priority: f.priority,
        ...(f.assignee_id.trim() ? { assignee_id: f.assignee_id.trim() } : {}), ...(f.due_on ? { due_on: f.due_on } : {}) } });
    })) { toast.show({ message: t('app.intel.caseTasks.created'), tone: 'success' }); setF({ ...f, title: '', assignee_id: '', due_on: '' }); onDone(); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-tk-new" className="cp-panel">
      <h2 id="cp-tk-new">{t('app.intel.caseTasks.add')}</h2>
      <TextField id="cp-tk-title" label={t('app.intel.caseTasks.task')} required value={f.title} error={errors.fieldError('title')} onChange={(e) => setF({ ...f, title: e.target.value })} />
      <TextField id="cp-tk-assignee" label={t('app.intel.caseTasks.assignee')} hint={t('app.intel.caseTasks.assigneeHint')} dir="ltr" value={f.assignee_id} error={errors.fieldError('assignee_id')} onChange={(e) => setF({ ...f, assignee_id: e.target.value })} />
      <TextField id="cp-tk-due" label={t('app.intel.caseTasks.due')} type="date" value={f.due_on} error={errors.fieldError('due_on')} onChange={(e) => setF({ ...f, due_on: e.target.value })} />
      <Select id="cp-tk-priority" label={t('app.intel.caseTasks.priority')} value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value as typeof f.priority })}
        options={PRIORITIES.map((p) => ({ value: p, label: label('taskPriority', p) }))} />
      <Button type="submit" loading={act.busy}>{t('app.intel.caseTasks.addButton')}</Button>
    </Form>
  );
}

// ---------------------------------------------------------------- structured analytic techniques
const MARKS = ['very_consistent', 'consistent', 'neutral', 'inconsistent', 'very_inconsistent'] as const;
type Mark = (typeof MARKS)[number];
const LEVELS = ['low', 'medium', 'high'] as const;
interface Ach { question: string; hypotheses: { id: string; text: string }[]; evidence: { id: string; text: string; credibility: (typeof LEVELS)[number]; relevance: (typeof LEVELS)[number] }[];
  matrix: Record<string, Record<string, Mark>>; conclusion?: string }
interface Kac { judgement: string; assumptions: { id: string; text: string; status: 'solid' | 'caveated' | 'unsupported'; rationale: string; indicators: string }[] }

export function blankAch(question = ''): Ach {
  return { question, hypotheses: [{ id: 'h1', text: '' }, { id: 'h2', text: '' }], evidence: [{ id: 'e1', text: '', credibility: 'medium', relevance: 'medium' }], matrix: {} };
}

export function AnalysesTab({ c }: { c: Case }) {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery((signal) => api.get('/intelligence/cases/{caseId}/analyses', { path: { caseId: c.id }, signal }), [c.id, nonce]);
  const [title, setTitle] = useState('');
  const [technique, setTechnique] = useState<'competing_hypotheses' | 'key_assumptions'>('competing_hypotheses');
  const act = useAction();
  const errors = useFormErrors(act.error, { title: 'cp-an-title', technique: 'cp-an-technique' });
  async function create() {
    let id = '';
    if (await act.run(async () => { id = (await api.post('/intelligence/cases/{caseId}/analyses', { path: { caseId: c.id }, body: { technique, title: title.trim() } })).id; })) {
      toast.show({ message: t('app.intel.analyses.created'), tone: 'success' }); setTitle(''); setOpen(id); setNonce((n) => n + 1);
    }
  }
  const columns: Column<CaseAnalysis>[] = [
    { key: 'title', header: t('app.intel.analyses.analysis'), rowHeader: true, cell: (a) => (
      <Button variant="ghost" aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)}>{a.title}</Button>) },
    { key: 'technique', header: t('app.intel.analyses.technique'), cell: (a) => label('technique', a.technique) },
    { key: 'version', header: t('app.intel.analyses.version'), cell: (a) => a.current_version },
    { key: 'status', header: t('app.common.status'), cell: (a) => <StatusTag status={a.status} /> },
  ];
  return (
    <div className="cp-stack">
      <p className="cp-muted">{t('app.intel.analyses.intro')}</p>
      <DataCard title={t('app.intel.analyses.title')} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.intel.analyses.title')} columns={columns} rows={d} rowKey={(a) => a.id} />}
      </DataCard>
      {open && <AnalysisEditor id={open} c={c} onChanged={() => setNonce((n) => n + 1)} />}
      {writerOf(c) && can('createCaseAnalysis') && (
        <Form onSubmit={() => void create()} errors={errors} aria-labelledby="cp-an-new" className="cp-panel">
          <h2 id="cp-an-new">{t('app.intel.analyses.add')}</h2>
          <Select id="cp-an-technique" label={t('app.intel.analyses.technique')} value={technique} onChange={(e) => setTechnique(e.target.value as typeof technique)}
            options={(['competing_hypotheses', 'key_assumptions'] as const).map((x) => ({ value: x, label: label('technique', x) }))} />
          <TextField id="cp-an-title" label={t('app.intel.analyses.analysis')} required value={title} error={errors.fieldError('title')} onChange={(e) => setTitle(e.target.value)} />
          <Button type="submit" loading={act.busy}>{t('app.intel.analyses.addButton')}</Button>
        </Form>
      )}
    </div>
  );
}

function AnalysisEditor({ id, c, onChanged }: { id: string; c: Case; onChanged: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [nonce, setNonce] = useState(0);
  const fin = useAction();
  const q = useQuery((signal) => api.get('/intelligence/case-analyses/{analysisId}', { path: { analysisId: id }, signal }), [id, nonce]);
  if (q.error) return <ProblemNotice error={q.error} />;
  if (!q.data) return null;
  const a = q.data;
  const latest = (a.versions ?? []).at(-1);
  const editable = a.status === 'draft' && writerOf(c);
  const done = () => { setNonce((n) => n + 1); onChanged(); };
  return (
    <section className="cp-panel" aria-labelledby="cp-an-detail">
      <h2 id="cp-an-detail">{a.title}</h2>
      {fin.error !== null && <ProblemNotice error={fin.error} />}
      {a.technique === 'competing_hypotheses'
        ? <AchEditor key={`${id}-${a.current_version}`} id={id} initial={(latest?.content as Ach | undefined) ?? blankAch()} computed={latest?.computed as AchScore | undefined} editable={editable} onSaved={done} />
        : <KacEditor key={`${id}-${a.current_version}`} id={id} initial={(latest?.content as Kac | undefined) ?? { judgement: '', assumptions: [{ id: 'a1', text: '', status: 'caveated', rationale: '', indicators: '' }] }} editable={editable} onSaved={done} />}
      {editable && latest && (
        <Button onClick={() => void fin.run(async () => { await api.post('/intelligence/case-analyses/{analysisId}/finalisation', { path: { analysisId: id } }); done(); })}
          loading={fin.busy}>{t('app.intel.analyses.finalise')}</Button>
      )}
    </section>
  );
}

interface AchScore { scores?: { hypothesis_id: string; inconsistency: number }[]; ranking?: string[]; non_diagnostic_evidence?: string[] }

function AchEditor({ id, initial, computed, editable, onSaved }: { id: string; initial: Ach; computed?: AchScore; editable: boolean; onSaved: () => void }) {
  const { t, fmt } = useI18n();
  const label = useLabel();
  const { api } = useSession();
  const toast = useToast();
  const [m, setM] = useState<Ach>(initial);
  const act = useAction();
  const mark = (e: string, h: string): Mark => m.matrix[e]?.[h] ?? 'neutral';
  const setMark = (e: string, h: string, v: Mark) => setM({ ...m, matrix: { ...m.matrix, [e]: { ...(m.matrix[e] ?? {}), [h]: v } } });
  const nextId = (p: string, xs: { id: string }[]) => `${p}${Math.max(0, ...xs.map((x) => Number(x.id.slice(1)) || 0)) + 1}`;
  async function save() {
    const matrix: Ach['matrix'] = {};
    for (const e of m.evidence) { matrix[e.id] = {}; for (const h of m.hypotheses) matrix[e.id]![h.id] = mark(e.id, h.id); }
    if (await act.run(async () => { await api.post('/intelligence/case-analyses/{analysisId}/versions', { path: { analysisId: id }, body: { content: { ...m, matrix } } }); })) {
      toast.show({ message: t('app.intel.analyses.saved'), tone: 'success' }); onSaved();
    }
  }
  return (
    <div className="cp-stack">
      {act.error !== null && <ProblemNotice error={act.error} />}
      <TextArea id="cp-ach-q" label={t('app.intel.analyses.question')} rows={2} readOnly={!editable} value={m.question} onChange={(e) => setM({ ...m, question: e.target.value })} />
      <fieldset className="cp-fieldset">
        <legend>{t('app.intel.analyses.hypotheses')}</legend>
        {m.hypotheses.map((h, i) => (
          <TextField key={h.id} id={`cp-ach-${h.id}`} label={t('app.intel.analyses.hypothesisN', { n: fmt.number(i + 1) })} readOnly={!editable} value={h.text}
            onChange={(e) => setM({ ...m, hypotheses: m.hypotheses.map((x) => (x.id === h.id ? { ...x, text: e.target.value } : x)) })} />
        ))}
        {editable && m.hypotheses.length < 12 && <Button size="small" onClick={() => setM({ ...m, hypotheses: [...m.hypotheses, { id: nextId('h', m.hypotheses), text: '' }] })}>{t('app.intel.analyses.addHypothesis')}</Button>}
      </fieldset>
      <div className="cp-scroll" role="region" aria-label={t('app.intel.analyses.matrix')} tabIndex={0}>
        <table className="thy-table">
          <caption>{t('app.intel.analyses.matrix')}</caption>
          <thead><tr><th scope="col">{t('app.intel.analyses.evidence')}</th>{m.hypotheses.map((h, i) => <th key={h.id} scope="col">{t('app.intel.analyses.hypothesisN', { n: fmt.number(i + 1) })}</th>)}</tr></thead>
          <tbody>
            {m.evidence.map((e, ei) => (
              <tr key={e.id}>
                <th scope="row">
                  <TextField id={`cp-ach-${e.id}`} label={t('app.intel.analyses.evidenceN', { n: fmt.number(ei + 1) })} readOnly={!editable} value={e.text}
                    onChange={(ev) => setM({ ...m, evidence: m.evidence.map((x) => (x.id === e.id ? { ...x, text: ev.target.value } : x)) })} />
                  <Select id={`cp-ach-${e.id}-cred`} label={t('app.intel.analyses.credibility')} disabled={!editable} value={e.credibility}
                    onChange={(ev) => setM({ ...m, evidence: m.evidence.map((x) => (x.id === e.id ? { ...x, credibility: ev.target.value as typeof e.credibility } : x)) })}
                    options={LEVELS.map((l) => ({ value: l, label: label('level', l) }))} />
                  <Select id={`cp-ach-${e.id}-rel`} label={t('app.intel.analyses.relevance')} disabled={!editable} value={e.relevance}
                    onChange={(ev) => setM({ ...m, evidence: m.evidence.map((x) => (x.id === e.id ? { ...x, relevance: ev.target.value as typeof e.relevance } : x)) })}
                    options={LEVELS.map((l) => ({ value: l, label: label('level', l) }))} />
                </th>
                {m.hypotheses.map((h, hi) => (
                  <td key={h.id}>
                    <select className="thy-input" aria-label={t('app.intel.analyses.cellLabel', { evidence: fmt.number(ei + 1), hypothesis: fmt.number(hi + 1) })}
                      disabled={!editable} value={mark(e.id, h.id)} onChange={(ev) => setMark(e.id, h.id, ev.target.value as Mark)}>
                      {MARKS.map((x) => <option key={x} value={x}>{label('achMark', x)}</option>)}
                    </select>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editable && m.evidence.length < 100 && (
        <Button size="small" onClick={() => setM({ ...m, evidence: [...m.evidence, { id: nextId('e', m.evidence), text: '', credibility: 'medium', relevance: 'medium' }] })}>{t('app.intel.analyses.addEvidence')}</Button>
      )}
      {computed?.ranking && (
        <section aria-labelledby="cp-ach-score">
          <h3 id="cp-ach-score">{t('app.intel.analyses.ranking')}</h3>
          <p className="cp-muted">{t('app.intel.analyses.rankingHelp')}</p>
          <ol>{computed.ranking.map((hid) => {
            const i = m.hypotheses.findIndex((h) => h.id === hid);
            const s = computed.scores?.find((x) => x.hypothesis_id === hid);
            return <li key={hid}>{m.hypotheses[i]?.text || t('app.intel.analyses.hypothesisN', { n: fmt.number(i + 1) })} — {t('app.intel.analyses.inconsistency', { score: fmt.number(s?.inconsistency ?? 0) })}</li>;
          })}</ol>
          {(computed.non_diagnostic_evidence ?? []).length > 0 && <p>{t('app.intel.analyses.nonDiagnostic', { count: fmt.number(computed.non_diagnostic_evidence!.length) })}</p>}
        </section>
      )}
      {editable && <Button variant="primary" loading={act.busy} onClick={() => void save()}>{t('app.intel.analyses.save')}</Button>}
    </div>
  );
}

function KacEditor({ id, initial, editable, onSaved }: { id: string; initial: Kac; editable: boolean; onSaved: () => void }) {
  const { t, fmt } = useI18n();
  const label = useLabel();
  const { api } = useSession();
  const toast = useToast();
  const [k, setK] = useState<Kac>(initial);
  const act = useAction();
  const set = (aid: string, patch: Partial<Kac['assumptions'][number]>) => setK({ ...k, assumptions: k.assumptions.map((x) => (x.id === aid ? { ...x, ...patch } : x)) });
  async function save() {
    if (await act.run(async () => { await api.post('/intelligence/case-analyses/{analysisId}/versions', { path: { analysisId: id }, body: { content: { ...k } } }); })) {
      toast.show({ message: t('app.intel.analyses.saved'), tone: 'success' }); onSaved();
    }
  }
  return (
    <div className="cp-stack">
      {act.error !== null && <ProblemNotice error={act.error} />}
      <TextArea id="cp-kac-j" label={t('app.intel.analyses.judgement')} rows={2} readOnly={!editable} value={k.judgement} onChange={(e) => setK({ ...k, judgement: e.target.value })} />
      {k.assumptions.map((a, i) => (
        <fieldset key={a.id} className="cp-fieldset">
          <legend>{t('app.intel.analyses.assumptionN', { n: fmt.number(i + 1) })}</legend>
          <TextField id={`cp-kac-${a.id}`} label={t('app.intel.analyses.assumption')} readOnly={!editable} value={a.text} onChange={(e) => set(a.id, { text: e.target.value })} />
          <Select id={`cp-kac-${a.id}-st`} label={t('app.intel.analyses.assessment')} disabled={!editable} value={a.status} onChange={(e) => set(a.id, { status: e.target.value as typeof a.status })}
            options={(['solid', 'caveated', 'unsupported'] as const).map((s) => ({ value: s, label: label('assumptionStatus', s) }))} />
          <TextArea id={`cp-kac-${a.id}-why`} label={t('app.intel.analyses.rationale')} rows={2} readOnly={!editable} value={a.rationale} onChange={(e) => set(a.id, { rationale: e.target.value })} />
          <TextField id={`cp-kac-${a.id}-ind`} label={t('app.intel.analyses.indicators')} readOnly={!editable} value={a.indicators} onChange={(e) => set(a.id, { indicators: e.target.value })} />
        </fieldset>
      ))}
      {editable && k.assumptions.length < 50 && (
        <Button size="small" onClick={() => setK({ ...k, assumptions: [...k.assumptions, { id: `a${k.assumptions.length + 1}`, text: '', status: 'caveated', rationale: '', indicators: '' }] })}>
          {t('app.intel.analyses.addAssumption')}
        </Button>
      )}
      {editable && <Button variant="primary" loading={act.busy} onClick={() => void save()}>{t('app.intel.analyses.save')}</Button>}
    </div>
  );
}

// ---------------------------------------------------------------- the case assistant
interface CaseAnswer {
  answer: string; points: { statement: string; record_numbers: number[] }[]; unsupported_points?: { statement: string }[]; gaps: string[];
  citations?: { number: number; record_type: string; record_id: string; label: string }[];
}

export function AssistantTab({ c }: { c: Case }) {
  const { t } = useI18n();
  const { api, can, workspaceId } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const tasks = useQuery((signal) => api.get('/ai/tasks', { query: { case_id: c.id, limit: 20 }, signal }), [c.id, nonce]);
  const [question, setQuestion] = useState('');
  const act = useAction();
  const errors = useFormErrors(act.error, { brief: 'cp-as-question' });
  async function ask() {
    if (await act.run(async () => {
      await api.post('/ai/tasks', { body: { workspace_id: workspaceId!, task_type: 'case_question', input: { brief: question.trim(), case_id: c.id } } });
    })) { toast.show({ message: t('app.intel.assistant.asked'), tone: 'success' }); setQuestion(''); setNonce((n) => n + 1); }
  }
  const rows = ((tasks.data as unknown as AiTask[] | undefined) ?? []).filter((x) => x.task_type === 'case_question' || x.task_type === 'case_summary');
  return (
    <div className="cp-stack">
      <p className="cp-muted">{t('app.intel.assistant.intro')}</p>
      {can('createAiTask') && (
        <Form onSubmit={() => void ask()} errors={errors} aria-labelledby="cp-as-new" className="cp-panel">
          <h2 id="cp-as-new">{t('app.intel.assistant.ask')}</h2>
          <TextArea id="cp-as-question" label={t('app.intel.assistant.question')} hint={t('app.intel.assistant.questionHint')} required rows={2} value={question}
            error={errors.fieldError('brief')} onChange={(e) => setQuestion(e.target.value)} />
          <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.assistant.askButton')}</Button>
        </Form>
      )}
      <div className="cp-row"><Button size="small" onClick={() => setNonce((n) => n + 1)}>{t('app.intel.assistant.refresh')}</Button></div>
      <DataCard title={t('app.intel.assistant.answers')} query={tasks} empty={() => rows.length === 0}>
        {() => <ol className="cp-thread-list">{rows.map((x) => <li key={x.id}><AnswerCard c={c} task={x} onChanged={() => setNonce((n) => n + 1)} /></li>)}</ol>}
      </DataCard>
    </div>
  );
}

function AnswerCard({ c, task, onChanged }: { c: Case; task: AiTask; onChanged: () => void }) {
  const { t } = useI18n();
  const { api, me } = useSession();
  const toast = useToast();
  const act = useAction();
  const out = task.output as CaseAnswer | null;
  const cite = (n: number) => out?.citations?.find((x) => x.number === n);
  async function review(decision: 'approved' | 'rejected') {
    if (await act.run(async () => { await api.post('/ai/tasks/{taskId}/review', { path: { taskId: task.id }, body: { decision } }); })) {
      toast.show({ message: t(decision === 'approved' ? 'app.intel.assistant.accepted' : 'app.intel.assistant.rejected'), tone: 'success' }); onChanged();
    }
  }
  async function toNote() {
    if (await act.run(async () => { await api.post('/intelligence/cases/{caseId}/notes', { path: { caseId: c.id }, body: { body: out!.answer, ai_task_id: task.id } }); })) {
      toast.show({ message: t('app.intel.assistant.noted'), tone: 'success' });
    }
  }
  return (
    <article className="cp-note" aria-labelledby={`cp-as-${task.id}`}>
      <h3 id={`cp-as-${task.id}`}>{(task.input as { brief?: string }).brief}</h3>
      <p><StatusTag status={task.status} /> <Badge tone="info">{t('app.intel.assistant.suggestion')}</Badge></p>
      {act.error !== null && <ProblemNotice error={act.error} />}
      {out && (
        <>
          <p className="cp-prewrap">{out.answer}</p>
          <ul>
            {out.points.map((p, i) => (
              <li key={i}>{p.statement} <span className="cp-muted">{p.record_numbers.map((n) => cite(n)).filter(Boolean).map((x) => `[R${x!.number}] ${x!.label}`).join('; ')}</span></li>
            ))}
          </ul>
          {(out.unsupported_points ?? []).length > 0 && (
            <p><Badge tone="warning">{t('app.intel.assistant.unsupported', { count: (out.unsupported_points ?? []).length })}</Badge></p>
          )}
          {out.gaps.length > 0 && <p className="cp-muted">{t('app.intel.assistant.gaps')}: {out.gaps.join('; ')}</p>}
        </>
      )}
      {task.error && <p className="cp-muted">{task.error}</p>}
      <div className="cp-row">
        {task.status === 'review_required' && task.requested_by === me.user.id && (
          <>
            <Button size="small" variant="primary" loading={act.busy} onClick={() => void review('approved')}>{t('app.intel.assistant.accept')}</Button>
            <Button size="small" loading={act.busy} onClick={() => void review('rejected')}>{t('app.intel.assistant.reject')}</Button>
          </>
        )}
        {task.status === 'approved' && out && writerOf(c) && <Button size="small" loading={act.busy} onClick={() => void toNote()}>{t('app.intel.assistant.addToNotes')}</Button>}
      </div>
    </article>
  );
}

// ---------------------------------------------------------------- briefing notes
export function BriefingsTab({ c }: { c: Case }) {
  const { t } = useI18n();
  const { api, can, workspace } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const list = useQuery((signal) => api.get('/intelligence/cases/{caseId}/briefing-notes', { path: { caseId: c.id }, signal }), [c.id, nonce]);
  const act = useAction();
  async function submit(b: BriefingNote) {
    if (await act.run(async () => {
      await api.post('/intelligence/briefing-notes/{noteId}/submission', { path: { noteId: b.id }, body: { responsible_organisation_id: workspace!.organisation_id } });
    })) { toast.show({ message: t('app.intel.briefings.submitted'), tone: 'success' }); setNonce((n) => n + 1); }
  }
  const columns: Column<BriefingNote>[] = [
    { key: 'title', header: t('app.intel.briefings.briefing'), rowHeader: true, cell: (b) => b.title },
    { key: 'findings', header: t('app.intel.briefings.findings'), cell: (b) => b.finding_ids.length },
    { key: 'status', header: t('app.common.status'), cell: (b) => <><StatusTag status={b.status} />{b.editorial_status ? <> · {t('app.intel.briefings.editorial')}: <StatusTag status={b.editorial_status} /></> : null}</> },
    { key: 'created', header: t('app.intel.briefings.created'), cell: (b) => <When value={b.created_at} /> },
    ...(can('submitBriefingNote') ? [{ key: 'actions', header: t('app.common.actions'), cell: (b: BriefingNote) => (b.status === 'draft' && workspace
      ? <Button size="small" variant="primary" loading={act.busy} onClick={() => void submit(b)}>{t('app.intel.briefings.submit')}</Button> : null) }] : []),
  ];
  return (
    <div className="cp-stack">
      <p className="cp-muted">{t('app.intel.briefings.intro')}</p>
      {act.error !== null && <ProblemNotice error={act.error} />}
      <DataCard title={t('app.intel.briefings.title')} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.intel.briefings.title')} columns={columns} rows={d} rowKey={(b) => b.id} />}
      </DataCard>
      {writerOf(c) && can('createBriefingNote') && <DraftBriefing c={c} onDone={() => setNonce((n) => n + 1)} />}
    </div>
  );
}

function DraftBriefing({ c, onDone }: { c: Case; onDone: () => void }) {
  const { t, locale } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const findings = useQuery((signal) => api.get('/intelligence/cases/{caseId}/findings', { path: { caseId: c.id }, query: { limit: 100 }, signal }), [c.id]);
  const released = ((findings.data as unknown as Finding[] | undefined) ?? []).filter((f) => f.status === 'released');
  const [chosen, setChosen] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [language, setLanguage] = useState(locale.language);
  const act = useAction();
  const errors = useFormErrors(act.error, { title: 'cp-br-title', body: 'cp-br-body', language: 'cp-br-language', finding_ids: 'cp-br-f-0' },
    { finding_ids: act.error === 'local' ? t('app.intel.briefings.chooseFinding') : undefined });
  async function submit() {
    if (chosen.length === 0) { act.setError('local'); return; }
    if (await act.run(async () => {
      await api.post('/intelligence/cases/{caseId}/briefing-notes', { path: { caseId: c.id }, body: { title: title.trim(), finding_ids: chosen, body, language } });
    })) { toast.show({ message: t('app.intel.briefings.drafted'), tone: 'success' }); setTitle(''); setBody(''); setChosen([]); onDone(); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-br-new" className="cp-panel">
      <h2 id="cp-br-new">{t('app.intel.briefings.draft')}</h2>
      <p className="cp-muted">{t('app.intel.briefings.draftHelp')}</p>
      <fieldset className="cp-fieldset">
        <legend>{t('app.intel.briefings.findings')}</legend>
        {errors.fieldError('finding_ids') && <p className="thy-field__error" role="alert">{errors.fieldError('finding_ids')}</p>}
        {released.length === 0 && <p>{t('app.intel.briefings.noReleased')}</p>}
        {released.map((f, i) => (
          <Checkbox key={f.id} id={`cp-br-f-${i}`} label={f.statement} checked={chosen.includes(f.id)}
            onChange={(e) => setChosen(e.target.checked ? [...chosen, f.id] : chosen.filter((x) => x !== f.id))} />
        ))}
      </fieldset>
      <TextField id="cp-br-title" label={t('app.intel.briefings.briefing')} required value={title} error={errors.fieldError('title')} onChange={(e) => setTitle(e.target.value)} />
      <Select id="cp-br-language" label={t('app.content.language')} required value={language} error={errors.fieldError('language')} onChange={(e) => setLanguage(e.target.value)}
        options={locale.languages.map((l) => ({ value: l.code, label: l.name }))} />
      <TextArea id="cp-br-body" label={t('app.intel.briefings.body')} required rows={6} value={body} error={errors.fieldError('body')} onChange={(e) => setBody(e.target.value)} />
      <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.briefings.draftButton')}</Button>
    </Form>
  );
}

// ---------------------------------------------------------------- forensic web capture
export function CapturesTab({ c }: { c: Case }) {
  const { t } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const policy = useQuery((signal) => api.get('/intelligence/web-capture-policy', { signal }), []);
  const list = useQuery((signal) => api.get('/intelligence/cases/{caseId}/web-captures', { path: { caseId: c.id }, signal }), [c.id, nonce]);
  const [url, setUrl] = useState('');
  const [reason, setReason] = useState('');
  const act = useAction();
  const errors = useFormErrors(act.error, { url: 'cp-wc-url', reason: 'cp-wc-reason' });
  async function request() {
    if (await act.run(async () => { await api.post('/intelligence/cases/{caseId}/web-captures', { path: { caseId: c.id }, body: { url: url.trim(), reason: reason.trim() } }); })) {
      toast.show({ message: t('app.intel.captures.queued'), tone: 'success' }); setUrl(''); setReason(''); setNonce((n) => n + 1);
    }
  }
  const columns: Column<WebCapture>[] = [
    { key: 'url', header: t('app.intel.captures.page'), rowHeader: true, cell: (w) => <code dir="ltr" className="cp-id">{w.url}</code> },
    { key: 'status', header: t('app.common.status'), cell: (w) => <><StatusTag status={w.status} />{w.reason_code ? <> · <code dir="ltr">{w.reason_code}</code></> : null}</> },
    { key: 'when', header: t('app.intel.captures.captured'), cell: (w) => <When value={w.captured_at ?? w.created_at} /> },
    { key: 'evidence', header: t('app.intel.captures.evidence'), cell: (w) => (w.warc_evidence_id ? <Id value={w.warc_evidence_id} /> : '') },
  ];
  const permitted = policy.data?.permitted === true;
  return (
    <div className="cp-stack">
      <p className="cp-muted">{t('app.intel.captures.intro')}</p>
      {policy.data && !permitted && <p role="note" className="cp-panel">{t('app.intel.captures.notPermitted')}</p>}
      {policy.data && permitted && !policy.data.worker_enabled && <p role="note" className="cp-panel">{t('app.intel.captures.workerOff')}</p>}
      <DataCard title={t('app.intel.captures.title')} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.intel.captures.title')} columns={columns} rows={d} rowKey={(w) => w.id} />}
      </DataCard>
      {permitted && writerOf(c) && can('requestWebCapture') && (
        <Form onSubmit={() => void request()} errors={errors} aria-labelledby="cp-wc-new" className="cp-panel">
          <h2 id="cp-wc-new">{t('app.intel.captures.request')}</h2>
          <TextField id="cp-wc-url" label={t('app.intel.captures.page')} hint={t('app.intel.captures.pageHint')} required type="url" dir="ltr" value={url} error={errors.fieldError('url')} onChange={(e) => setUrl(e.target.value)} />
          <TextArea id="cp-wc-reason" label={t('app.intel.captures.reason')} required rows={2} value={reason} error={errors.fieldError('reason')} onChange={(e) => setReason(e.target.value)} />
          <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.captures.requestButton')}</Button>
        </Form>
      )}
    </div>
  );
}


// ---------------------------------------------------------------- case templates
/** Case templates with their checklists: drafted, then activated; a new version replaces the active one when it is activated. */
export function TemplatesPanel() {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can, workspaceId } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const list = useQuery((signal) => api.get('/intelligence/case-templates', { signal }), [nonce]);
  const [f, setF] = useState({ name: '', case_type: '' as (typeof CASE_TYPE_LIST)[number] | '', items: '' });
  const act = useAction();
  const status = useAction();
  const errors = useFormErrors(act.error, { name: 'cp-tp-name', case_type: 'cp-tp-type', items: 'cp-tp-items' });
  async function create() {
    const lines = f.items.split('\n').map((l) => l.trim()).filter(Boolean);
    if (await act.run(async () => {
      await api.post('/intelligence/case-templates', { body: { workspace_id: workspaceId!, name: f.name.trim(), case_type: f.case_type as (typeof CASE_TYPE_LIST)[number],
        items: lines.map((l, i) => ({ item_key: itemKey(l.replace(/^\?\s*/, ''), i + 1), label: l.replace(/^\?\s*/, ''), required: !l.startsWith('?') })) } });
    })) { toast.show({ message: t('app.intel.templates.created'), tone: 'success' }); setF({ name: '', case_type: '', items: '' }); setNonce((n) => n + 1); }
  }
  async function setStatus(id: string, s: 'active' | 'retired') {
    if (await status.run(async () => { await api.post('/intelligence/case-templates/{templateId}/status', { path: { templateId: id }, body: { status: s } }); })) {
      toast.show({ message: t(s === 'active' ? 'app.intel.templates.activated' : 'app.intel.templates.retired'), tone: 'success' }); setNonce((n) => n + 1);
    }
  }
  type Tpl = NonNullable<typeof list.data>[number];
  const keeper = can('createCaseTemplate');
  const columns: Column<Tpl>[] = [
    { key: 'name', header: t('app.intel.templates.name'), rowHeader: true, cell: (x) => `${x.name} (v${x.version})` },
    { key: 'type', header: t('app.intel.cases.type'), cell: (x) => label('intelCaseType', x.case_type) },
    { key: 'items', header: t('app.intel.templates.items'), cell: (x) => x.item_count ?? (x.items ?? []).length },
    { key: 'status', header: t('app.common.status'), cell: (x) => <StatusTag status={x.status} /> },
    ...(keeper ? [{ key: 'actions', header: t('app.common.actions'), cell: (x: Tpl) => (
      <div className="cp-row">
        {x.status === 'draft' && <Button size="small" variant="primary" loading={status.busy} onClick={() => void setStatus(x.id, 'active')}>{t('app.intel.templates.activate')}</Button>}
        {x.status === 'active' && <Button size="small" loading={status.busy} onClick={() => void setStatus(x.id, 'retired')}>{t('app.intel.templates.retire')}</Button>}
      </div>) }] : []),
  ];
  return (
    <section className="cp-panel cp-stack" aria-labelledby="cp-tp">
      <h2 id="cp-tp">{t('app.intel.templates.title')}</h2>
      <p className="cp-muted">{t('app.intel.templates.intro')}</p>
      {status.error !== null && <ProblemNotice error={status.error} />}
      <DataCard title={t('app.intel.templates.title')} headingLevel={3} query={list} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.intel.templates.title')} columns={columns} rows={d} rowKey={(x) => x.id} />}
      </DataCard>
      {keeper && (
        <Form onSubmit={() => void create()} errors={errors} aria-labelledby="cp-tp-new">
          <h3 id="cp-tp-new">{t('app.intel.templates.add')}</h3>
          <TextField id="cp-tp-name" label={t('app.intel.templates.name')} required value={f.name} error={errors.fieldError('name')} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <Select id="cp-tp-type" label={t('app.intel.cases.type')} required value={f.case_type} placeholder={t('app.intel.cases.chooseType')} error={errors.fieldError('case_type')}
            onChange={(e) => setF({ ...f, case_type: e.target.value as typeof f.case_type })} options={CASE_TYPE_LIST.map((x) => ({ value: x, label: label('intelCaseType', x) }))} />
          <TextArea id="cp-tp-items" label={t('app.intel.templates.items')} hint={t('app.intel.templates.itemsHint')} required rows={5} value={f.items} error={errors.fieldError('items')}
            onChange={(e) => setF({ ...f, items: e.target.value })} />
          <Button type="submit" loading={act.busy}>{t('app.intel.templates.addButton')}</Button>
        </Form>
      )}
    </section>
  );
}
