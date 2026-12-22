import { Badge, Button, Form, RadioGroup, StatusTag, Table, TextArea, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { DataCard, Id, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import { listOf } from '../../lib/list.js';
import type { Approval, ReviewRequest } from '../../lib/types.js';
import type { ItemContext } from '../ContentDetail.js';
import { When } from '../shared.js';

const REASON_MIN = 5;

function versionNumber(ctx: ItemContext, versionId: string): string {
  const v = ctx.versions.find((x) => x.id === versionId);
  return v ? String(v.version_number) : versionId.slice(0, 8);
}

/** Asks for review of the current version (POST /content/{id}/review-requests). */
export function RequestReviewForm({ ctx }: { ctx: ItemContext }) {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { note: 'cp-review-note', version_id: 'cp-review-submit' });
  const v = ctx.item.current_version!;
  async function submit() {
    setBusy(true); setError(null);
    try {
      await api.post('/content/{contentId}/review-requests', { path: { contentId: ctx.item.id }, body: { version_id: v.id, ...(note.trim() ? { note: note.trim() } : {}) } });
      toast.show({ message: t('app.review.requested'), tone: 'success' });
      setBusy(false); setNote('');
      ctx.refresh();
    } catch (e) { setError(e); setBusy(false); }
  }
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-review-request-title" className="cp-panel">
      <h2 id="cp-review-request-title">{t('app.review.requestTitle')}</h2>
      <p>{t('app.review.requestIntro', { version: fmt.number(v.version_number) })}</p>
      <TextArea id="cp-review-note" label={t('app.review.note')} hint={t('app.review.noteHint')} value={note} rows={3} maxLength={2000}
        error={errors.fieldError('note')} onChange={(e) => setNote(e.target.value)} />
      <Button id="cp-review-submit" variant="primary" type="submit" loading={busy}>{t('app.review.submit')}</Button>
    </Form>
  );
}

/** The reviewer's decision, bound to the exact version and its SHA-256 (POST /content/{id}/approvals). */
function DecisionForm({ ctx }: { ctx: ItemContext }) {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const v = ctx.item.current_version!;
  const [decision, setDecision] = useState<'approved' | 'changes_requested' | 'rejected' | null>(null);
  const [comment, setComment] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<{ decision?: string; reviewer_comment?: string }>({});
  const errors = useFormErrors(error, { decision: 'cp-decision', reviewer_comment: 'cp-decision-comment' }, local);

  async function submit() {
    const problems: typeof local = {};
    if (!decision) problems.decision = t('app.review.chooseDecision');
    if (decision && decision !== 'approved' && comment.trim().length < REASON_MIN) problems.reviewer_comment = t('app.review.reasonRequired', { min: fmt.number(REASON_MIN) });
    setLocal(problems);
    if (Object.keys(problems).length) return;
    setBusy(true); setError(null);
    try {
      await api.post('/content/{contentId}/approvals', { path: { contentId: ctx.item.id }, body: {
        version_id: v.id, version_sha256: v.content_sha256, decision: decision!, ...(comment.trim() ? { reviewer_comment: comment.trim() } : {}),
      } });
      toast.show({ message: t(`app.review.decided.${decision!}`), tone: decision === 'approved' ? 'success' : 'info' });
      setBusy(false);
      ctx.refresh();
    } catch (e) { setError(e); setBusy(false); }
  }

  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-decision-title" className="cp-panel">
      <h2 id="cp-decision-title">{t('app.review.decisionTitle')}</h2>
      <p>{t('app.review.decisionIntro', { version: fmt.number(v.version_number) })} <code dir="ltr" className="cp-id">{v.content_sha256.slice(0, 16)}</code></p>
      {v.ai_generated && <p className="cp-notice">{t('app.ai.reviewerNotice', { label: v.disclosure_label ?? '' })}</p>}
      <RadioGroup id="cp-decision" label={t('app.review.decision')} required value={decision} error={errors.fieldError('decision')}
        onChange={(d) => setDecision(d as typeof decision)}
        options={(['approved', 'changes_requested', 'rejected'] as const).map((d) => ({ value: d, label: t(`app.review.decision.${d}`) }))} />
      <TextArea id="cp-decision-comment" label={t('app.review.comment')} hint={t('app.review.commentHint', { min: fmt.number(REASON_MIN) })}
        value={comment} rows={3} maxLength={2000} required={decision !== null && decision !== 'approved'}
        error={errors.fieldError('reviewer_comment')} onChange={(e) => setComment(e.target.value)} />
      <Button variant="primary" type="submit" loading={busy}>{t('app.review.record')}</Button>
    </Form>
  );
}

export function ReviewTab({ ctx }: { ctx: ItemContext }) {
  const { t } = useI18n();
  const { api, can, me } = useSession();
  const toast = useToast();
  const id = ctx.item.id;
  const requests = useQuery(async (signal) => listOf(await api.get('/content/{contentId}/review-requests', { path: { contentId: id }, signal })), [id, ctx.revision]);
  const approvals = useQuery(async (signal) => listOf(await api.get('/content/{contentId}/approvals', { path: { contentId: id }, signal })), [id, ctx.revision]);
  const [cancelError, setCancelError] = useState<unknown>(null);

  async function cancel(r: ReviewRequest) {
    setCancelError(null);
    try {
      await api.post('/content/{contentId}/review-requests/{requestId}/cancel', { path: { contentId: id, requestId: r.id } });
      toast.show({ message: t('app.review.cancelled'), tone: 'info' });
      ctx.refresh();
    } catch (e) { setCancelError(e); }
  }

  const requestColumns: Column<ReviewRequest>[] = [
    { key: 'version', header: t('app.content.version'), cell: (r) => versionNumber(ctx, r.version_id) },
    { key: 'status', header: t('app.common.status'), cell: (r) => <StatusTag status={r.status} /> },
    { key: 'created', header: t('app.review.requestedAt'), cell: (r) => <When value={r.created_at} /> },
    { key: 'note', header: t('app.review.note'), cell: (r) => r.note ?? '' },
    { key: 'actions', header: t('app.common.actions'), cell: (r) => (r.status === 'open' && r.requested_by === me.user.id && can('cancelReviewRequest')
      ? <Button size="small" onClick={() => void cancel(r)}>{t('app.review.cancel')}</Button> : null) },
  ];
  const approvalColumns: Column<Approval>[] = [
    { key: 'version', header: t('app.content.version'), cell: (a) => versionNumber(ctx, a.version_id) },
    { key: 'decision', header: t('app.review.decision'), cell: (a) => <Badge tone={a.decision === 'approved' ? 'success' : a.decision === 'rejected' ? 'danger' : 'warning'}>{t(`app.review.decision.${a.decision}`)}</Badge> },
    { key: 'comment', header: t('app.review.comment'), cell: (a) => a.reviewer_comment ?? '' },
    { key: 'hash', header: t('app.review.boundTo'), cell: (a) => <Id value={a.version_sha256} /> },
    { key: 'when', header: t('app.review.decidedAt'), cell: (a) => <When value={a.created_at} /> },
  ];

  const open = (requests.data ?? []).some((r) => r.status === 'open');
  return (
    <div className="cp-stack">
      {ctx.item.status === 'draft' && can('requestReview') && ctx.item.current_version && !open && <RequestReviewForm ctx={ctx} />}
      {ctx.item.status === 'in_review' && can('decideApproval') && ctx.item.current_version && <DecisionForm ctx={ctx} />}
      {cancelError ? <ProblemNotice error={cancelError} /> : null}
      <DataCard title={t('app.review.requestsTitle')} query={requests} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.review.requestsTitle')} columns={requestColumns} rows={d} rowKey={(r) => r.id} />}
      </DataCard>
      <DataCard title={t('app.review.approvalsTitle')} query={approvals} empty={(d) => d.length === 0}>
        {(d) => <Table caption={t('app.review.approvalsTitle')} columns={approvalColumns} rows={d} rowKey={(a) => a.id} />}
      </DataCard>
    </div>
  );
}

