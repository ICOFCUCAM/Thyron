import type { CollectorType } from './types';

/**
 * One collected item as THYRON keeps it: a canonical JSON document (format
 * `thyron.collected/1`, keys sorted, UTF-8) written to the evidence store.
 * Its SHA-256 is the observation's content hash, so the same item collected
 * again is recognised whatever the markup or feed order around it. The
 * collector keeps the item's own text and its provenance (where and when
 * it was published, where it was fetched); it drops scripts, styles,
 * navigation and tracking. The text is data: nothing in it is ever
 * interpreted as an instruction (I-014).
 */
export interface CollectedDocument {
  collector: CollectorType;
  /** The registry entry's endpoint the item was collected from. */
  sourceUrl: string;
  /** The item's own address, if it has one. */
  itemUrl: string | null;
  /** The publisher's identifier (feed guid or id, platform post id). */
  itemId: string | null;
  title: string | null;
  publishedAt: string | null;
  language: string | null;
  text: string;
  /** Platform API items only: whether the author is a person (personal data) or an organisation. */
  authorKind?: 'person' | 'organisation' | null;
}

export const DOCUMENT_FORMAT = 'thyron.collected/1';
const MAX_TEXT = 200_000;

function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]));
  return v;
}

export function canonicalBytes(d: CollectedDocument): Buffer {
  return Buffer.from(JSON.stringify(sorted({
    format: DOCUMENT_FORMAT, collector: d.collector, source_url: d.sourceUrl, item_url: d.itemUrl, item_id: d.itemId, title: d.title,
    published_at: d.publishedAt, language: d.language, text: d.text.slice(0, MAX_TEXT), author_kind: d.authorKind ?? null,
  })), 'utf8');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Visible text of an HTML fragment: no scripts, styles or comments; tags removed; entities decoded; whitespace collapsed. */
export function htmlToText(html: string): string {
  return decodeEntities(html
    .replace(/\s+/g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|iframe|object)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/?(br|p|div|li|tr|h[1-6]|section|article|header|footer|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' '))
    .replace(/[ \t\f\v\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{2,}/g, '\n').trim();
}

export function normalise(s: string): string {
  return s.normalize('NFKC').toLocaleLowerCase('und').replace(/\s+/g, ' ').trim();
}

/** The query of a collection task (the closed vocabulary of migration 0020). */
export interface TaskQuery { topics?: string[]; keywords?: string[]; subjects?: string[]; languages?: string[]; regions?: string[]; term_ids?: string[] }

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a document is within a task's query: one of its topics, keywords
 * or subjects appears as a whole word or phrase (any letters, any script,
 * case and width folded), and, if the task names languages, the document's
 * language is one of them (by primary subtag) or unknown. Regions are not
 * matched against content: a source serves the regions of its national
 * environment. A document that matches no task is not kept (data minimisation).
 */
export function matchesQuery(d: CollectedDocument, q: TaskQuery): boolean {
  const terms = [...(q.topics ?? []), ...(q.keywords ?? []), ...(q.subjects ?? [])].map(normalise).filter((t) => t.length > 0);
  if (terms.length === 0) return false;
  if (q.languages && q.languages.length > 0 && d.language) {
    const primary = d.language.toLowerCase().split('-')[0];
    if (!q.languages.some((l) => l.toLowerCase().split('-')[0] === primary)) return false;
  }
  const hay = normalise(`${d.title ?? ''}\n${d.text}`);
  return terms.some((t) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(t)}(?![\\p{L}\\p{N}])`, 'u').test(hay));
}

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/u;
const EMAIL_G = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu;
// Nine or more digits in a phone-like run (with spaces, dots, dashes or brackets), or a long identifier number.
const PHONE_G = /(?<![\p{N}])\+?\(?\p{N}[\p{N} ().-]{7,}\p{N}(?![\p{N}])/gu;
const digits = (s: string) => s.replace(/[^\p{N}]/gu, '').length;

/**
 * A conservative flag for personal data in a document (specification 19 §2:
 * contains_personal_data): an e-mail address, a phone or identity number,
 * or a platform post by a person. Names are not detected; a task that
 * targets individuals flags every observation anyway (migration 0020).
 */
export function containsPersonalData(d: CollectedDocument): boolean {
  if (d.authorKind === 'person') return true;
  const s = `${d.title ?? ''}\n${d.text}`;
  if (EMAIL.test(s)) return true;
  for (const m of s.matchAll(PHONE_G)) if (digits(m[0]) >= 9) return true;
  return false;
}

/** The observation's summary: the title (or the start of the text), at most 300 characters, with e-mail addresses and phone numbers removed. */
export function summaryOf(d: CollectedDocument): string | null {
  const base = (d.title && d.title.trim()) || d.text.slice(0, 300);
  const redacted = base.replace(EMAIL_G, '[e-mail]').replace(PHONE_G, (m) => (digits(m) >= 9 ? '[number]' : m)).replace(/\s+/g, ' ').trim();
  if (!redacted) return null;
  return redacted.length > 300 ? `${redacted.slice(0, 299)}…` : redacted;
}
