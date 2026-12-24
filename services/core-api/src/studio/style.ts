import { z } from 'zod';
import type { ContentDocument, Inline } from './document';

/**
 * The institution's style guide and the deterministic style and readability
 * check (M21; specification 03 §5.3). The rules are the institution's own:
 * nothing is assumed for a language or a country. The check runs first and
 * always, with no AI; AI suggestions are a separate, optional step through
 * the AI gateway (task type editorial_check) where the tenant has AI
 * configured.
 *
 * Readability is measured with LIX (words per sentence plus the share of
 * words longer than six letters, in per cent), which needs no
 * language-specific syllable rules; the institution sets the limit it wants
 * per language, if any.
 */
const term = z.string().trim().min(1).max(200);
export const StyleRules = z.strictObject({
  max_sentence_words: z.number().int().min(5).max(200).optional(),
  max_paragraph_words: z.number().int().min(10).max(2000).optional(),
  max_heading_chars: z.number().int().min(10).max(500).optional(),
  /** Readability limit per language tag (LIX): a language not listed is not checked. */
  max_lix: z.record(z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/), z.number().min(10).max(100)).optional(),
  /** Words and phrases the institution does not use, with what to use instead. */
  avoid: z.array(z.strictObject({ term, instead: term.optional(), reason: z.string().trim().min(1).max(500).optional(),
    severity: z.enum(['error', 'warning']).default('warning') })).max(500).optional(),
  /** Phrases that must appear (a sign-off, a contact line), per language tag. */
  require: z.record(z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/), z.array(term).max(20)).optional(),
});
export type StyleRules = z.infer<typeof StyleRules>;

export interface StyleIssue {
  rule: 'sentence_length' | 'paragraph_length' | 'heading_length' | 'readability' | 'avoid' | 'require' | 'link_text' | 'empty_block';
  severity: 'error' | 'warning';
  block_id: string | null;
  /** Character offsets in the block's text, when the issue is in a span. */
  start?: number;
  end?: number;
  /** The text the issue is about, and what the guide suggests instead. */
  quote?: string;
  instead?: string;
  detail: string;
}
export interface StyleResult {
  issues: StyleIssue[];
  metrics: { words: number; sentences: number; words_per_sentence: number; long_word_share: number; lix: number };
  errors: number;
  warnings: number;
}

const plain = (xs: Inline[]) => xs.map((x) => (x.type === 'text' ? x.text : '')).join('');
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
const SENTENCE_END = /[.!?。؟！？]+(?=\s|$)/u;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function sentences(text: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  let rest = text;
  let offset = 0;
  while (rest.length > 0) {
    const m = SENTENCE_END.exec(rest);
    const end = m ? m.index + m[0].length : rest.length;
    const s = rest.slice(0, end);
    if (s.trim().length > 0) out.push({ text: s, start: offset + (s.length - s.trimStart().length) });
    rest = rest.slice(end);
    offset += end;
  }
  return out;
}

/** Runs the institution's rules over a document; deterministic, no network, no AI. */
export function checkStyle(d: ContentDocument, language: string, rules: StyleRules): StyleResult {
  const issues: StyleIssue[] = [];
  let words = 0; let long = 0; let sents = 0;
  type TB = { id: string; type: string; text: string; runs: Inline[] };
  const textBlocks: TB[] = d.blocks.flatMap((b): TB[] => (b.type === 'media' ? [] : b.type === 'table'
    ? [{ id: b.id, type: b.type, text: b.rows.map((r) => r.map(plain).join(' ')).join('\n'), runs: [] }]
    : [{ id: b.id, type: b.type, text: plain(b.text), runs: b.text }]));
  for (const b of textBlocks) {
    const ws = b.text.match(WORD) ?? [];
    if (ws.length === 0 && b.type !== 'table') {
      issues.push({ rule: 'empty_block', severity: 'warning', block_id: b.id, detail: 'The block has no text' });
      continue;
    }
    words += ws.length;
    long += ws.filter((w) => [...w].length > 6).length;
    const ss = b.type === 'heading' ? [{ text: b.text, start: 0 }] : sentences(b.text);
    sents += Math.max(1, ss.length);
    if (b.type === 'heading' && rules.max_heading_chars !== undefined && [...b.text].length > rules.max_heading_chars) {
      issues.push({ rule: 'heading_length', severity: 'warning', block_id: b.id, detail: `${[...b.text].length} characters; the guide allows ${rules.max_heading_chars}` });
    }
    if (b.type !== 'heading' && rules.max_sentence_words !== undefined) {
      for (const s of ss) {
        const n = (s.text.match(WORD) ?? []).length;
        if (n > rules.max_sentence_words) issues.push({ rule: 'sentence_length', severity: 'warning', block_id: b.id, start: s.start, end: s.start + s.text.trim().length,
          quote: s.text.trim().slice(0, 200), detail: `${n} words; the guide allows ${rules.max_sentence_words}` });
      }
    }
    if ((b.type === 'paragraph' || b.type === 'quote') && rules.max_paragraph_words !== undefined && ws.length > rules.max_paragraph_words) {
      issues.push({ rule: 'paragraph_length', severity: 'warning', block_id: b.id, detail: `${ws.length} words; the guide allows ${rules.max_paragraph_words}` });
    }
    for (const a of rules.avoid ?? []) {
      const re = new RegExp(`(?<![\\p{L}\\p{N}])${escape(a.term)}(?![\\p{L}\\p{N}])`, 'giu');
      for (const m of b.text.matchAll(re)) {
        issues.push({ rule: 'avoid', severity: a.severity, block_id: b.id, start: m.index, end: m.index + m[0].length, quote: m[0],
          ...(a.instead ? { instead: a.instead } : {}), detail: a.reason ?? `The guide avoids "${a.term}"` });
      }
    }
    // A link's text says where it goes: not "click here" or the bare address.
    let at = 0;
    for (const r of b.runs) {
      if (r.type !== 'text') continue;
      const link = r.marks?.find((m) => m.type === 'link');
      if (link && (r.text.trim().length < 2 || /^(https?:\/\/|www\.)/i.test(r.text.trim()))) {
        issues.push({ rule: 'link_text', severity: 'warning', block_id: b.id, start: at, end: at + r.text.length, quote: r.text, detail: 'Link text should say where the link goes' });
      }
      at += r.text.length;
    }
  }
  const all = textBlocks.map((b) => b.text).join('\n');
  for (const phrase of rules.require?.[language] ?? []) {
    if (!all.toLocaleLowerCase(language).includes(phrase.toLocaleLowerCase(language))) {
      issues.push({ rule: 'require', severity: 'error', block_id: null, quote: phrase, detail: `The guide requires "${phrase}"` });
    }
  }
  const wps = sents === 0 ? 0 : words / sents;
  const share = words === 0 ? 0 : (100 * long) / words;
  const lix = Math.round((wps + share) * 10) / 10;
  const limit = rules.max_lix?.[language];
  if (limit !== undefined && words > 0 && lix > limit) {
    issues.push({ rule: 'readability', severity: 'warning', block_id: null, detail: `Readability index (LIX) ${lix}; the guide allows ${limit} for ${language}` });
  }
  const errors = issues.filter((i) => i.severity === 'error').length;
  return { issues, errors, warnings: issues.length - errors,
    metrics: { words, sentences: sents, words_per_sentence: Math.round(wps * 10) / 10, long_word_share: Math.round(share * 10) / 10, lix } };
}
