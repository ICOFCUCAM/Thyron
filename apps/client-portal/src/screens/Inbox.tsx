import { Badge, Button, Checkbox, Select, StatusTag, TextField, useCursorPagination, useI18n, useToast } from '@thyron/ui';
import { useState } from 'react';
import { AccessNotice, Page, ProblemNotice, useLabel } from '../app/components.js';
import { useSession } from '../app/session.js';
import { collect, useQuery } from '../lib/async.js';
import type { InboxItem } from '../lib/types.js';
import { When } from './shared.js';

const STATUSES = ['new', 'assigned', 'in_progress', 'answered', 'closed', 'dismissed'] as const;
type Status = (typeof STATUSES)[number];

/**
 * The social inbox (review item 167): replies to and mentions of the
 * institution's own official accounts, as the platforms' official APIs
 * report them, to be assigned and answered. Nothing about private
 * individuals is monitored: an author is the public handle the platform
 * gave, removed at the end of retention.
 */
export function InboxScreen() {
  const { t } = useI18n();
  const { api, can, access } = useSession();
  const [status, setStatus] = useState<Status | ''>('new');
  const [mine, setMine] = useState(false);
  const summary = useQuery((signal) => api.get('/inbox/summary', { signal }), [status, mine], can('getInboxSummary'));
  const items = useCursorPagination((cursor) => api.page('/inbox', { query: { limit: 20, ...(cursor ? { cursor } : {}), ...(status ? { status } : {}), ...(mine ? { assigned: 'me' as const } : {}) } }), [status, mine]);
  const members = useQuery(async (signal) => collect(api.paginate('/memberships', { signal }), 500).catch(() => []), [], can('listMemberships'));
  if (!can('listInbox')) return <Page title={t('app.inbox.title')}><AccessNotice access={access('listInbox')} /></Page>;
  const counts = (summary.data?.by_status ?? {}) as Record<string, number>;
  const p = items.pagination;
  return (
    <Page title={t('app.inbox.title')} intro={t('app.inbox.intro')} actions={<Button size="small" onClick={items.reload}>{t('app.common.refresh')}</Button>}>
      <p className="cp-muted">{t('app.inbox.scope')}</p>
      <div className="cp-filters">
        <Select label={t('app.common.status')} value={status} onChange={(e) => setStatus(e.target.value as Status | '')}
          options={[{ value: '', label: t('app.common.all') }, ...STATUSES.map((s) => ({ value: s, label: t('app.inbox.statusCount', { status: t(`app.inbox.status.${s}`), count: counts[s] ?? 0 }) }))]} />
        <Checkbox label={t('app.inbox.mine', { count: summary.data?.assigned_to_me ?? 0 })} checked={mine} onChange={(e) => setMine(e.target.checked)} />
      </div>
      {items.error ? <ProblemNotice error={items.error} /> : (
        <ul className="cp-list cp-inbox" aria-busy={items.loading || undefined}>
          {items.items.map((i) => <InboxRow key={i.id} item={i} members={(members.data ?? []) as { user_id: string; display_name?: string | null }[]} onChanged={items.reload} />)}
          {!items.loading && items.items.length === 0 && <li className="cp-muted">{t('app.inbox.empty')}</li>}
        </ul>
      )}
      {(p.hasNext || p.hasPrevious) && (
        <nav className="thy-pagination" aria-label={t('ui.pagination.label')}>
          <Button size="small" onClick={p.onPrevious} disabled={!p.hasPrevious}>{t('ui.pagination.previous')}</Button>
          <Button size="small" onClick={p.onNext} disabled={!p.hasNext}>{t('ui.pagination.next')}</Button>
        </nav>
      )}
    </Page>
  );
}

function InboxRow({ item: i, members, onChanged }: { item: InboxItem; members: { user_id: string; display_name?: string | null }[]; onChanged: () => void }) {
  const { t } = useI18n();
  const { api, can, me } = useSession();
  const label = useLabel();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);
  const editable = can('handleInboxItem');
  async function change(body: { status?: Status; assigned_to?: string | null; status_note?: string }) {
    setError(null);
    try { await api.patch('/inbox/{itemId}', { path: { itemId: i.id }, body }); toast.show({ message: t('app.inbox.updated'), tone: 'success' }); onChanged(); }
    catch (e) { setError(e); }
  }
  const people = [...new Map([[me.user.id, me.user.display_name], ...members.map((m) => [m.user_id, m.display_name ?? m.user_id] as const)]).entries()];
  return (
    <li className="cp-inbox__item">
      <article aria-labelledby={`cp-inbox-${i.id}`}>
        <h2 id={`cp-inbox-${i.id}`} className="cp-inbox__title">
          <Badge tone="info">{t(`app.inbox.kind.${i.kind}`)}</Badge> {t('app.inbox.on', { platform: label('platform', i.platform_code), account: i.account_name ?? '' })}
        </h2>
        <p>{i.anonymised_at ? <span className="cp-muted">{t('app.inbox.anonymised')}</span> : i.text}</p>
        <p className="cp-muted">{i.author_handle ? t('app.inbox.by', { handle: i.author_handle }) : null} <When value={i.received_at} /> <StatusTag status={i.status} />
          {i.assignee_name ? ` · ${t('app.inbox.assignedTo', { name: i.assignee_name })}` : ''}</p>
        {editable && i.status !== 'closed' && i.status !== 'dismissed' && (
          <div className="cp-row">
            <Select label={t('app.inbox.assign')} value={i.assigned_to ?? ''} onChange={(e) => void change(e.target.value ? { assigned_to: e.target.value, status: 'assigned' } : { assigned_to: null, status: 'new' })}
              options={[{ value: '', label: t('app.inbox.nobody') }, ...people.map(([id, name]) => ({ value: id, label: name }))]} />
            <Select label={t('app.inbox.move')} value={i.status} onChange={(e) => void change({ status: e.target.value as Status })}
              options={STATUSES.filter((s) => s !== 'dismissed').map((s) => ({ value: s, label: t(`app.inbox.status.${s}`) }))} />
            <TextField label={t('app.inbox.dismissReason')} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
            <Button size="small" disabled={note.trim().length < 3} onClick={() => void change({ status: 'dismissed', status_note: note.trim() })}>{t('app.inbox.dismiss')}</Button>
          </div>
        )}
        {error !== null && <ProblemNotice error={error} />}
      </article>
    </li>
  );
}
