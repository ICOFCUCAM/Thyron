import { useI18n } from '@thyron/ui';
import { Fragment, type ReactNode } from 'react';
import { safeLink, type ContentDocument, type DocBlock, type DocInline } from '../../lib/document.js';

/** Inline runs as React elements: no HTML is ever parsed. A claim is marked so reviewers see what needs a source. */
export function Inlines({ runs, footnotes }: { runs: DocInline[]; footnotes: Map<string, number> }) {
  const { t, fmt } = useI18n();
  return (
    <>
      {runs.map((r, i) => {
        if (r.type === 'footnote_ref') {
          const n = footnotes.get(r.ref);
          return <sup key={i}><a className="thy-link" href={`#fn-${r.ref}`} aria-label={t('app.studio.footnoteRef', { n: fmt.number(n ?? 0) })}>{fmt.number(n ?? 0)}</a></sup>;
        }
        let node: ReactNode = r.text;
        for (const m of r.marks ?? []) {
          if (m.type === 'bold') node = <strong>{node}</strong>;
          else if (m.type === 'italic') node = <em>{node}</em>;
          else if (m.type === 'claim') node = <mark className="cp-claim" data-claim={m.claim_id}>{node}</mark>;
          else if (m.type === 'link' && safeLink(m.href)) node = <a className="thy-link" href={m.href} rel="noopener noreferrer nofollow" target="_blank">{node}</a>;
        }
        return <Fragment key={i}>{node}</Fragment>;
      })}
    </>
  );
}

/** A structured version, rendered (headings, lists, quotes, tables, media with their alternative text, footnotes). */
export function DocumentView({ doc, mediaUrl }: { doc: ContentDocument; mediaUrl?: (mediaId: string) => string | undefined }) {
  const { t } = useI18n();
  const footnotes = new Map(doc.blocks.filter((b) => b.type === 'footnote').map((b, i) => [b.id, i + 1]));
  const groups: (DocBlock | DocBlock[])[] = [];
  for (const b of doc.blocks) {
    const last = groups[groups.length - 1];
    if (b.type === 'list_item' && Array.isArray(last) && last[0]!.type === 'list_item' && (last[0] as { list: string }).list === b.list) last.push(b);
    else groups.push(b.type === 'list_item' ? [b] : b);
  }
  const notes = doc.blocks.filter((b): b is { id: string; type: 'footnote'; text: DocInline[] } => b.type === 'footnote');
  return (
    <div className="cp-doc">
      {groups.map((g) => {
        if (Array.isArray(g)) {
          const items = g.map((b) => <li key={b.id}><Inlines runs={(b as { text: DocInline[] }).text} footnotes={footnotes} /></li>);
          return (g[0] as { list: string }).list === 'ordered' ? <ol key={g[0]!.id}>{items}</ol> : <ul key={g[0]!.id}>{items}</ul>;
        }
        const b = g;
        switch (b.type) {
          case 'heading': {
            // Inside a page whose h1 is the item, document headings start at h2.
            const H = (`h${Math.min(6, b.level + 1)}`) as 'h2' | 'h3' | 'h4';
            return <H key={b.id}><Inlines runs={b.text} footnotes={footnotes} /></H>;
          }
          case 'quote': return <blockquote key={b.id}><Inlines runs={b.text} footnotes={footnotes} /></blockquote>;
          case 'table': {
            const [head, ...rest] = b.header_row ? b.rows : [undefined, ...b.rows];
            return (
              <div key={b.id} className="cp-doc__table">
                <table>
                  {head && <thead><tr>{head.map((c, i) => <th key={i} scope="col"><Inlines runs={c} footnotes={footnotes} /></th>)}</tr></thead>}
                  <tbody>{rest.filter(Boolean).map((r, i) => <tr key={i}>{r!.map((c, j) => <td key={j}><Inlines runs={c} footnotes={footnotes} /></td>)}</tr>)}</tbody>
                </table>
              </div>
            );
          }
          case 'media': {
            const src = mediaUrl?.(b.media_id);
            return (
              <figure key={b.id} className="cp-doc__media">
                {src ? <img src={src} alt={b.alt} /> : <div className="cp-doc__media-placeholder" role="img" aria-label={b.alt}>{t('app.studio.mediaPlaceholder')}</div>}
                {b.caption && <figcaption>{b.caption}</figcaption>}
              </figure>
            );
          }
          case 'footnote': return null;
          default: return <p key={b.id}><Inlines runs={b.text} footnotes={footnotes} /></p>;
        }
      })}
      {notes.length > 0 && (
        <section className="cp-doc__notes" aria-label={t('app.studio.footnotes')}>
          <ol>{notes.map((n) => <li key={n.id} id={`fn-${n.id}`}><Inlines runs={n.text} footnotes={footnotes} /></li>)}</ol>
        </section>
      )}
    </div>
  );
}
