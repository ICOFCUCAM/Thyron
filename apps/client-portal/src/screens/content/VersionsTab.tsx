import { Badge, RadioGroup, Select, Table, useI18n, VisuallyHidden, type Column } from '@thyron/ui';
import { useMemo, useState } from 'react';
import { Id } from '../../app/components.js';
import { diffLines, sideBySide } from '../../lib/diff.js';
import { asDocument, documentLines } from '../../lib/document.js';
import type { ContentVersion } from '../../lib/types.js';
import type { ItemContext } from '../ContentDetail.js';
import { When } from '../shared.js';

/** A version as the lines compared: its title, then each block of its document (or its text, for versions without one). */
const linesOf = (v: ContentVersion) => {
  const d = asDocument(v.document);
  return `${v.title ?? ''}\n\n${d ? documentLines(d).join('\n') : v.body ?? ''}`;
};

/** Every version of the item (none is ever overwritten), and a comparison of any two: line by line, or side by side (M21). */
export function VersionsTab({ ctx }: { ctx: ItemContext }) {
  const { t, fmt } = useI18n();
  const versions = ctx.versions;
  const [from, setFrom] = useState(versions[1]?.id ?? versions[0]?.id ?? '');
  const [to, setTo] = useState(versions[0]?.id ?? '');
  const a = versions.find((v) => v.id === from);
  const b = versions.find((v) => v.id === to);
  const [layout, setLayout] = useState<'inline' | 'side'>('side');
  const lines = useMemo(() => (a && b ? diffLines(linesOf(a), linesOf(b)) : []), [a, b]);
  const rows = useMemo(() => sideBySide(lines), [lines]);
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
          <RadioGroup label={t('app.versions.layout')} value={layout} onChange={(v) => setLayout(v as typeof layout)}
            options={[{ value: 'side', label: t('app.versions.sideBySide') }, { value: 'inline', label: t('app.versions.inline') }]} />
          <p role="status" className="cp-muted">{changed ? t(layout === 'side' ? 'app.versions.differencesSide' : 'app.versions.differences') : t('app.versions.same')}</p>
          {layout === 'side' && a && b ? (
            <table className="cp-diff-side">
              <caption><VisuallyHidden>{t('app.versions.compare')}</VisuallyHidden></caption>
              <thead><tr>
                <th scope="col">{t('app.versions.option', { number: fmt.number(a.version_number) })}</th>
                <th scope="col">{t('app.versions.option', { number: fmt.number(b.version_number) })}</th>
              </tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={`cp-diff-side__row cp-diff-side__row--${r.kind}`}>
                    <td className={r.left === null ? 'cp-diff-side__empty' : r.kind === 'same' ? '' : 'cp-diff__line--removed'}>
                      {r.left !== null && r.kind !== 'same' && <VisuallyHidden>{t('app.versions.removed')}</VisuallyHidden>}{r.left ?? ''}
                    </td>
                    <td className={r.right === null ? 'cp-diff-side__empty' : r.kind === 'same' ? '' : 'cp-diff__line--added'}>
                      {r.right !== null && r.kind !== 'same' && <VisuallyHidden>{t('app.versions.added')}</VisuallyHidden>}{r.right ?? ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
          <ol className="cp-diff" aria-label={t('app.versions.compare')}>
            {lines.map((l, i) => (
              <li key={i} className={`cp-diff__line cp-diff__line--${l.kind}`}>
                <span className="cp-diff__mark" aria-hidden="true">{l.kind === 'added' ? '+' : l.kind === 'removed' ? '−' : ' '}</span>
                {l.kind !== 'same' && <VisuallyHidden>{t(l.kind === 'added' ? 'app.versions.added' : 'app.versions.removed')}</VisuallyHidden>}
                <span className="cp-diff__text">{l.text || ' '}</span>
              </li>
            ))}
          </ol>
          )}
        </section>
      )}
    </div>
  );
}
