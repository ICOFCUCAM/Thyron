/**
 * The enrichment of observations (M21 workstream A; specification 19 §3.2;
 * migration 0043): pure functions, so every rule is unit-tested.
 *
 *  - words and terms: an observation's words, and its most telling ones (the
 *    clusters' explanations). Stop words are dropped only for the languages
 *    listed here, by the observation's own language; no language is assumed;
 *  - the 64-bit SimHash of its words, for near-duplicate detection (always
 *    allowed: it compares texts, not people);
 *  - entities by deterministic rules, where no AI provider is configured or
 *    permitted: places from the gazetteer (the countries THYRON knows and the
 *    tenant's national jurisdictions), organisations by their form (Ministry
 *    of ..., ... Authority), and people only where a title introduces them.
 *    A person is kept as a name only (minimised) and always flagged as
 *    personal data;
 *  - a source's credibility score with its reasons.
 */

/** Stop words of the languages THYRON's catalogues ship (en, fr, ar), plus common ones; other languages keep every word. */
const STOP: Record<string, ReadonlySet<string>> = {
  en: new Set('the a an and or but of to in on at for from by with about as is are was were be been being it its this that these those there their they them he she his her we our you your not no yes has have had do does did will would can could should may might than then so such into over after before under again said says say also more most very just only new'.split(' ')),
  fr: new Set('le la les un une des et ou mais de du au aux en dans sur pour par avec sans est sont était être été il elle ils elles nous vous leur leurs ce cet cette ces qui que quoi dont où ne pas plus très aussi a ont été selon dit'.split(' ')),
  ar: new Set('في من على إلى عن مع هذا هذه ذلك التي الذي الذين و أو ثم قد لا لم لن ما كان كانت هو هي هم نحن أن إن'.split(' ')),
};

/** The primary subtag of a BCP 47 tag, lower case, or null. */
export function primaryLanguage(tag: string | null | undefined): string | null {
  const m = /^([A-Za-z]{2,3})(?:-|$)/.exec(tag ?? '');
  return m ? m[1]!.toLowerCase() : null;
}

/** The words of a text: letters and digits of any script, lower case, at least two characters. */
export function words(text: string): string[] {
  return (text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’-]*/gu) ?? [])
    .map((w) => w.replace(/['’-]+$/u, '')).filter((w) => [...w].length >= 2);
}

/** The text's most frequent words that are not stop words of its language (ties in order of first use), at most `max`. */
export function terms(text: string, language: string | null, max = 12): string[] {
  const stop = STOP[primaryLanguage(language) ?? ''] ?? new Set<string>();
  const counts = new Map<string, number>();
  for (const w of words(text)) {
    if (stop.has(w) || [...w].length < 3 || /^\p{N}+$/u.test(w)) continue;
    counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([w]) => w);
}

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK = (1n << 64n) - 1n;
function fnv1a64(s: string): bigint {
  let h = FNV_OFFSET;
  for (const b of Buffer.from(s, 'utf8')) h = ((h ^ BigInt(b)) * FNV_PRIME) & MASK;
  return h;
}

/** The 64-bit SimHash of the text's words (and word pairs), as a signed 64-bit integer for PostgreSQL's bigint. */
export function simhash(text: string): bigint {
  const ws = words(text);
  const features = [...ws, ...ws.slice(1).map((w, i) => `${ws[i]} ${w}`)];
  if (features.length === 0) return 0n;
  const v = new Array<number>(64).fill(0);
  for (const f of features) {
    const h = fnv1a64(f);
    for (let i = 0; i < 64; i++) v[i]! += (h >> BigInt(i)) & 1n ? 1 : -1;
  }
  let out = 0n;
  for (let i = 0; i < 64; i++) if (v[i]! > 0) out |= 1n << BigInt(i);
  return BigInt.asIntN(64, out);
}

/** How many bits two SimHashes differ by (0 = the same words). */
export function hamming(a: bigint, b: bigint): number {
  let x = BigInt.asUintN(64, a ^ b);
  let n = 0;
  while (x) { x &= x - 1n; n++; }
  return n;
}

/** Near duplicates: at most 3 bits apart (of 64), the usual SimHash threshold for short texts. */
export const NEAR_DUPLICATE_BITS = 3;

/** The share of terms two sets have in common (Jaccard). */
export function similarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const sa = new Set(a);
  const sb = new Set(b);
  let both = 0;
  for (const t of sa) if (sb.has(t)) both++;
  return both / (sa.size + sb.size - both);
}

/** Two observations tell the same story when a third of their terms are shared, and at least two. */
export const CLUSTER_SIMILARITY = 0.3;
export function sameNarrative(a: readonly string[], b: readonly string[]): boolean {
  const shared = a.filter((t) => b.includes(t)).length;
  return shared >= 2 && similarity(a, b) >= CLUSTER_SIMILARITY;
}

/** A cluster's explanation: the terms its observations share most, at most ten. */
export function sharedTerms(lists: readonly (readonly string[])[], max = 10): string[] {
  const counts = new Map<string, number>();
  for (const l of lists) for (const t of new Set(l)) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts.entries()].filter(([, n]) => n >= Math.min(2, lists.length)).sort((a, b) => b[1] - a[1]).slice(0, max).map(([t]) => t);
}

/** A proposed cluster's label: its three leading shared terms. The analyst renames it. */
export function clusterLabel(shared: readonly string[]): string {
  return (shared.slice(0, 3).join(' · ') || 'unnamed narrative').slice(0, 200);
}

// ---------------------------------------------------------------- entities by rules
export interface Place { name: string; country_code: string; jurisdiction_code: string | null }
export interface Entity { entity_type: 'person' | 'organisation' | 'place'; value: string; country_code: string | null; jurisdiction_code: string | null;
  personal_data: boolean }

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const CAP = "\\p{Lu}[\\p{L}\\p{M}'’-]+";
/** Organisations by their form: "Ministry of Water", "Electoral Commission", "Ministère de la Santé". */
const ORG_BEFORE = ['Ministry', 'Department', 'Office', 'Bureau', 'Agency', 'Commission', 'Council', 'Authority', 'Bank', 'University', 'Ministère', 'Ministere',
  'Agence', 'Conseil', 'Commission', 'Banque', 'Université', 'Office'];
const ORG_AFTER = ['Ministry', 'Authority', 'Commission', 'Council', 'Agency', 'Police', 'Service', 'Bank', 'University', 'Party', 'Corporation', 'Company',
  'Association', 'Union', 'Foundation', 'Institute', 'Ltd', 'Limited', 'Inc', 'PLC', 'SA', 'SARL', 'NGO'];
/** Titles that introduce a person. Nothing else makes a word a person's name. */
const TITLES = ['Mr', 'Mrs', 'Ms', 'Miss', 'Dr', 'Prof', 'Professor', 'Hon', 'Honourable', 'President', 'Minister', 'Senator', 'Governor', 'Mayor', 'Judge',
  'Rev', 'Sir', 'Dame', 'Mme', 'Mlle', 'Docteur', 'Président', 'Ministre'];
/** Titles that are also ordinary letters: only with their full stop ("M. Dupont"). */
const DOTTED_TITLES = ['M', 'Me'];

function addUnique(out: Entity[], e: Entity) {
  const v = e.value.trim().replace(/\s+/g, ' ').slice(0, 200);
  if (!v || out.some((x) => x.entity_type === e.entity_type && x.value.toLowerCase() === v.toLowerCase())) return;
  out.push({ ...e, value: v });
}

/**
 * Entities by rules. Places come from the gazetteer only (whole words, any
 * case); organisations by their form; people only after a title, kept as
 * their name without the title and flagged as personal data.
 */
export function extractByRules(text: string, gazetteer: readonly Place[]): Entity[] {
  const out: Entity[] = [];
  const t = text.normalize('NFKC');
  // Longer names first, so "South Testland" is not also "Testland".
  const taken: [number, number][] = [];
  for (const p of [...gazetteer].sort((a, b) => b.name.length - a.name.length)) {
    if (p.name.trim().length < 3) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(p.name.trim())}(?![\\p{L}\\p{N}])`, 'giu');
    for (const m of t.matchAll(re)) {
      const s = m.index!;
      const e = s + m[0].length;
      if (taken.some(([a, b]) => s < b && e > a)) continue;
      taken.push([s, e]);
      addUnique(out, { entity_type: 'place', value: p.name.trim(), country_code: p.country_code, jurisdiction_code: p.jurisdiction_code, personal_data: false });
    }
  }
  const before = new RegExp(`\\b(?:${ORG_BEFORE.join('|')})(?:\\s+(?:of|for|on|de|du|des|de la|de l’|de l'|d’|d'|pour)\\s+(?:the\\s+|la\\s+|l’|l')?${CAP}(?:\\s+(?:and|et|&)\\s+${CAP}|\\s+${CAP}){0,4})`, 'gu');
  for (const m of t.matchAll(before)) addUnique(out, { entity_type: 'organisation', value: m[0], country_code: null, jurisdiction_code: null, personal_data: false });
  const after = new RegExp(`(?:${CAP}\\s+){1,4}(?:${ORG_AFTER.join('|')})\\b`, 'gu');
  for (const m of t.matchAll(after)) {
    const v = m[0].replace(/^(?:The|Le|La|Les)\s+/u, '');
    if (out.some((x) => x.entity_type === 'organisation' && x.value.includes(v))) continue;
    addUnique(out, { entity_type: 'organisation', value: v, country_code: null, jurisdiction_code: null, personal_data: false });
  }
  const person = new RegExp(`(?<![\\p{L}])(?:(?:${TITLES.map(escapeRe).join('|')})\\.?|(?:${DOTTED_TITLES.join('|')})\\.)\\s+((?:${CAP})(?:\\s+${CAP}){0,2})`, 'gu');
  for (const m of t.matchAll(person)) {
    const name = m[1]!;
    if (out.some((x) => x.entity_type !== 'person' && x.value.toLowerCase() === name.toLowerCase())) continue;
    addUnique(out, { entity_type: 'person', value: name, country_code: null, jurisdiction_code: null, personal_data: true });
  }
  return out.slice(0, 50);
}

/**
 * Entities proposed by an AI provider, checked: a place keeps a country code
 * only when the gazetteer knows the place, and every person is personal data.
 */
export function checkProposedEntities(proposed: readonly { type: string; value: string }[], gazetteer: readonly Place[], text: string): Entity[] {
  const out: Entity[] = [];
  const haystack = text.normalize('NFKC').toLowerCase();
  for (const p of proposed) {
    if (!['person', 'organisation', 'place'].includes(p.type) || typeof p.value !== 'string') continue;
    // A model's answer is kept only where it is written in the text: nothing inferred, nothing invented.
    if (!p.value.trim() || !haystack.includes(p.value.trim().normalize('NFKC').toLowerCase())) continue;
    if (p.type === 'place') {
      const g = gazetteer.find((x) => x.name.toLowerCase() === p.value.trim().toLowerCase());
      addUnique(out, { entity_type: 'place', value: p.value, country_code: g?.country_code ?? null, jurisdiction_code: g?.jurisdiction_code ?? null, personal_data: false });
    } else {
      addUnique(out, { entity_type: p.type as Entity['entity_type'], value: p.value, country_code: null, jurisdiction_code: null, personal_data: p.type === 'person' });
    }
  }
  return out.slice(0, 50);
}

// ---------------------------------------------------------------- credibility
export interface CredibilityInput {
  /** The source's reliability on the admiralty scale (A-F), or null. */
  reliability: string | null;
  /** Observations of the last 90 days, those that were near duplicates of another source's, and the mean credibility given to them (1 best, 6 worst). */
  observations: number;
  duplicatesOfOthers: number;
  meanCredibility: number | null;
  /** Alerts raised on its observations that analysts dismissed as false positives. */
  falsePositives: number;
}
export interface CredibilityReason { code: string; value: string | number | null; effect: number }

const BASE: Record<string, number> = { A: 90, B: 75, C: 60, D: 45, E: 30, F: 50 };

/**
 * A score of 0-100 with its reasons, each with its effect: the reliability
 * grade gives the base; content copied from other sources, the credibility
 * analysts and collectors gave its items, and false positives move it.
 */
export function credibilityScore(i: CredibilityInput): { score: number; reasons: CredibilityReason[] } {
  const reasons: CredibilityReason[] = [];
  const base = i.reliability && BASE[i.reliability] !== undefined ? BASE[i.reliability]! : 50;
  reasons.push({ code: 'reliability', value: i.reliability, effect: base });
  let score = base;
  if (i.observations >= 5) {
    const share = i.duplicatesOfOthers / i.observations;
    const effect = -Math.round(Math.min(20, share * 40));
    if (effect !== 0) { reasons.push({ code: 'copied_content', value: Math.round(share * 100), effect }); score += effect; }
  } else {
    reasons.push({ code: 'little_history', value: i.observations, effect: 0 });
  }
  if (i.meanCredibility !== null) {
    const effect = Math.round((3.5 - i.meanCredibility) * 4);
    if (effect !== 0) { reasons.push({ code: 'item_credibility', value: Math.round(i.meanCredibility * 10) / 10, effect }); score += effect; }
  }
  if (i.falsePositives > 0) {
    const effect = -Math.min(15, i.falsePositives * 3);
    reasons.push({ code: 'false_positives', value: i.falsePositives, effect });
    score += effect;
  }
  return { score: Math.max(0, Math.min(100, Math.round(score))), reasons };
}
