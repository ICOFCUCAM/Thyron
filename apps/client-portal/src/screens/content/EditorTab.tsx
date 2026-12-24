import { Badge, Button, Checkbox, Dialog, Form, Select, TextArea, TextField, useFormErrors, useI18n, useToast, VisuallyHidden } from '@thyron/ui';
import { useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent } from 'react';
import * as Y from 'yjs';
import { ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import { safeLink, type DocBlock, type DocInline } from '../../lib/document.js';
import { applyText, blockToY, DraftSession, hasMark, newBlockId, plainOf, readDraft, textOf, yOffset } from '../../lib/draft.js';
import { listOf } from '../../lib/list.js';
import { useMediaUrls } from '../../lib/media.js';
import type { ItemContext } from '../ContentDetail.js';
import { CommentsPanel, type Selection } from './CommentsPanel.js';
import { DocumentView } from './DocumentView.js';

type Kind = 'paragraph' | 'heading1' | 'heading2' | 'heading3' | 'bullet' | 'ordered' | 'quote' | 'footnote';
const KINDS: readonly Kind[] = ['paragraph', 'heading1', 'heading2', 'heading3', 'bullet', 'ordered', 'quote', 'footnote'];
const kindOf = (b: Y.Map<unknown>): Kind => {
  const type = b.get('type');
  if (type === 'heading') return `heading${Number(b.get('level') ?? 2)}` as Kind;
  if (type === 'list_item') return b.get('list') === 'ordered' ? 'ordered' : 'bullet';
  return (KINDS as readonly string[]).includes(String(type)) ? (type as Kind) : 'paragraph';
};

/**
 * The co-editor (M21; review item 151): the working draft of the item,
 * shared with every editor in real time (Yjs), with a formatting toolbar,
 * blocks (headings, lists, quotes, tables, media, footnotes), claims to be
 * sourced, who else is editing, comments and suggestions anchored to text,
 * and saving the draft as a new version. Approvals bind to saved versions,
 * never to the draft.
 */
export function EditorTab({ ctx, onDone }: { ctx: ItemContext; onDone?: () => void }) {
  const { t, fmt, locale } = useI18n();
  const { api, can, me } = useSession();
  const editable = can('appendContentDraftUpdate') && ctx.item.status === 'draft';
  const session = useMemo(() => new DraftSession(api, ctx.item.id, editable), [api, ctx.item.id, editable]);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [error, setError] = useState<unknown>(null);
  const [opened, setOpened] = useState(false);
  const [focus, setFocus] = useState<{ blockId: string; start: number; end: number } | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [mediaOpen, setMediaOpen] = useState(false);
  const [announce, setAnnounce] = useState('');
  const fields = useRef(new Map<string, HTMLTextAreaElement>());

  useEffect(() => {
    const off = session.subscribe(rerender);
    const ctl = new AbortController();
    session.open(ctl.signal).then(() => setOpened(true), (e: unknown) => { if (!ctl.signal.aborted) setError(e); });
    return () => { ctl.abort(); off(); session.stop(); };
  }, [session]);

  // Presence: a heartbeat with this editor's position (a block and an offset, never text).
  useEffect(() => {
    if (!opened || !editable) return;
    void session.heartbeat(focus ? { block_id: focus.blockId, offset: focus.start } : null);
    const timer = setInterval(() => void session.heartbeat(focus ? { block_id: focus.blockId, offset: focus.start } : null), 20_000);
    return () => clearInterval(timer);
  }, [opened, editable, session, focus?.blockId]);

  const blocks = session.blocks.toArray();
  const draft = readDraft(session.doc);
  const mediaIds = draft.blocks.filter((b): b is Extract<DocBlock, { type: 'media' }> => b.type === 'media').map((b) => b.media_id);
  const urls = useMediaUrls(api, mediaIds, opened);
  const others = session.presence.filter((p) => p.user_id !== me.user.id);

  if (error) return <ProblemNotice error={error} />;
  if (!opened) return <p role="status" className="cp-muted">{t('app.studio.opening')}</p>;

  const blockById = (id: string) => blocks.find((b) => b.get('id') === id);
  const indexOf = (id: string) => blocks.findIndex((b) => b.get('id') === id);
  const focused = focus ? blockById(focus.blockId) : undefined;
  const focusedText = focused ? textOf(focused) : null;
  const hasRange = !!focus && focus.end > focus.start && !!focusedText;

  function track(id: string, el: HTMLTextAreaElement) { setFocus({ blockId: id, start: el.selectionStart, end: el.selectionEnd }); }

  function toggle(mark: 'bold' | 'italic') {
    if (!hasRange || !focusedText) return;
    const on = hasMark(focusedText, focus!.start, focus!.end, mark);
    const a = yOffset(focusedText, focus!.start), b = yOffset(focusedText, focus!.end);
    focusedText.format(a, b - a, { [mark]: on ? null : true });
    setAnnounce(t(on ? 'app.studio.markRemoved' : 'app.studio.markApplied', { mark: t(`app.studio.mark.${mark}`) }));
  }
  function link(href: string | null) {
    if (!hasRange || !focusedText) return;
    const a = yOffset(focusedText, focus!.start), b = yOffset(focusedText, focus!.end);
    focusedText.format(a, b - a, { link: href });
    setAnnounce(t(href ? 'app.studio.linkAdded' : 'app.studio.linkRemoved'));
  }
  function claim() {
    if (!hasRange || !focusedText) return;
    const on = hasMark(focusedText, focus!.start, focus!.end, 'claim');
    const a = yOffset(focusedText, focus!.start), b = yOffset(focusedText, focus!.end);
    focusedText.format(a, b - a, { claim: on ? null : newBlockId('claim-') });
    setAnnounce(t(on ? 'app.studio.claimRemoved' : 'app.studio.claimMarked'));
  }
  function footnote() {
    if (!focus || !focusedText) return;
    const id = newBlockId('fn');
    session.doc.transact(() => {
      focusedText.insertEmbed(yOffset(focusedText, focus.end), { footnote_ref: id });
      session.blocks.push([blockToY({ id, type: 'footnote', text: [] })]);
    });
    setAnnounce(t('app.studio.footnoteAdded'));
  }
  function insert(b: DocBlock) {
    const at = focus ? indexOf(focus.blockId) + 1 : session.blocks.length;
    session.blocks.insert(at < 0 ? session.blocks.length : at, [blockToY(b)]);
    setAnnounce(t('app.studio.blockAdded'));
    setTimeout(() => fields.current.get(b.id)?.focus(), 0);
  }
  function setKind(b: Y.Map<unknown>, k: Kind) {
    session.doc.transact(() => {
      if (k.startsWith('heading')) { b.set('type', 'heading'); b.set('level', Number(k.slice(7))); b.delete('list'); }
      else if (k === 'bullet' || k === 'ordered') { b.set('type', 'list_item'); b.set('list', k); b.delete('level'); }
      else { b.set('type', k); b.delete('level'); b.delete('list'); }
    });
  }
  function move(id: string, by: -1 | 1) {
    const i = indexOf(id), j = i + by;
    if (i < 0 || j < 0 || j >= session.blocks.length) return;
    const copy = blockCopy(blocks[i]!);
    session.doc.transact(() => { session.blocks.delete(i, 1); session.blocks.insert(j, [copy]); });
    setAnnounce(t('app.studio.blockMoved', { position: fmt.number(j + 1) }));
    setTimeout(() => fields.current.get(id)?.focus(), 0);
  }
  function remove(id: string) {
    const i = indexOf(id);
    if (i >= 0) session.blocks.delete(i, 1);
    setAnnounce(t('app.studio.blockRemoved'));
  }
  const selection: Selection | null = hasRange && focusedText
    ? { block_id: focus!.blockId, start: focus!.start, end: focus!.end, quote: plainOf(focusedText).slice(focus!.start, focus!.end) } : null;

  function applySuggestion(anchor: Selection, text: string): boolean {
    const b = blockById(anchor.block_id);
    const tx = b ? textOf(b) : null;
    if (!tx) return false;
    const cur = plainOf(tx);
    if (cur.slice(anchor.start, anchor.end) !== anchor.quote) return false;
    applyText(session.doc, tx, cur.slice(0, anchor.start) + text + cur.slice(anchor.end));
    return true;
  }

  return (
    <div className="cp-editor">
      <div className="cp-editor__main">
        <div className="cp-row cp-editor__status">
          <p role="status" aria-live="polite" className="cp-muted">
            {others.length === 0 ? t('app.studio.aloneEditing') : t('app.studio.alsoEditing', { names: fmt.list(others.map((o) => o.display_name)) })}
          </p>
          {session.error ? <Badge tone="warning">{t('app.studio.notSynced')}</Badge> : <Badge tone="success">{t('app.studio.synced')}</Badge>}
          {!editable && <Badge tone="neutral">{t('app.studio.readOnly')}</Badge>}
        </div>
        <VisuallyHidden><p aria-live="polite">{announce}</p></VisuallyHidden>
        {editable && (
          <Toolbar label={t('app.studio.toolbar')}>
            <Button size="small" aria-pressed={hasRange && focusedText ? hasMark(focusedText, focus!.start, focus!.end, 'bold') : false} disabled={!hasRange} onClick={() => toggle('bold')}>{t('app.studio.mark.bold')}</Button>
            <Button size="small" aria-pressed={hasRange && focusedText ? hasMark(focusedText, focus!.start, focus!.end, 'italic') : false} disabled={!hasRange} onClick={() => toggle('italic')}>{t('app.studio.mark.italic')}</Button>
            <Button size="small" disabled={!hasRange} onClick={() => setLinkOpen(true)}>{t('app.studio.link')}</Button>
            <Button size="small" disabled={!hasRange} onClick={claim}>{t('app.studio.claim')}</Button>
            <Button size="small" disabled={!focusedText} onClick={footnote}>{t('app.studio.footnote')}</Button>
            <span className="cp-toolbar__sep" aria-hidden="true" />
            <Button size="small" onClick={() => insert({ id: newBlockId('p'), type: 'paragraph', text: [] })}>{t('app.studio.addParagraph')}</Button>
            <Button size="small" onClick={() => insert({ id: newBlockId('h'), type: 'heading', level: 2, text: [] })}>{t('app.studio.addHeading')}</Button>
            <Button size="small" onClick={() => insert({ id: newBlockId('l'), type: 'list_item', list: 'bullet', text: [] })}>{t('app.studio.addList')}</Button>
            <Button size="small" onClick={() => insert({ id: newBlockId('t'), type: 'table', header_row: true, rows: [[[], []], [[], []]] })}>{t('app.studio.addTable')}</Button>
            <Button size="small" onClick={() => setMediaOpen(true)}>{t('app.studio.addMedia')}</Button>
          </Toolbar>
        )}
        <ol className="cp-blocks" aria-label={t('app.studio.blocks')}>
          {blocks.map((b, i) => {
            const id = String(b.get('id'));
            const type = String(b.get('type'));
            const label = t('app.studio.blockLabel', { n: fmt.number(i + 1), kind: t(`app.studio.kind.${type === 'table' ? 'table' : type === 'media' ? 'media' : kindOf(b)}`) });
            const editors = session.presence.filter((p) => p.user_id !== me.user.id && p.cursor?.block_id === id);
            return (
              <li key={id} className="cp-block" aria-label={label}>
                <div className="cp-block__head">
                  <span className="cp-block__label">{label}</span>
                  {editors.length > 0 && <Badge tone="info">{t('app.studio.editingHere', { names: fmt.list(editors.map((e) => e.display_name)) })}</Badge>}
                  {editable && (
                    <span className="cp-block__actions">
                      {type !== 'table' && type !== 'media' && (
                        <Select label={t('app.studio.blockKind')} value={kindOf(b)} onChange={(e) => setKind(b, e.target.value as Kind)}
                          options={KINDS.map((k) => ({ value: k, label: t(`app.studio.kind.${k}`) }))} />
                      )}
                      <Button size="small" disabled={i === 0} onClick={() => move(id, -1)} aria-label={t('app.studio.moveUp', { block: label })}>{t('app.studio.up')}</Button>
                      <Button size="small" disabled={i === blocks.length - 1} onClick={() => move(id, 1)} aria-label={t('app.studio.moveDown', { block: label })}>{t('app.studio.down')}</Button>
                      <Button size="small" variant="danger" onClick={() => remove(id)} aria-label={t('app.studio.removeBlock', { block: label })}>{t('app.studio.remove')}</Button>
                    </span>
                  )}
                </div>
                {type === 'table' ? <TableEditor block={b} doc={session.doc} editable={editable} label={label} />
                  : type === 'media' ? <MediaBlockEditor block={b} editable={editable} url={urls.get(String(b.get('media_id')))} />
                    : (
                      <TextArea label={<VisuallyHidden>{label}</VisuallyHidden>} rows={type === 'heading' ? 1 : 3} value={plainOf(textOf(b))} readOnly={!editable}
                        ref={(el: HTMLTextAreaElement | null) => { if (el) fields.current.set(id, el); else fields.current.delete(id); }}
                        onChange={(e) => { const tx = textOf(b); if (tx) applyText(session.doc, tx, e.target.value); track(id, e.target); }}
                        onSelect={(e) => track(id, e.currentTarget)} onFocus={(e) => track(id, e.currentTarget)} />
                    )}
              </li>
            );
          })}
        </ol>
        {editable && <SaveDraft ctx={ctx} session={session} onSaved={onDone} defaultLanguage={ctx.item.current_version?.language ?? locale.language} />}
      </div>
      <aside className="cp-editor__side" aria-label={t('app.studio.side')}>
        <section className="cp-panel" aria-labelledby="cp-draft-preview">
          <h2 id="cp-draft-preview">{t('app.studio.formatted')}</h2>
          <DocumentView doc={draft} mediaUrl={(m) => urls.get(m)} />
        </section>
        <CommentsPanel ctx={ctx} selection={selection} onApply={editable ? applySuggestion : undefined} />
      </aside>
      <LinkDialog open={linkOpen} onClose={() => setLinkOpen(false)} onLink={(h) => { link(h); setLinkOpen(false); }} />
      <MediaPicker open={mediaOpen} onClose={() => setMediaOpen(false)}
        onPick={(m) => { insert({ id: newBlockId('m'), type: 'media', media_id: m.id, alt: m.alt_text ?? m.title }); setMediaOpen(false); }} />
    </div>
  );
}

/** A copy of a block for moving it (Yjs types cannot be moved; the text keeps its marks). */
function blockCopy(b: Y.Map<unknown>): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  for (const [k, v] of b.entries()) {
    if (v instanceof Y.Text) { const t = new Y.Text(); t.applyDelta(v.toDelta()); m.set(k, t); } else m.set(k, v);
  }
  return m;
}

/** A toolbar: one tab stop, arrow keys move between its controls (WAI-ARIA toolbar pattern; reversed in right-to-left). */
function Toolbar({ label, children }: { label: string; children: React.ReactNode }) {
  const { locale } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const next = locale.direction === 'rtl' ? { ArrowLeft: 1, ArrowRight: -1 } : { ArrowLeft: -1, ArrowRight: 1 };
    const step = (next as Record<string, number>)[e.key];
    let j = -1;
    if (step) j = (i + step + items.length) % items.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = items.length - 1;
    if (j >= 0) { e.preventDefault(); items[j]!.focus(); }
  }
  return <div ref={ref} role="toolbar" aria-label={label} className="cp-toolbar" onKeyDown={onKey}>{children}</div>;
}

function TableEditor({ block, doc, editable, label }: { block: Y.Map<unknown>; doc: Y.Doc; editable: boolean; label: string }) {
  const { t, fmt } = useI18n();
  let rows: DocInline[][][] = [];
  try { rows = JSON.parse(String(block.get('rows') ?? '[]')) as DocInline[][][]; } catch { rows = []; }
  const cell = (c: DocInline[]) => c.map((x) => (x.type === 'text' ? x.text : '')).join('');
  const save = (next: DocInline[][][]) => doc.transact(() => block.set('rows', JSON.stringify(next)));
  const setCell = (r: number, c: number, v: string) => save(rows.map((row, i) => row.map((x, j) => (i === r && j === c ? (v ? [{ type: 'text', text: v }] : []) : x))));
  return (
    <div className="cp-table-editor">
      <table aria-label={label}>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {row.map((c, j) => (
                <td key={j}>
                  <TextField label={<VisuallyHidden>{t('app.studio.cell', { row: fmt.number(r + 1), column: fmt.number(j + 1) })}</VisuallyHidden>}
                    value={cell(c)} readOnly={!editable} onChange={(e) => setCell(r, j, e.target.value)} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {editable && (
        <div className="cp-row">
          <Button size="small" onClick={() => save([...rows, (rows[0] ?? [[]]).map(() => [])])}>{t('app.studio.addRow')}</Button>
          <Button size="small" disabled={(rows[0]?.length ?? 0) >= 20} onClick={() => save(rows.map((r) => [...r, []]))}>{t('app.studio.addColumn')}</Button>
          <Checkbox label={t('app.studio.headerRow')} checked={block.get('header_row') === true} onChange={(e) => doc.transact(() => block.set('header_row', e.target.checked))} />
        </div>
      )}
    </div>
  );
}

function MediaBlockEditor({ block, editable, url }: { block: Y.Map<unknown>; editable: boolean; url: string | undefined }) {
  const { t } = useI18n();
  const alt = String(block.get('alt') ?? '');
  return (
    <div className="cp-media-block">
      {url ? <img src={url} alt={alt} className="cp-media-block__img" /> : <div className="cp-doc__media-placeholder" role="img" aria-label={alt}>{t('app.studio.mediaPlaceholder')}</div>}
      <TextField label={t('app.media.altText')} hint={t('app.media.altHint')} required value={alt} readOnly={!editable}
        error={alt.trim() ? undefined : t('app.media.altRequired')} onChange={(e) => block.set('alt', e.target.value)} />
      <TextField label={t('app.media.caption')} value={String(block.get('caption') ?? '')} readOnly={!editable}
        onChange={(e) => (e.target.value ? block.set('caption', e.target.value) : block.delete('caption'))} />
    </div>
  );
}

function LinkDialog({ open, onClose, onLink }: { open: boolean; onClose: () => void; onLink: (href: string | null) => void }) {
  const { t } = useI18n();
  const [href, setHref] = useState('https://');
  const [err, setErr] = useState<string | undefined>();
  return (
    <Dialog open={open} onClose={onClose} title={t('app.studio.linkTitle')} description={t('app.studio.linkIntro')}
      footer={<>
        <Button onClick={() => onLink(null)}>{t('app.studio.unlink')}</Button>
        <Button onClick={onClose}>{t('ui.common.cancel')}</Button>
        <Button variant="primary" type="submit" form="cp-link-form">{t('app.studio.link')}</Button>
      </>}>
      <Form id="cp-link-form" onSubmit={() => { if (!safeLink(href.trim())) { setErr(t('app.studio.linkInvalid')); return; } setErr(undefined); onLink(href.trim()); }}>
        <TextField id="cp-link-href" label={t('app.studio.linkAddress')} dir="ltr" value={href} error={err} onChange={(e) => setHref(e.target.value)} />
      </Form>
    </Dialog>
  );
}

function MediaPicker({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (m: { id: string; title: string; alt_text?: string | null }) => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const media = useQuery(async (signal) => listOf(await api.get('/media', { query: { status: 'ready', limit: 50 }, signal })).filter((m) => m.media_type !== 'document' && !m.rights_expired), [open], open);
  return (
    <Dialog open={open} onClose={onClose} title={t('app.studio.pickMedia')} description={t('app.studio.pickMediaIntro')} footer={<Button onClick={onClose}>{t('ui.common.cancel')}</Button>}>
      {media.error ? <ProblemNotice error={media.error} /> : (
        <ul className="cp-list">
          {(media.data ?? []).map((m) => (
            <li key={m.id}><Button size="small" onClick={() => onPick(m)}>{t('app.studio.useMedia', { title: m.title })}</Button> <span className="cp-muted">{m.alt_text}</span></li>
          ))}
          {media.data && media.data.length === 0 && <li className="cp-muted">{t('app.media.noneReady')}</li>}
        </ul>
      )}
    </Dialog>
  );
}

function SaveDraft({ ctx, session, onSaved, defaultLanguage }: { ctx: ItemContext; session: DraftSession; onSaved?: () => void; defaultLanguage: string }) {
  const { t, locale } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [title, setTitle] = useState(ctx.item.current_version?.title ?? '');
  const [language, setLanguage] = useState(defaultLanguage);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { title: 'cp-save-title', language: 'cp-save-language' });
  const languages = locale.languages.some((l) => l.code === language) ? locale.languages : [{ code: language, name: language }, ...locale.languages];
  async function save() {
    setBusy(true); setError(null);
    try {
      await session.settle();
      await api.post('/content/{contentId}/draft/versions', { path: { contentId: ctx.item.id }, body: { language, ...(title.trim() ? { title: title.trim() } : {}) } });
      toast.show({ message: t('app.content.versionSaved'), tone: 'success' });
      setBusy(false);
      ctx.refresh();
      onSaved?.();
    } catch (e) { setError(e); setBusy(false); }
  }
  return (
    <Form onSubmit={() => void save()} errors={errors} aria-labelledby="cp-save-heading" className="cp-panel">
      <h2 id="cp-save-heading">{t('app.studio.saveTitle')}</h2>
      <p className="cp-muted">{t('app.studio.saveIntro')}</p>
      <TextField id="cp-save-title" label={t('app.content.title')} value={title} maxLength={500} error={errors.fieldError('title')} onChange={(e) => setTitle(e.target.value)} />
      <Select id="cp-save-language" label={t('app.content.language')} value={language} error={errors.fieldError('language')} onChange={(e) => setLanguage(e.target.value)}
        options={languages.map((l) => ({ value: l.code, label: l.name }))} />
      <Button variant="primary" type="submit" loading={busy}>{t('app.content.saveVersion')}</Button>
    </Form>
  );
}
