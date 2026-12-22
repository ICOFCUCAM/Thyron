import { Badge, Select, Table, useI18n, VisuallyHidden, type Column } from '@thyron/ui';
import { useMemo, useState } from 'react';
import { Id } from '../../app/components.js';
import { diffLines } from '../../lib/diff.js';
import type { ContentVersion } from '../../lib/types.js';
import type { ItemContext } from '../ContentDetail.js';
import { When } from '../shared.js';

/** Every version of the item (none is ever overwritten), and a line-by-line comparison of any two. */
export function VersionsTab({ ctx }: { ctx: ItemContext }) {
  const { t, fmt } = useI18n();
  const versions = ctx.versions;
  const [from, setFrom] = useState(versions[1]?.id ?? versions[0]?.id ?? '');
  const [to, setTo] = useState(versions[0]?.id ?? '');
  const a = versions.find((v) => v.id === from);
  const b = versions.find((v) => v.id === to);
  const lines = useMemo(() => (a && b ? diffLines(`${a.title ?? ''}\n\n${a.body ?? ''}`, `${b.title ?? ''}\n\n${b.body ?? ''}`) : []), [a, b]);
  const changed = lines.some((l) => l.kind !== 'same');

  const columns: Column<ContentVersion>[] = [
    { key: 'number', header: t('app.content.version'), rowHeader: true, cell: (v) => fmt.number(v.version_number) },
    { key: 'title', header: t('app.content.title'), cell: (v) => v.title ?? '' },
    { key: 'language', header: t('app.content.language'), cell: (v) => fmt.displayName(v.language, 'language') },
    { key: 'ai', header: t('app.ai.column'), cell: (v) => (v.ai_generated ? <Badge tone="info">{t('app.ai.assistedBadge')}</Badge> : t('app.ai.human')) },
    { key: 'hash', header: t('app.content.sha256'), cell: (v) => <Id value={v.content_sha256} /> },
    { key: 'created', header: t('app.content.created'), cell: (v) => <When value={v.created_at} /> },
  ];
  const options = versions.map((v) => ({ value: v.id, label: t('app.versions.option', { number: fmt.number(v.version_number) }) }));

  return (
    <div className="cp-stack">
      <Table caption={t('app.versions.caption')} columns={columns} rows={versions} rowKey={(v) => v.id} empty={t('app.content.noVersion')} />
      {versions.length > 1 && (
        <section aria-labelledby="cp-compare-title" className="cp-panel">
          <h2 id="cp-compare-title">{t('app.versions.compare')}</h2>
          <div className="cp-filters">
            <Select label={t('app.versions.from')} value={from} onChange={(e) => setFrom(e.target.value)} options={options} />
            <Select label={t('app.versions.to')} value={to} onChange={(e) => setTo(e.target.value)} options={options} />
          </div>
          <p role="status" className="cp-muted">{changed ? t('app.versions.differences') : t('app.versions.same')}</p>
          <ol className="cp-diff" aria-label={t('app.versions.compare')}>
            {lines.map((l, i) => (
              <li key={i} className={`cp-diff__line cp-diff__line--${l.kind}`}>
                <span className="cp-diff__mark" aria-hidden="true">{l.kind === 'added' ? '+' : l.kind === 'removed' ? '−' : ' '}</span>
                {l.kind !== 'same' && <VisuallyHidden>{t(l.kind === 'added' ? 'app.versions.added' : 'app.versions.removed')}</VisuallyHidden>}
                <span className="cp-diff__text">{l.text || ' '}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
