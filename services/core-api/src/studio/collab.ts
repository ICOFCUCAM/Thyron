import * as Y from 'yjs';
import { DOCUMENT_SCHEMA, type Block, type ContentDocument, type Inline, type Mark } from './document';

/**
 * Real-time co-editing (M21; specification 03 §5.2, ADR to follow).
 *
 * The working draft of a content item is a Yjs document (a CRDT): every
 * client edits its own copy and sends its changes as binary updates; updates
 * merge in any order to the same result, so no server has to hold the
 * document in memory. Updates are appended to PostgreSQL
 * (content.draft_updates) and every API replica serves them from there: a
 * client sends its updates with POST and fetches the ones after the last
 * sequence number it has with GET, through any proxy or load balancer,
 * without sticky sessions or a WebSocket hub. The draft is compacted into a
 * snapshot (content.drafts) once enough updates have accumulated.
 *
 * The draft is never what is approved: saving it writes an immutable version
 * (a plain JSON document, validated and sanitised), and an approval binds to
 * that version's hash (M7). Editing the draft after a version was saved never
 * changes the version.
 *
 * Layout of the Yjs document: `blocks` is a Y.Array of Y.Maps, one per block,
 * with the block's fields as plain values and its text as a Y.Text whose
 * formatting attributes are the marks (bold, italic, link = href, claim =
 * claim id) and whose embeds are footnote references. A table's rows are one
 * JSON value (tables are edited cell by cell, not character by character).
 */
export const MAX_UPDATE_BYTES = 256 * 1024;
/** Updates after which the draft is compacted into its snapshot. */
export const COMPACT_AFTER = 200;

type Attrs = Record<string, unknown>;

function marksToAttrs(marks: Mark[] | undefined): Attrs | undefined {
  if (!marks || marks.length === 0) return undefined;
  const a: Attrs = {};
  for (const m of marks) {
    if (m.type === 'bold') a.bold = true;
    else if (m.type === 'italic') a.italic = true;
    else if (m.type === 'link') a.link = m.href;
    else if (m.type === 'claim') a.claim = m.claim_id;
  }
  return a;
}

function attrsToMarks(a: Attrs | undefined): Mark[] | undefined {
  if (!a) return undefined;
  const out: Mark[] = [];
  if (a.bold === true) out.push({ type: 'bold' });
  if (a.italic === true) out.push({ type: 'italic' });
  if (typeof a.link === 'string') out.push({ type: 'link', href: a.link });
  if (typeof a.claim === 'string') out.push({ type: 'claim', claim_id: a.claim });
  return out.length > 0 ? out : undefined;
}

function fillText(t: Y.Text, xs: Inline[]) {
  let at = 0;
  for (const x of xs) {
    if (x.type === 'text') {
      const attrs = marksToAttrs(x.marks);
      if (attrs) t.insert(at, x.text, attrs); else t.insert(at, x.text);
      at += x.text.length;
    } else {
      t.insertEmbed(at, { footnote_ref: x.ref });
      at += 1;
    }
  }
}

function readText(t: Y.Text | undefined): Inline[] {
  if (!(t instanceof Y.Text)) return [];
  const out: Inline[] = [];
  for (const op of t.toDelta() as { insert: unknown; attributes?: Attrs }[]) {
    if (typeof op.insert === 'string') {
      const marks = attrsToMarks(op.attributes);
      out.push(marks ? { type: 'text', text: op.insert, marks } : { type: 'text', text: op.insert });
    } else if (op.insert && typeof op.insert === 'object' && typeof (op.insert as { footnote_ref?: unknown }).footnote_ref === 'string') {
      out.push({ type: 'footnote_ref', ref: (op.insert as { footnote_ref: string }).footnote_ref });
    }
  }
  return out;
}

/** A Y.Map for one block. */
export function blockToY(b: Block): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  m.set('id', b.id);
  m.set('type', b.type);
  if (b.type === 'heading') m.set('level', b.level);
  if (b.type === 'list_item') m.set('list', b.list);
  if (b.type === 'table') { m.set('header_row', b.header_row); m.set('rows', JSON.stringify(b.rows)); return m; }
  if (b.type === 'media') { m.set('media_id', b.media_id); m.set('alt', b.alt); if (b.caption) m.set('caption', b.caption); return m; }
  const t = new Y.Text();
  m.set('text', t);
  fillText(t, b.text);
  return m;
}

/** Fills an empty Yjs document with a saved version's document (the draft's starting point). */
export function seed(doc: Y.Doc, d: ContentDocument) {
  doc.transact(() => {
    const blocks = doc.getArray<Y.Map<unknown>>('blocks');
    blocks.insert(0, d.blocks.map((b) => blockToY(b)));
  });
}

/** The draft as a plain document (not yet validated: parseDocument checks and sanitises it). */
export function readDocument(doc: Y.Doc): ContentDocument {
  const blocks: unknown[] = [];
  for (const m of doc.getArray<Y.Map<unknown>>('blocks').toArray()) {
    if (!(m instanceof Y.Map)) continue;
    const type = m.get('type');
    const id = m.get('id');
    if (type === 'table') {
      let rows: unknown = [];
      try { rows = JSON.parse(String(m.get('rows') ?? '[]')); } catch { rows = []; }
      blocks.push({ id, type, header_row: m.get('header_row') === true, rows });
    } else if (type === 'media') {
      const caption = m.get('caption');
      blocks.push({ id, type, media_id: m.get('media_id'), alt: m.get('alt') ?? '', ...(typeof caption === 'string' && caption.length > 0 ? { caption } : {}) });
    } else {
      const extra = type === 'heading' ? { level: m.get('level') } : type === 'list_item' ? { list: m.get('list') } : {};
      blocks.push({ id, type, ...extra, text: readText(m.get('text') as Y.Text | undefined) });
    }
  }
  return { type: 'doc', schema: DOCUMENT_SCHEMA, blocks } as ContentDocument;
}

/** Merges a snapshot and the updates after it into one state. */
export function mergeState(snapshot: Uint8Array | null, updates: Uint8Array[]): Uint8Array {
  const parts = snapshot && snapshot.length > 0 ? [snapshot, ...updates] : updates;
  if (parts.length === 0) return Y.encodeStateAsUpdate(new Y.Doc());
  return Y.mergeUpdates(parts);
}

/** A Yjs document from a state. */
export function docFrom(state: Uint8Array): Y.Doc {
  const d = new Y.Doc();
  Y.applyUpdate(d, state);
  return d;
}

/**
 * Checks that an update a client sent is a well-formed Yjs update that
 * applies to the draft, and that the draft stays within the limits: a
 * malformed or oversized update is refused before it is stored.
 */
export function checkUpdate(state: Uint8Array, update: Uint8Array): { ok: true } | { ok: false; reason: string } {
  if (update.length === 0) return { ok: false, reason: 'the update is empty' };
  if (update.length > MAX_UPDATE_BYTES) return { ok: false, reason: `at most ${MAX_UPDATE_BYTES} bytes per update` };
  try {
    // Throws on a malformed update.
    Y.decodeUpdate(update);
    const d = docFrom(state);
    Y.applyUpdate(d, update);
    const blocks = d.getArray('blocks');
    if (blocks.length > 2000) return { ok: false, reason: 'the draft has too many blocks' };
    if (JSON.stringify(blocks.toJSON()).length > 400_000) return { ok: false, reason: 'the draft is too long' };
    return { ok: true };
  } catch {
    return { ok: false, reason: 'the update is not a valid draft change' };
  }
}

/** The seed update of a version's document, as a client would send it. */
export function seedUpdate(d: ContentDocument): Uint8Array {
  const doc = new Y.Doc();
  seed(doc, d);
  return Y.encodeStateAsUpdate(doc);
}
