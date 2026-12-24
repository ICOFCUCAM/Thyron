import { Button, Form, Select, StatusTag, TextArea, TextField, useFormErrors, useI18n, useToast } from '@thyron/ui';
import { useEffect, useState } from 'react';
import { useRuntime } from '../../app/context.js';
import { AccessNotice, DataCard, Facts, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { collect, usePoll, useQuery } from '../../lib/async.js';
import { readSse } from '../../lib/sse.js';
import type { AiTask } from '../../lib/types.js';
import type { ItemContext } from '../ContentDetail.js';
import { When } from '../shared.js';

const RUNNING = new Set(['created', 'validating', 'queued', 'executing']);
const POLL_MS = 2000;

/** Language tags the AI task input accepts (language, optional region). */
const TASK_LANGUAGE = /^[a-z]{2,3}(-[A-Z]{2})?$/;

interface DraftOutput { title?: string; body?: string; summary_of_changes?: string; open_questions?: string[]; version_number?: number }

/**
 * AI help for the item (POST /ai/tasks, polled with GET /ai/tasks/{id}).
 * Whatever the AI writes is a proposal for a person: it is marked as
 * AI-assisted with the disclosure, and it is never published without human
 * review (specification 03; ADR-0029).
 */
export function AiTab({ ctx }: { ctx: ItemContext }) {
  const { t } = useI18n();
  const { api, can, access, me } = useSession();
  const id = ctx.item.id;
  const [taskId, setTaskId] = useState<string | null>(null);
  const suspension = useQuery((signal) => api.get('/ai/suspension', { signal }), [], can('getAiSuspension'));
  const types = useQuery(async (signal) => (await collect(api.paginate('/global/ai-task-types', { signal })))
    .filter((x) => x.status === 'active' && x.output_kind === 'draft' && x.requires_asset && x.requester_roles.some((r) => me.roles.includes(r))), []);
  const tasks = useQuery((signal) => api.page('/ai/tasks', { query: { asset_id: id, limit: 20 }, signal }), [id, ctx.revision, taskId], can('listAiTasks'));

  if (!can('createAiTask') && !can('listAiTasks')) return <AccessNotice access={access('createAiTask')} />;
  return (
    <div className="cp-stack">
      <p className="cp-notice">{t('app.ai.humanReviewRule')}</p>
      {suspension.data?.suspended && <p className="cp-problem" role="status">{t('app.ai.suspended', { reason: suspension.data.reason ?? '' })}</p>}
      {can('createAiTask') && !suspension.data?.suspended && ctx.item.status !== 'withdrawn' && ctx.item.status !== 'archived' && (
        types.error ? <ProblemNotice error={types.error} />
          : types.data && <RequestAiForm ctx={ctx} types={types.data.map((x) => ({ value: x.code, label: x.name }))} onCreated={setTaskId} />
      )}
      {taskId && <AiTaskView taskId={taskId} ctx={ctx} />}
      {can('listAiTasks') && (
        <DataCard title={t('app.ai.tasksTitle')} query={tasks} empty={(p) => p.items.length === 0}>
          {(p) => (
            <ul className="cp-list">
              {p.items.map((x) => (
                <li key={x.id}>
                  <Button variant="ghost" size="small" onClick={() => setTaskId(x.id)}>{t('app.ai.taskLine', { type: x.task_type })}</Button>
                  {' '}<StatusTag status={x.status} /> <span className="cp-muted"><When value={x.created_at} /></span>
                </li>
              ))}
            </ul>
          )}
        </DataCard>
      )}
    </div>
  );
}

function RequestAiForm({ ctx, types, onCreated }: { ctx: ItemContext; types: { value: string; label: string }[]; onCreated: (id: string) => void }) {
  const { t } = useI18n();
  const { api, workspaceId } = useSession();
  const toast = useToast();
  const [type, setType] = useState(types[0]?.value ?? '');
  const [brief, setBrief] = useState('');
  const [audience, setAudience] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { task_type: 'cp-ai-type', input: 'cp-ai-brief', audience: 'cp-ai-audience' });
  const language = ctx.item.current_version?.language;

  if (types.length === 0) return <p className="cp-muted">{t('app.ai.noTaskTypes')}</p>;
  async function submit() {
    setBusy(true); setError(null);
    try {
      const task = await api.post('/ai/tasks', { body: {
        workspace_id: workspaceId!, task_type: type, asset_id: ctx.item.id,
        input: { brief: brief.trim(), ...(audience.trim() ? { audience: audience.trim() } : {}), ...(language && TASK_LANGUAGE.test(language) ? { language } : {}) },
      } });
      toast.show({ message: t('app.ai.requested'), tone: 'info' });
      setBusy(false); setBrief('');
      onCreated(task.id);
    } catch (e) { setError(e); setBusy(false); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-ai-title" className="cp-panel">
      <h2 id="cp-ai-title">{t('app.ai.requestTitle')}</h2>
      <Select id="cp-ai-type" label={t('app.ai.taskType')} value={type} onChange={(e) => setType(e.target.value)} options={types} error={errors.fieldError('task_type')} />
      <TextArea id="cp-ai-brief" label={t('app.ai.brief')} hint={t('app.ai.briefHint')} required value={brief} rows={4} maxLength={4000}
        error={errors.fieldError('input')} onChange={(e) => setBrief(e.target.value)} />
      <TextField id="cp-ai-audience" label={t('app.ai.audience')} value={audience} maxLength={300} onChange={(e) => setAudience(e.target.value)} />
      <Button variant="primary" type="submit" loading={busy}>{t('app.ai.request')}</Button>
    </Form>
  );
}

type Citation = NonNullable<AiTask['citations']>[number];

/**
 * The draft as the provider writes it (M21, specification 03 §6.6): the task's server-sent event
 * stream, where the API runs the task and its provider streams. Anything else (another instance, a
 * provider that does not stream, a network that drops the stream) falls back to asking again every
 * few seconds; the validated result replaces the preview when the task is done.
 */
function useLiveDraft(taskId: string, running: boolean, onDone: () => void) {
  const runtime = useRuntime();
  const [text, setText] = useState('');
  const [live, setLive] = useState(false);
  useEffect(() => {
    if (!running) return;
    const ctl = new AbortController();
    setText('');
    void (async () => {
      const r = await runtime.openStream(`/ai/tasks/${encodeURIComponent(taskId)}/stream`, ctl.signal);
      if (!r?.body) return;
      setLive(true);
      try {
        await readSse(r.body, (e) => {
          const d = (e.data ?? {}) as { delta?: string };
          if (e.event === 'text' && typeof d.delta === 'string') setText((x) => x + d.delta);
          else if (e.event === 'restart') setText('');
          else if (e.event === 'done') onDone();
        }, ctl.signal);
      } catch { /* the stream dropped: asking again carries on */ }
      if (!ctl.signal.aborted) setLive(false);
    })();
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, running]);
  return { text, live };
}

/** How far the material supports the result, and what each statement rests on (M21, specification 03 §6.8). */
function Grounding({ task }: { task: AiTask }) {
  const { t } = useI18n();
  const level = task.confidence ?? 'low';
  const citations = task.citations ?? [];
  return (
    <div className="cp-stack" data-confidence={level}>
      <p className="cp-row">
        <StatusTag status={`confidence_${level}`} tone={level === 'high' ? 'success' : level === 'medium' ? 'info' : 'warning'} />
        {task.confidence_reason && <span className="cp-muted">{task.confidence_reason}</span>}
      </p>
      <h3>{t('app.ai.citations')}</h3>
      {citations.length === 0 ? <p className="cp-muted">{t('app.ai.noCitations')}</p> : (
        <ol className="cp-list cp-citations">
          {citations.map((c: Citation) => (
            <li key={`${c.kind}:${c.number}`}>
              <span className="cp-muted">{t(`app.ai.citationKind.${c.kind}`, { number: String(c.number) })}</span>{' '}
              <strong>{c.title ?? ''}</strong>{c.publisher ? ` · ${c.publisher}` : ''}
              {c.url && <> · <a className="thy-link" href={c.url} rel="noopener noreferrer nofollow" target="_blank" dir="ltr">{t('app.ai.openSource')}</a></>}
              {c.supports && <span> — {c.supports}</span>}
            </li>
          ))}
        </ol>
      )}
      <p className="cp-muted">{t('app.ai.unconfirmed')}</p>
    </div>
  );
}

/** A thumb up or down and a comment on a result (M21, specification 03 §6.5): one per person, changed by giving it again. */
function Feedback({ taskId }: { taskId: string }) {
  const { t } = useI18n();
  const { api, can, me } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const mine = useQuery(async (signal) => (await api.get('/ai/tasks/{taskId}/feedback', { path: { taskId }, signal })).find((f) => f.given_by === me.user.id) ?? null,
    [taskId, nonce], can('listAiTaskFeedback'));
  const [comment, setComment] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  if (!can('giveAiTaskFeedback')) return null;
  const rating = mine.data?.rating ?? null;
  async function give(r: 'up' | 'down') {
    setBusy(true); setError(null);
    try {
      await api.put('/ai/tasks/{taskId}/feedback', { path: { taskId }, body: { rating: r, comment: comment.trim() || (mine.data?.comment ?? null) } });
      toast.show({ message: t('app.ai.feedbackThanks'), tone: 'success' });
      setNonce((n) => n + 1);
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <div className="cp-stack" role="group" aria-labelledby={`cp-fb-${taskId}`}>
      <h3 id={`cp-fb-${taskId}`}>{t('app.ai.feedback')}</h3>
      <p className="cp-muted">{t('app.ai.feedbackHint')}</p>
      <TextArea label={t('app.ai.feedbackComment')} hint={t('app.ai.feedbackCommentHint')} value={comment} rows={2} maxLength={2000} onChange={(e) => setComment(e.target.value)} />
      <div className="cp-row">
        <Button variant={rating === 'up' ? 'primary' : 'secondary'} aria-pressed={rating === 'up'} disabled={busy} onClick={() => void give('up')}>{t('app.ai.helpful')}</Button>
        <Button variant={rating === 'down' ? 'primary' : 'secondary'} aria-pressed={rating === 'down'} disabled={busy} onClick={() => void give('down')}>{t('app.ai.notHelpful')}</Button>
      </div>
      {error ? <ProblemNotice error={error} /> : null}
    </div>
  );
}

/** One AI task, asked again every few seconds while it runs; its output is reviewed by a person before anything else happens. */
function AiTaskView({ taskId, ctx }: { taskId: string; ctx: ItemContext }) {
  const { t, fmt } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [actionError, setActionError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const task = usePoll((signal) => api.get('/ai/tasks/{taskId}', { path: { taskId }, signal }), (x: AiTask) => RUNNING.has(x.status), POLL_MS, [taskId]);
  const running = !!task.data && RUNNING.has(task.data.status);
  const draft = useLiveDraft(taskId, running, () => task.reload());

  async function review(decision: 'approved' | 'rejected') {
    setBusy(true); setActionError(null);
    try {
      await api.post('/ai/tasks/{taskId}/review', { path: { taskId }, body: { decision, ...(note.trim() ? { note: note.trim() } : {}) } });
      toast.show({ message: t(decision === 'approved' ? 'app.ai.accepted' : 'app.ai.rejected'), tone: 'info' });
      task.reload(); ctx.refresh();
    } catch (e) { setActionError(e); }
    setBusy(false);
  }
  async function cancel() {
    setBusy(true); setActionError(null);
    try { await api.post('/ai/tasks/{taskId}/cancel', { path: { taskId }, body: {} }); task.reload(); } catch (e) { setActionError(e); }
    setBusy(false);
  }

  if (task.error) return <ProblemNotice error={task.error} />;
  const x = task.data;
  const out = (x?.output ?? null) as DraftOutput | null;
  return (
    <section className="cp-panel" aria-labelledby="cp-ai-task-title">
      <h2 id="cp-ai-task-title">{t('app.ai.taskTitle')}</h2>
      <div aria-live="polite" role="status" className="cp-row">
        {x ? <><StatusTag status={x.status} /> <span>{t(`app.ai.state.${RUNNING.has(x.status) ? 'running' : x.status === 'review_required' ? 'review' : 'done'}`)}</span></> : t('ui.common.loading')}
      </div>
      {x?.error && <p className="cp-explain">{x.error}</p>}
      {running && draft.text && (
        <div className="cp-stack" aria-busy="true">
          <p className="cp-notice">{t('app.ai.writing')}</p>
          {/* The preview is not announced as it grows; the status above says when the result is ready. */}
          <div className="cp-text__body cp-live-draft" aria-live="off" dir="auto">{draft.text}</div>
        </div>
      )}
      {out && (
        <div className="cp-stack">
          <p className="cp-notice">{t('app.ai.outputNotice')}</p>
          <Facts items={[
            out.version_number !== undefined && [t('app.ai.newVersion'), fmt.number(out.version_number)],
            !!out.summary_of_changes && [t('app.ai.summary'), out.summary_of_changes],
          ]} />
          {out.title && <h3>{out.title}</h3>}
          {out.body && <div className="cp-text__body">{out.body}</div>}
          {x && <Grounding task={x} />}
          {!!out.open_questions?.length && (
            <>
              <h3>{t('app.ai.openQuestions')}</h3>
              <ul className="cp-list">{out.open_questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
            </>
          )}
        </div>
      )}
      {x && out && !RUNNING.has(x.status) && <Feedback taskId={taskId} />}
      {actionError ? <ProblemNotice error={actionError} /> : null}
      {x?.status === 'review_required' && can('reviewAiTask') && (
        <div className="cp-stack">
          <TextArea label={t('app.ai.reviewNote')} value={note} rows={2} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
          <div className="cp-row">
            <Button variant="primary" onClick={() => void review('approved')} loading={busy}>{t('app.ai.accept')}</Button>
            <Button variant="danger" onClick={() => void review('rejected')} disabled={busy}>{t('app.ai.reject')}</Button>
          </div>
        </div>
      )}
      {x && RUNNING.has(x.status) && can('cancelAiTask') && <Button onClick={() => void cancel()} loading={busy}>{t('app.ai.cancel')}</Button>}
    </section>
  );
}
