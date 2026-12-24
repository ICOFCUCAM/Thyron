import { z } from 'zod';

/**
 * The structured document of a content version (M21; specification 03 §5.2).
 * A version's text is never stored as HTML: it is a list of typed blocks with
 * inline text runs and a closed set of marks. Everything a person or a
 * client sends is parsed against this schema and sanitised (control
 * characters removed, links limited to https and mailto) before it is stored;
 * the database checks the same shape again (content.document_ok, migration
 * 0048). `body` is the document's plain-text rendering, kept for search,
 * analytics and platforms that take plain text.
 */
export const DOCUMENT_SCHEMA = 1;
export const MAX_BLOCKS = 2000;
export const MAX_DOCUMENT_CHARS = 400_000;
export const MAX_MEDIA_PER_VERSION = 50;

// Control characters other than tab and newline; also the bidirectional overrides that can disguise text (Trojan Source).
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;
export const clean = (s: string) => s.replace(UNSAFE, '');
const safeText = (max: number) => z.string().max(max).transform(clean);
const blockId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'must be 1-64 letters, digits, - or _');
const claimId = z.string().regex(/^[A-Za-z0-9_-]{4,64}$/, 'must be 4-64 letters, digits, - or _');
/** Links only to https addresses and e-mail: no javascript:, data:, or plain http. */
export const safeHref = z.string().max(2000).refine((h) => /^(https:\/\/|mailto:)[^\s<>"]+$/.test(h), 'must be an https or mailto address')
  .refine((h) => { if (h.startsWith('mailto:')) return true; try { return new URL(h).protocol === 'https:'; } catch { return false; } }, 'must be a valid address');

const Mark = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('bold') }),
  z.strictObject({ type: z.literal('italic') }),
  z.strictObject({ type: z.literal('link'), href: safeHref }),
  z.strictObject({ type: z.literal('claim'), claim_id: claimId }),
]);
export type Mark = z.infer<typeof Mark>;
const TextRun = z.strictObject({ type: z.literal('text'), text: safeText(20000), marks: z.array(Mark).max(4).optional() });
const FootnoteRef = z.strictObject({ type: z.literal('footnote_ref'), ref: blockId });
const Inline = z.discriminatedUnion('type', [TextRun, FootnoteRef]);
export type Inline = z.infer<typeof Inline>;
const Inlines = z.array(Inline).max(2000);

const Block = z.discriminatedUnion('type', [
  z.strictObject({ id: blockId, type: z.literal('heading'), level: z.number().int().min(1).max(3), text: Inlines }),
  z.strictObject({ id: blockId, type: z.literal('paragraph'), text: Inlines }),
  z.strictObject({ id: blockId, type: z.literal('list_item'), list: z.enum(['bullet', 'ordered']), text: Inlines }),
  z.strictObject({ id: blockId, type: z.literal('quote'), text: Inlines }),
  z.strictObject({ id: blockId, type: z.literal('table'), header_row: z.boolean(), rows: z.array(z.array(Inlines).min(1).max(20)).min(1).max(200) }),
  z.strictObject({ id: blockId, type: z.literal('media'), media_id: z.guid(),
    /** Alternative text is required (WCAG 1.1.1): a picture without it cannot be placed. */
    alt: safeText(1000).refine((a) => a.trim().length > 0, 'alternative text is required'), caption: safeText(2000).optional() }),
  z.strictObject({ id: blockId, type: z.literal('footnote'), text: Inlines }),
]);
export type Block = z.infer<typeof Block>;

export const DocumentSchema = z.strictObject({ type: z.literal('doc'), schema: z.literal(DOCUMENT_SCHEMA), blocks: z.array(Block).max(MAX_BLOCKS) })
  .superRefine((d, ctx) => {
    const ids = new Set<string>();
    d.blocks.forEach((b, i) => {
      if (ids.has(b.id)) ctx.addIssue({ code: 'custom', path: ['blocks', i, 'id'], message: 'is used by another block' });
      ids.add(b.id);
    });
    const notes = new Set(d.blocks.filter((b) => b.type === 'footnote').map((b) => b.id));
    for (const r of inlinesOf(d)) if (r.type === 'footnote_ref' && !notes.has(r.ref)) ctx.addIssue({ code: 'custom', path: ['blocks'], message: `footnote ${r.ref} does not exist` });
    if (d.blocks.filter((b) => b.type === 'media').length > MAX_MEDIA_PER_VERSION) ctx.addIssue({ code: 'custom', path: ['blocks'], message: `at most ${MAX_MEDIA_PER_VERSION} media` });
    if (JSON.stringify(d).length > MAX_DOCUMENT_CHARS) ctx.addIssue({ code: 'custom', path: ['blocks'], message: 'the document is too long' });
  });
export type ContentDocument = z.infer<typeof DocumentSchema>;

function* inlinesOf(d: { blocks: Block[] }): Generator<Inline> {
  for (const b of d.blocks) {
    if (b.type === 'media') continue;
    if (b.type === 'table') { for (const row of b.rows) for (const cell of row) yield* cell; continue; }
    yield* b.text;
  }
}

const inlineText = (xs: Inline[], notes: Map<string, number>) =>
  xs.map((x) => (x.type === 'text' ? x.text : `[${notes.get(x.ref) ?? '?'}]`)).join('');

/**
 * The plain-text rendering (versions.body): headings and paragraphs as lines,
 * list items with a bullet or number, quotes with a quotation mark, table
 * rows with cells separated by " | ", media by their alternative text, and
 * footnotes numbered at the end. Formatting marks are dropped; link targets
 * are kept after the linked text when they differ from it.
 */
export function renderPlain(d: ContentDocument): string {
  const notes = new Map<string, number>();
  d.blocks.filter((b) => b.type === 'footnote').forEach((b, i) => notes.set(b.id, i + 1));
  const withLinks = (xs: Inline[]) => xs.map((x) => {
    if (x.type !== 'text') return `[${notes.get(x.ref) ?? '?'}]`;
    const link = x.marks?.find((m) => m.type === 'link');
    return link && link.type === 'link' && link.href !== x.text ? `${x.text} (${link.href.replace(/^mailto:/, '')})` : x.text;
  }).join('');
  const out: string[] = [];
  let n = 0;
  for (const b of d.blocks) {
    if (b.type !== 'list_item' || b.list !== 'ordered') n = 0;
    switch (b.type) {
      case 'heading': case 'paragraph': out.push(withLinks(b.text)); break;
      case 'quote': out.push(`“${withLinks(b.text)}”`); break;
      case 'list_item': out.push(b.list === 'bullet' ? `• ${withLinks(b.text)}` : `${++n}. ${withLinks(b.text)}`); break;
      case 'table': for (const row of b.rows) out.push(row.map((c) => inlineText(c, notes)).join(' | ')); break;
      case 'media': out.push(b.caption ? `[${b.alt}] ${b.caption}` : `[${b.alt}]`); break;
      case 'footnote': break;
    }
  }
  const footnotes = d.blocks.filter((b) => b.type === 'footnote').map((b) => `[${notes.get(b.id)}] ${withLinks((b as { text: Inline[] }).text)}`);
  return [...out.filter((l) => l.trim().length > 0), ...footnotes].join('\n\n');
}

/** The claims the document marks (each must be linked to a source before review and approval). */
export function claimsOf(d: ContentDocument): { claim_id: string; text: string }[] {
  const out = new Map<string, string>();
  for (const x of inlinesOf(d)) {
    if (x.type !== 'text') continue;
    for (const m of x.marks ?? []) if (m.type === 'claim') out.set(m.claim_id, (out.get(m.claim_id) ?? '') + x.text);
  }
  return [...out].map(([claim_id, text]) => ({ claim_id, text })).sort((a, b) => a.claim_id.localeCompare(b.claim_id));
}

/** The media the document places, in order. */
export function mediaOf(d: ContentDocument): string[] {
  return d.blocks.flatMap((b) => (b.type === 'media' ? [b.media_id] : []));
}

/** The links the document carries (for platform previews and the style check). */
export function linksOf(d: ContentDocument): string[] {
  const out: string[] = [];
  for (const x of inlinesOf(d)) if (x.type === 'text') for (const m of x.marks ?? []) if (m.type === 'link') out.push(m.href);
  return out;
}

/** A document from plain text: one paragraph per blank-line-separated part (for versions written before M21). */
export function fromPlain(body: string): ContentDocument {
  const parts = clean(body).split(/\n{2,}/).map((p) => p.trim()).filter((p) => p.length > 0);
  return { type: 'doc', schema: DOCUMENT_SCHEMA, blocks: parts.map((text, i) => ({ id: `p${i + 1}`, type: 'paragraph' as const, text: [{ type: 'text' as const, text }] })) };
}

/** Text runs merged where their marks are equal, empty runs dropped: one canonical form, so equal documents hash equally. */
export function normalise(d: ContentDocument): ContentDocument {
  const runs = (xs: Inline[]): Inline[] => {
    const out: Inline[] = [];
    for (const x of xs) {
      if (x.type === 'text') {
        if (x.text.length === 0) continue;
        const marks = x.marks && x.marks.length > 0 ? [...x.marks].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : undefined;
        const prev = out[out.length - 1];
        if (prev && prev.type === 'text' && JSON.stringify(prev.marks ?? []) === JSON.stringify(marks ?? [])) { prev.text += x.text; continue; }
        out.push(marks ? { type: 'text', text: x.text, marks } : { type: 'text', text: x.text });
      } else out.push({ ...x });
    }
    return out;
  };
  return { type: 'doc', schema: DOCUMENT_SCHEMA, blocks: d.blocks.map((b): Block => {
    if (b.type === 'media') return b.caption ? { ...b } : { id: b.id, type: 'media', media_id: b.media_id, alt: b.alt };
    if (b.type === 'table') return { ...b, rows: b.rows.map((r) => r.map(runs)) };
    return { ...b, text: runs(b.text) } as Block;
  }) };
}

/** Parses and sanitises a document from a request; throws a ZodError the validation layer reports. */
export function parseDocument(input: unknown): ContentDocument {
  return normalise(DocumentSchema.parse(input));
}
