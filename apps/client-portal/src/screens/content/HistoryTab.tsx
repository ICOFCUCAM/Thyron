import { StatusTag, useI18n, VisuallyHidden } from '@thyron/ui';
import { DataCard } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import { listOf } from '../../lib/list.js';
import type { ItemContext } from '../ContentDetail.js';
import { When } from '../shared.js';

/** Every change of the item's status, with its reason (GET /content/{id}/history). */
export function HistoryTab({ ctx }: { ctx: ItemContext }) {
  const { t } = useI18n();
  const { api } = useSession();
  const history = useQuery(async (signal) => listOf(await api.get('/content/{contentId}/history', { path: { contentId: ctx.item.id }, signal })), [ctx.item.id, ctx.revision]);
  return (
    <DataCard title={t('app.history.title')} query={history} empty={(d) => d.length === 0}>
      {(d) => (
        <ol className="cp-timeline">
          {d.map((h) => (
            <li key={h.id}>
              <When value={h.created_at} />{' '}
              <span>{t('app.history.change')}</span> <StatusTag status={h.from_status} /> <span aria-hidden="true" className="thy-icon--directional">→</span>
              <VisuallyHidden>{t('app.history.to')}</VisuallyHidden> <StatusTag status={h.to_status} />
              {h.reason && <p className="cp-muted">{h.reason}</p>}
            </li>
          ))}
        </ol>
      )}
    </DataCard>
  );
}
