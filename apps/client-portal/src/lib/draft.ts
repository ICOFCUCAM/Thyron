import type { ApiClient } from '@thyron/web-core';
import * as Y from 'yjs';
import type { ContentDocument, DocBlock, DocInline } from './document.js';

/**
 * The client side of co-editing (M21): this browser's copy of the item's
 * working draft, a Yjs document (CRDT). Local changes are sent as updates
 * (POST /content/{id}/draft/updates); the updates of the other editors are
 * fetched after the last sequence number seen (GET …/draft?after=), from any
 * API replica, and merged in any order to the same result. The layout of the
 * Yjs document is the server's (services/core-api/src/studio/collab.ts):
 * `blocks`, a Y.Array of Y.Maps, each with its text as a Y.Text whose
 * attributes are the marks.
 */
export interface Presence { user_id: string; display_name: string; client_id: string; cursor: { block_id: string; offset: number } | null; seen_at: string }

const REMOTE = Symbol('remote');
const POLL_MS = 2000;
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function toB64(u: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

export class DraftSession {
  readonly doc = new Y.Doc();
  readonly clientId = `c-${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  seq = 0;
  presence: Presence[] = [];
  error: unknown = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: Uint8Array[] = [];
  private sending = false;
  private stopped = false;
  private listeners = new Set<() => void>();

  constructor(private readonly api: ApiClient, readonly contentId: string, private readonly editable: boolean) {
    this.doc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin !== REMOTE && this.editable) { this.pending.push(u); void this.flush(); }
      this.emit();
    });
  }

  get blocks(): Y.Array<Y.Map<unknown>> { return this.doc.getArray('blocks') as Y.Array<Y.Map<unknown>>; }

  subscribe(l: () => void) { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  private emit() { for (const l of this.listeners) l(); }

  async open(signal?: AbortSignal) {
    const d = await this.api.get('/content/{contentId}/draft', { path: { contentId: this.contentId }, ...(signal ? { signal } : {}) });
    if (d.state) Y.applyUpdate(this.doc, fromB64(d.state), REMOTE);
    this.seq = d.seq;
    this.presence = (d.presence ?? []) as Presence[];
    this.emit();
    this.schedule();
  }

  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.listeners.clear(); }

  private schedule() {
    if (this.stopped) return;
    this.timer = setTimeout(() => { void this.poll().finally(() => this.schedule()); }, POLL_MS);
  }

  /** The others' changes since the last one seen; a compacted draft is reloaded whole. */
  async poll() {
    try {
      const d = await this.api.get('/content/{contentId}/draft', { path: { contentId: this.contentId }, query: { after: this.seq } });
      if (d.reset) {
        const full = await this.api.get('/content/{contentId}/draft', { path: { contentId: this.contentId } });
        if (full.state) Y.applyUpdate(this.doc, fromB64(full.state), REMOTE);
        this.seq = full.seq;
      } else {
        for (const u of d.updates ?? []) if (u.update && u.client_id !== this.clientId) Y.applyUpdate(this.doc, fromB64(u.update), REMOTE);
        this.seq = d.seq ?? this.seq;
      }
      this.presence = (d.presence ?? []) as Presence[];
      this.error = null;
    } catch (e) { this.error = e; }
    this.emit();
  }

  async heartbeat(cursor: { block_id: string; offset: number } | null) {
    if (!this.editable) return;
    try {
      const r = await this.api.put('/content/{contentId}/draft/presence', { path: { contentId: this.contentId },
        body: { client_id: this.clientId, ...(cursor ? { cursor } : {}) } });
      this.presence = (r as unknown as Presence[]) ?? this.presence;
      this.emit();
    } catch { /* presence is best effort */ }
  }

  /** Sends the local changes, merged into one update, in order. */
  private async flush() {
    if (this.sending || this.pending.length === 0) return;
    this.sending = true;
    const batch = Y.mergeUpdates(this.pending.splice(0));
    try {
      // The sequence number stays the last one polled: other editors' updates before ours are still to be read (ours are skipped by client id).
      await this.api.post('/content/{contentId}/draft/updates', { path: { contentId: this.contentId }, body: { client_id: this.clientId, update: toB64(batch) } });
      this.error = null;
    } catch (e) { this.error = e; this.pending.unshift(batch); }
    this.sending = false;
    this.emit();
    if (this.pending.length > 0 && !this.error) void this.flush();
  }

  /** Every local change sent (before saving a version). */
  async settle() {
    for (let i = 0; i < 50 && (this.sending || this.pending.length > 0); i++) {
      if (!this.sending) await this.flush(); else await new Promise((r) => setTimeout(r, 50));
      if (this.error) throw this.error;
    }
  }
}

/** The Y.Text of a block, if it has one. */
export const textOf = (b: Y.Map<unknown>) => (b.get('text') instanceof Y.Text ? (b.get('text') as Y.Text) : null);

/** The plain text of a Y.Text (footnote references as nothing). */
export function plainOf(t: Y.Text | null): string {
  if (!t) return '';
  return (t.toDelta() as { insert: unknown }[]).map((d) => (typeof d.insert === 'string' ? d.insert : '')).join('');
}

/**
 * Applies the new value of a block's text field as the smallest change
 * (common start and end kept), so that another editor's concurrent change
 * elsewhere in the same block is kept too. Works on the plain text: a block
 * with footnote references is edited around them.
 */
export function applyText(doc: Y.Doc, t: Y.Text, next: string) {
  const prev = plainOf(t);
  if (prev === next) return;
  let start = 0;
  while (start < prev.length && start < next.length && prev[start] === next[start]) start++;
  let endPrev = prev.length, endNext = next.length;
  while (endPrev > start && endNext > start && prev[endPrev - 1] === next[endNext - 1]) { endPrev--; endNext--; }
  const map = (plainOffset: number) => yOffset(t, plainOffset);
  doc.transact(() => {
    const a = map(start), b = map(endPrev);
    if (b > a) t.delete(a, b - a);
    if (endNext > start) t.insert(a, next.slice(start, endNext), formatAt(t, a));
  });
}

/** A plain-text offset (what a text field shows) as a Y.Text offset (footnote references count one). */
export function yOffset(t: Y.Text, plainOffset: number): number {
  let plain = 0, y = 0;
  for (const d of t.toDelta() as { insert: unknown }[]) {
    if (typeof d.insert === 'string') {
      if (plain + d.insert.length >= plainOffset) return y + (plainOffset - plain);
      plain += d.insert.length; y += d.insert.length;
    } else y += 1;
  }
  return y;
}

/** Whether a mark covers the whole of a plain-text range. */
export function hasMark(t: Y.Text, start: number, end: number, mark: string): boolean {
  const a = yOffset(t, start), b = yOffset(t, end);
  if (b <= a) return false;
  let pos = 0;
  for (const d of t.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
    const len = typeof d.insert === 'string' ? d.insert.length : 1;
    if (pos + len > a && pos < b && !d.attributes?.[mark]) return false;
    pos += len;
  }
  return true;
}

/** The marks at a position, so typed text continues the formatting around it. */
function formatAt(t: Y.Text, at: number): Record<string, unknown> {
  let pos = 0;
  for (const d of t.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
    const len = typeof d.insert === 'string' ? d.insert.length : 1;
    if (at > pos && at <= pos + len) {
      const { link: _l, claim: _c, ...rest } = d.attributes ?? {};
      return rest;
    }
    pos += len;
  }
  return {};
}

let counter = 0;
export const newBlockId = (prefix = 'b') => `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`;

/** A new block as the server lays it out. */
export function blockToY(b: DocBlock): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  m.set('id', b.id);
  m.set('type', b.type);
  if (b.type === 'heading') m.set('level', b.level);
  if (b.type === 'list_item') m.set('list', b.list);
  if (b.type === 'table') { m.set('header_row', b.header_row); m.set('rows', JSON.stringify(b.rows)); return m; }
  if (b.type === 'media') { m.set('media_id', b.media_id); m.set('alt', b.alt); if (b.caption) m.set('caption', b.caption); return m; }
  const t = new Y.Text();
  m.set('text', t);
  let at = 0;
  for (const x of b.text) {
    if (x.type === 'text') {
      const attrs: Record<string, unknown> = {};
      for (const k of x.marks ?? []) attrs[k.type] = k.type === 'link' ? k.href : k.type === 'claim' ? k.claim_id : true;
      if (Object.keys(attrs).length) t.insert(at, x.text, attrs); else t.insert(at, x.text);
      at += x.text.length;
    } else { t.insertEmbed(at, { footnote_ref: x.ref }); at += 1; }
  }
  return m;
}

/** The draft as a document (for the formatted view beside the editor). */
export function readDraft(doc: Y.Doc): ContentDocument {
  const blocks: DocBlock[] = [];
  for (const m of (doc.getArray('blocks') as Y.Array<Y.Map<unknown>>).toArray()) {
    const id = String(m.get('id') ?? ''); const type = String(m.get('type') ?? 'paragraph');
    if (type === 'table') {
      let rows: DocInline[][][] = [];
      try { rows = JSON.parse(String(m.get('rows') ?? '[]')) as DocInline[][][]; } catch { rows = []; }
      blocks.push({ id, type: 'table', header_row: m.get('header_row') === true, rows });
    } else if (type === 'media') {
      blocks.push({ id, type: 'media', media_id: String(m.get('media_id') ?? ''), alt: String(m.get('alt') ?? ''), ...(m.get('caption') ? { caption: String(m.get('caption')) } : {}) });
    } else {
      const text: DocInline[] = [];
      const t = textOf(m);
      for (const d of (t?.toDelta() ?? []) as { insert: unknown; attributes?: Record<string, unknown> }[]) {
        if (typeof d.insert === 'string') {
          const a = d.attributes ?? {};
          const marks = [
            ...(a.bold === true ? [{ type: 'bold' as const }] : []), ...(a.italic === true ? [{ type: 'italic' as const }] : []),
            ...(typeof a.link === 'string' ? [{ type: 'link' as const, href: a.link }] : []), ...(typeof a.claim === 'string' ? [{ type: 'claim' as const, claim_id: a.claim }] : []),
          ];
          text.push(marks.length ? { type: 'text', text: d.insert, marks } : { type: 'text', text: d.insert });
        } else if (d.insert && typeof d.insert === 'object' && 'footnote_ref' in d.insert) text.push({ type: 'footnote_ref', ref: String((d.insert as { footnote_ref: unknown }).footnote_ref) });
      }
      if (type === 'heading') blocks.push({ id, type, level: Number(m.get('level') ?? 2) as 1 | 2 | 3, text });
      else if (type === 'list_item') blocks.push({ id, type, list: m.get('list') === 'ordered' ? 'ordered' : 'bullet', text });
      else blocks.push({ id, type: type as 'paragraph' | 'quote' | 'footnote', text });
    }
  }
  return { type: 'doc', schema: 1, blocks };
}
