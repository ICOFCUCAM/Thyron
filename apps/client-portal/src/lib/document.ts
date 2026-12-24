import type { components } from '@thyron/web-core';

/**
 * A version's structured document (M21), as the API validates it
 * (services/core-api/src/studio/document.ts): blocks of inline runs, never
 * HTML. The portal renders it with React elements only; links are https or
 * mailto (the server refuses any other).
 */
export type Mark = { type: 'bold' } | { type: 'italic' } | { type: 'link'; href: string } | { type: 'claim'; claim_id: string };
export type DocInline = { type: 'text'; text: string; marks?: Mark[] } | { type: 'footnote_ref'; ref: string };
export type DocBlock =
  | { id: string; type: 'heading'; level: 1 | 2 | 3; text: DocInline[] }
  | { id: string; type: 'paragraph' | 'quote' | 'footnote'; text: DocInline[] }
  | { id: string; type: 'list_item'; list: 'bullet' | 'ordered'; text: DocInline[] }
  | { id: string; type: 'table'; header_row: boolean; rows: DocInline[][][] }
  | { id: string; type: 'media'; media_id: string; alt: string; caption?: string };
export interface ContentDocument { type: 'doc'; schema: 1; blocks: DocBlock[] }

/** The contract types the document as a JSON object: this is its shape. */
export function asDocument(d: components['schemas']['ContentDocument'] | null | undefined): ContentDocument | null {
  if (!d || d.type !== 'doc' || !Array.isArray(d.blocks)) return null;
  return d as unknown as ContentDocument;
}
export const toContract = (d: ContentDocument) => d as unknown as components['schemas']['ContentDocument'];

export const inlinePlain = (xs: DocInline[]) => xs.map((x) => (x.type === 'text' ? x.text : '')).join('');

/** The document as lines of plain text, one per block (for the comparison of versions). */
export function documentLines(d: ContentDocument): string[] {
  // Footnotes by their number in the text (their ids are internal), as the formatted view shows them.
  const notes = new Map(d.blocks.filter((b) => b.type === 'footnote').map((b, i) => [b.id, i + 1]));
  return d.blocks.map((b) => {
    switch (b.type) {
      case 'heading': return `${'#'.repeat(b.level)} ${inlinePlain(b.text)}`;
      case 'list_item': return `${b.list === 'ordered' ? '1.' : '•'} ${inlinePlain(b.text)}`;
      case 'quote': return `> ${inlinePlain(b.text)}`;
      case 'footnote': return `[${notes.get(b.id) ?? ''}] ${inlinePlain(b.text)}`;
      case 'table': return b.rows.map((r) => r.map(inlinePlain).join(' | ')).join('\n');
      case 'media': return `[${b.alt}]`;
      default: return inlinePlain(b.text);
    }
  });
}

/** A link the portal opens: https or mailto only (the server checks it too). */
export const safeLink = (href: string) => /^(https:\/\/|mailto:)[^\s<>"]+$/.test(href);
