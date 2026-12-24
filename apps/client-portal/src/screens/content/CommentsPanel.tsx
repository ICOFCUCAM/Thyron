import { Badge, Button, Form, RadioGroup, StatusTag, TextArea, useFormErrors, useI18n, useToast } from '@thyron/ui';
import { useEffect, useState } from 'react';
import { ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import { listOf } from '../../lib/list.js';
import type { ItemContext } from '../ContentDetail.js';
import { When } from '../shared.js';

export interface Selection { block_id: string; start: number; end: number; quote: string }

/** How often the panel looks for the others' comments while the editor is open (the draft itself is read every 2 s). */
export const COMMENTS_POLL_MS = 5000;

/**
 * Comments and suggestions anchored to text (review item 151). Every one is
 * resolved, accepted or rejected before the item can be sent for review (the
 * database refuses it otherwise). Accepting a suggestion puts its text in the
 * draft, where the quoted text still stands. While it is open, the panel
 * reads the comments again every few seconds (not while the page is hidden), so
 * a comment someone else adds appears without a reload (launch rehearsal CON-06).
 */
export function CommentsPanel({ ctx, selection, onApply }: { ctx: ItemContext; selection: Selection | null; onApply?: (anchor: Selection, text: string) => boolean }) {
  const { t, fmt } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [kind, setKind] = useState<'comment' | 'suggestion'>('comment');
  const [body, setBody] = useState('');
  const [suggested, setSuggested] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => { if (typeof document === 'undefined' || document.visibilityState !== 'hidden') setTick((n) => n + 1); }, COMMENTS_POLL_MS);
    return () => clearInterval(timer);
  }, []);
  const errors = useFormErrors(error, { body: 'cp-comment-body', suggested_text: 'cp-comment-suggested' });
  const comments = useQuery(async (signal) => listOf(await api.get('/content/{contentId}/comments', { path: { contentId: ctx.item.id }, signal })), [ctx.item.id, ctx.revision, nonce, tick]);
  const open = (comments.data ?? []).filter((c) => c.status === 'open');
  const writer = can('addContentComment');

  async function add() {
    setBusy(true); setError(null);
    try {
      await api.post('/content/{contentId}/comments', { path: { contentId: ctx.item.id }, body: {
        kind, body: body.trim(), ...(selection ? { anchor: selection } : {}), ...(kind === 'suggestion' ? { suggested_text: suggested } : {}),
        ...(ctx.item.current_version ? { version_id: ctx.item.current_version.id } : {}),
      } });
      setBody(''); setSuggested(''); setBusy(false); setNonce((n) => n + 1);
      toast.show({ message: t(kind === 'suggestion' ? 'app.comments.suggested' : 'app.comments.added'), tone: 'success' });
    } catch (e) { setError(e); setBusy(false); }
  }
  async function decide(id: string, status: 'resolved' | 'accepted' | 'rejected', anchor: Selection | null, text: string | null) {
    if (status === 'accepted' && anchor && text !== null && onApply && !onApply(anchor, text)) {
      toast.show({ message: t('app.comments.textChanged'), tone: 'warning' });
      return;
    }
    try {
      await api.patch('/content/{contentId}/comments/{commentId}', { path: { contentId: ctx.item.id, commentId: id }, body: { status } });
      setNonce((n) => n + 1);
    } catch (e) { setError(e); }
  }

  return (
    <section className="cp-panel" aria-labelledby="cp-comments-title">
      <h2 id="cp-comments-title">{t('app.comments.title')} <Badge tone={open.length ? 'warning' : 'success'}>{t('app.comments.open', { count: open.length })}</Badge></h2>
      {open.length > 0 && <p className="cp-muted">{t('app.comments.blocksReview')}</p>}
      {comments.error ? <ProblemNotice error={comments.error} /> : (
        <ul className="cp-list cp-comments">
          {(comments.data ?? []).map((c) => {
            const anchor = (c.anchor ?? null) as Selection | null;
            return (
              <li key={c.id} className="cp-comment">
                <p><strong>{c.author_name ?? t('app.common.none')}</strong> · <When value={c.created_at} /> <StatusTag status={c.status} /></p>
                {anchor && <blockquote className="cp-comment__quote">{anchor.quote}</blockquote>}
                <p>{c.body}</p>
                {c.kind === 'suggestion' && <p className="cp-comment__suggestion">{t('app.comments.suggestion', { text: c.suggested_text ?? '' })}</p>}
                {c.status === 'open' && writer && (
                  <div className="cp-row">
                    {c.kind === 'comment'
                      ? <Button size="small" onClick={() => void decide(c.id, 'resolved', null, null)}>{t('app.comments.resolve')}</Button>
                      : <>
                        <Button size="small" variant="primary" onClick={() => void decide(c.id, 'accepted', anchor, c.suggested_text ?? '')}>{t('app.comments.accept')}</Button>
                        <Button size="small" onClick={() => void decide(c.id, 'rejected', null, null)}>{t('app.comments.reject')}</Button>
                      </>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {writer && (
        <Form onSubmit={() => void add()} errors={errors} aria-label={t('app.comments.add')}>
          <p className="cp-muted">{selection ? t('app.comments.onSelection', { quote: selection.quote.slice(0, 80) }) : t('app.comments.selectHint')}</p>
          <RadioGroup label={t('app.comments.kind')} value={kind} onChange={(v) => setKind(v as typeof kind)}
            options={[{ value: 'comment', label: t('app.comments.kind.comment') }, { value: 'suggestion', label: t('app.comments.kind.suggestion'), disabled: !selection }]} />
          <TextArea id="cp-comment-body" label={t('app.comments.body')} rows={2} maxLength={4000} required value={body} error={errors.fieldError('body')} onChange={(e) => setBody(e.target.value)} />
          {kind === 'suggestion' && (
            <TextArea id="cp-comment-suggested" label={t('app.comments.suggestedText')} rows={2} maxLength={20000} value={suggested}
              error={errors.fieldError('suggested_text')} onChange={(e) => setSuggested(e.target.value)} />
          )}
          <Button type="submit" loading={busy} disabled={!body.trim() || (kind === 'suggestion' && !selection)}>{t('app.comments.add')}</Button>
          {error !== null && !errors.fieldError('body') && <ProblemNotice error={error} />}
        </Form>
      )}
      <p className="cp-muted">{t('app.comments.count', { total: fmt.number((comments.data ?? []).length) })}</p>
    </section>
  );
}
