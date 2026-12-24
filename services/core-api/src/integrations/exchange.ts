/**
 * Import of threat indicators from CSV, JSON and STIX 2.1 (M21; review
 * item 195). Parsing is pure and bounded; what is imported goes through
 * the same database rules as an indicator an analyst adds by hand.
 */
import { INDICATOR_TYPES } from '../intelligence/threat.controller';

export { INDICATOR_TYPES };
export type IndicatorType = (typeof INDICATOR_TYPES)[number];
export interface ImportedIndicator { indicator_type: IndicatorType; value: string; confidence: number; description: string | null }
export interface ImportResult { indicators: ImportedIndicator[]; rejected: { row: number; reason: string }[] }

export const MAX_IMPORT_ROWS = 2000;

/** RFC 4180 CSV, with a header row. Rows starting with "#" (a watermark) are skipped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = []; let field = ''; let quoted = false; let i = 0;
  const s = text.replace(/^\uFEFF/, '');
  while (i < s.length) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { field += '"'; i += 2; continue; }
      if (ch === '"') { quoted = false; i++; continue; }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === '') { quoted = true; i++; continue; }
    if (ch === ',') { row.push(field); field = ''; i++; continue; }
    if (ch === '\r' || ch === '\n') {
      row.push(field); field = '';
      if (!(row.length === 1 && row[0] === '')) rows.push(row);
      row = [];
      i += ch === '\r' && s[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += ch; i++;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  if (quoted) throw new Error('an unterminated quoted field');
  return rows.filter((r) => !(r[0] ?? '').startsWith('#') && !(r[0] ?? '').startsWith("'#"));
}

function check(raw: Record<string, unknown>, row: number, out: ImportResult) {
  const type = String(raw.indicator_type ?? '').trim();
  const value = String(raw.value ?? '').trim();
  const confidence = raw.confidence === undefined || raw.confidence === '' ? 50 : Number(raw.confidence);
  const description = raw.description === undefined || raw.description === null || String(raw.description).trim() === '' ? null : String(raw.description).trim();
  if (!(INDICATOR_TYPES as readonly string[]).includes(type)) return out.rejected.push({ row, reason: 'unknown indicator_type' });
  if (value.length < 1 || value.length > 500) return out.rejected.push({ row, reason: 'value must be 1-500 characters' });
  if (!Number.isInteger(confidence) || confidence < 0 || confidence > 100) return out.rejected.push({ row, reason: 'confidence must be 0-100' });
  if (description !== null && description.length > 2000) return out.rejected.push({ row, reason: 'description longer than 2000 characters' });
  out.indicators.push({ indicator_type: type as IndicatorType, value, confidence, description });
}

export function indicatorsFromCsv(text: string): ImportResult {
  const rows = parseCsv(text);
  const out: ImportResult = { indicators: [], rejected: [] };
  if (rows.length === 0) return out;
  const header = rows[0]!.map((h) => h.trim().toLowerCase());
  if (!header.includes('indicator_type') || !header.includes('value')) throw new Error('the header names indicator_type and value');
  if (rows.length - 1 > MAX_IMPORT_ROWS) throw new Error(`at most ${MAX_IMPORT_ROWS} rows`);
  rows.slice(1).forEach((r, n) => check(Object.fromEntries(header.map((h, k) => [h, r[k]])), n + 2, out));
  return out;
}

export function indicatorsFromJson(doc: unknown): ImportResult {
  const list = Array.isArray(doc) ? doc : (doc as { indicators?: unknown })?.indicators;
  if (!Array.isArray(list)) throw new Error('a list of indicators, or {"indicators": [...]}');
  if (list.length > MAX_IMPORT_ROWS) throw new Error(`at most ${MAX_IMPORT_ROWS} rows`);
  const out: ImportResult = { indicators: [], rejected: [] };
  list.forEach((x, n) => (x && typeof x === 'object' ? check(x as Record<string, unknown>, n + 1, out) : out.rejected.push({ row: n + 1, reason: 'not an object' })));
  return out;
}

const SIMPLE_PATTERN = /^\[(domain-name|url|ipv4-addr|ipv6-addr):value\s*=\s*'((?:[^'\\]|\\.)*)'\]$/;

/** STIX 2.1 bundles: indicator objects with a simple equality pattern; anything else is reported, not guessed. */
export function indicatorsFromStix(doc: unknown): ImportResult {
  const b = doc as { type?: string; objects?: unknown[] };
  if (!b || b.type !== 'bundle' || !Array.isArray(b.objects)) throw new Error('a STIX 2.1 bundle');
  const objs = b.objects.filter((o) => (o as { type?: string })?.type === 'indicator') as Record<string, unknown>[];
  if (objs.length > MAX_IMPORT_ROWS) throw new Error(`at most ${MAX_IMPORT_ROWS} indicators`);
  const out: ImportResult = { indicators: [], rejected: [] };
  objs.forEach((o, n) => {
    if (o.spec_version !== '2.1' || o.pattern_type !== 'stix' || typeof o.pattern !== 'string') return out.rejected.push({ row: n + 1, reason: 'not a STIX 2.1 pattern' });
    const m = SIMPLE_PATTERN.exec(o.pattern.trim());
    if (!m) return out.rejected.push({ row: n + 1, reason: 'only single-value equality patterns are imported' });
    const value = m[2]!.replace(/\\(.)/g, '$1');
    const labels = Array.isArray(o.labels) ? o.labels.map(String) : [];
    const labelled = labels.find((l) => (INDICATOR_TYPES as readonly string[]).includes(l));
    const type = labelled ?? (m[1] === 'domain-name' ? 'phishing_domain' : m[1] === 'url' ? 'malicious_url' : 'cyber');
    const confidence = typeof o.confidence === 'number' ? o.confidence : 50;
    check({ indicator_type: type, value, confidence, description: typeof o.description === 'string' ? o.description : null }, n + 1, out);
  });
  return out;
}
