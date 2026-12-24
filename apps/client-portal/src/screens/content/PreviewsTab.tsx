import { Badge, RadioGroup, useI18n } from '@thyron/ui';
import { useState } from 'react';
import { DataCard, useLabel } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { ItemContext } from '../ContentDetail.js';

/**
 * Previews of the current version on each connected official account, on a
 * phone and on a desktop (review item 152): the text as it would be
 * published, where the platform folds it, how links appear, which media go
 * with it, and what would stop publication. Nothing is sent to a platform.
 */
export function PreviewsTab({ ctx }: { ctx: ItemContext }) {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const label = useLabel();
  const [device, setDevice] = useState<'phone' | 'desktop'>('phone');
  const previews = useQuery((signal) => api.get('/content/{contentId}/previews', { path: { contentId: ctx.item.id }, signal }), [ctx.item.id, ctx.revision]);
  return (
    <div className="cp-stack">
      <RadioGroup label={t('app.previews.device')} value={device} onChange={(v) => setDevice(v as typeof device)}
        options={[{ value: 'phone', label: t('app.previews.phone') }, { value: 'desktop', label: t('app.previews.desktop') }]} />
      <DataCard title={t('app.previews.title')} query={previews} empty={(d) => d.previews.length === 0}>
        {(d) => (
          <ul className={`cp-previews cp-previews--${device}`}>
            {d.previews.map((p) => {
              const view = (p.devices ?? []).find((x) => x.device === device);
              return (
                <li key={p.account_id} className="cp-preview">
                  <article aria-labelledby={`cp-preview-${p.account_id}`} className={`cp-preview__frame cp-preview__frame--${device}`}>
                    <h3 id={`cp-preview-${p.account_id}`}>{t('app.previews.on', { platform: label('platform', p.platform_code), account: p.display_name ?? '' })}</h3>
                    {!p.facts_verified && <Badge tone="neutral">{t('app.previews.unverified')}</Badge>}
                    {p.title && <p className="cp-preview__title">{p.title}</p>}
                    <p className="cp-preview__text">{view?.visible_text ?? p.text}{view?.folded && <span className="cp-muted"> {t('app.previews.more')}</span>}</p>
                    {(p.media ?? []).length > 0 && <p className="cp-muted">{t('app.previews.media', { count: (p.media ?? []).filter((m) => (m as { published?: boolean }).published).length })}</p>}
                    <p className="cp-muted">{p.max_characters
                      ? t('app.previews.characters', { used: fmt.number(p.counted_characters ?? 0), max: fmt.number(p.max_characters) })
                      : t('app.previews.charactersNoLimit', { used: fmt.number(p.counted_characters ?? 0) })}</p>
                  </article>
                  {(p.problems ?? []).length > 0 ? (
                    <ul className="cp-list" aria-label={t('app.previews.problems')}>
                      {(p.problems ?? []).map((x, i) => <li key={i}><Badge tone={x.blocking ? 'danger' : 'warning'}>{t(`app.previews.problem.${x.code}`)}</Badge> <span className="cp-muted">{x.detail}</span></li>)}
                    </ul>
                  ) : <p><Badge tone="success">{t('app.previews.ready')}</Badge></p>}
                </li>
              );
            })}
          </ul>
        )}
      </DataCard>
    </div>
  );
}
