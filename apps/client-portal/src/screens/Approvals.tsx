import { Badge, Button, RadioGroup, TextArea, useCursorPagination, useI18n, useToast } from '@thyron/ui';
import { useState } from 'react';
import { AccessNotice, AppLink, Page, ProblemNotice } from '../app/components.js';
import { useSession } from '../app/session.js';
import type { PendingApproval } from '../lib/types.js';
import { When } from './shared.js';

const MIN = 5;

/**
 * Decisions waiting for the reviewer, laid out for a phone (review item
 * 168): each open review request with the exact version and its hash.
 * Deciding asks for a recent sign-in with a second factor (step-up): the API
 * answers `auth.mfa_required` with a maximum age, and the portal asks the
 * member to sign in again before the decision is recorded.
 */
export function ApprovalsScreen() {
  const { t } = useI18n();
  const { api, can, access } = useSession();
  const pending = useCursorPagination((cursor) => api.page('/approvals/pending', { query: { limit: 20, ...(cursor ? { cursor } : {}) } }), []);
  if (!can('listPendingApprovals')) return <Page title={t('app.approvals.title')}><AccessNotice access={access('listPendingApprovals')} /></Page>;
  return (
    <Page title={t('app.approvals.title')} intro={t('app.approvals.intro')} actions={<Button size="small" onClick={pending.reload}>{t('app.common.refresh')}</Button>}>
      {pending.error ? <ProblemNotice error={pending.error} /> : (
        <ul className="cp-approvals" aria-busy={pending.loading || undefined}>
          {pending.items.map((x) => <ApprovalCard key={x.review_request_id} item={x} onDone={pending.reload} />)}
          {!pending.loading && pending.items.length === 0 && <li className="cp-muted">{t('app.approvals.none')}</li>}
        </ul>
      )}
    </Page>
  );
}

function ApprovalCard({ item: x, onDone }: { item: PendingApproval; onDone: () => void }) {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [decision, setDecision] = useState<'approved' | 'changes_requested' | 'rejected' | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const needsReason = decision !== null && decision !== 'approved';
  async function decide() {
    if (!decision || (needsReason && comment.trim().length < MIN)) return;
    setBusy(true); setError(null);
    try {
      await api.post('/content/{contentId}/approvals', { path: { contentId: x.asset_id }, body: {
        version_id: x.version_id, version_sha256: x.content_sha256, decision, ...(comment.trim() ? { reviewer_comment: comment.trim() } : {}) } });
      toast.show({ message: t(`app.review.decided.${decision}`), tone: decision === 'approved' ? 'success' : 'info' });
      onDone();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <li className="cp-approval">
      <article aria-labelledby={`cp-appr-${x.review_request_id}`}>
        <h2 id={`cp-appr-${x.review_request_id}`}><AppLink to={`/content/${x.asset_id}?tab=review`}>{x.title?.trim() || t('app.content.untitled')}</AppLink></h2>
        <p className="cp-muted">{t('app.approvals.meta', { version: fmt.number(x.version_number ?? 0), by: x.requested_by_name ?? '' })} <When value={x.created_at} /></p>
        <p className="cp-approval__excerpt">{x.excerpt}</p>
        <p>
          {x.ai_generated && <Badge tone="info">{t('app.ai.assistedBadge')}</Badge>}{' '}
          {(x.media ?? 0) > 0 && <Badge tone="neutral">{t('app.approvals.media', { count: x.media ?? 0 })}</Badge>}{' '}
          {(x.unverified_sources ?? 0) > 0 && <Badge tone="warning">{t('app.approvals.unverified', { count: x.unverified_sources ?? 0 })}</Badge>}
        </p>
        <p className="cp-muted">{t('app.approvals.hash')} <code dir="ltr" className="cp-id">{x.content_sha256.slice(0, 16)}</code></p>
        <RadioGroup label={t('app.review.decision')} value={decision} onChange={(d) => setDecision(d as typeof decision)}
          options={(['approved', 'changes_requested', 'rejected'] as const).map((d) => ({ value: d, label: t(`app.review.decision.${d}`) }))} />
        <TextArea label={t('app.review.comment')} hint={t('app.review.commentHint', { min: fmt.number(MIN) })} rows={2} value={comment} required={needsReason}
          onChange={(e) => setComment(e.target.value)} />
        <p className="cp-muted">{t('app.approvals.stepUp')}</p>
        <Button variant="primary" loading={busy} disabled={!decision || (needsReason && comment.trim().length < MIN)} onClick={() => void decide()}>{t('app.review.record')}</Button>
        {error !== null && <ProblemNotice error={error} />}
      </article>
    </li>
  );
}
