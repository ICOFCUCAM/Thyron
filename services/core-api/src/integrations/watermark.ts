import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';

/**
 * Watermarks on exported documents (M21; review items 196-198): the
 * person (or guest, share link or API key) a document was made for and
 * when, in the document itself, and a record of its hash
 * (compliance.export_watermarks) so a copy found later can be traced.
 */
export interface Watermark { recipientKind: 'person' | 'guest' | 'share_link' | 'api_key'; recipientId: string; recipientLabel: string; at: Date }

export function watermarkLine(w: Watermark): string {
  return `Prepared for ${w.recipientLabel} (${w.recipientKind}) at ${w.at.toISOString()} by THYRON. Do not forward without authorisation.`;
}

/** CSV: the watermark as a leading comment row (RFC 4180 readers treat it as one field). */
export function watermarkCsv(csv: string, w: Watermark): string {
  return `${csvField(`# ${watermarkLine(w)}`)}\r\n${csv}`;
}

export function watermarkJson<T extends Record<string, unknown>>(doc: T, w: Watermark): T & { watermark: Record<string, string> } {
  return { ...doc, watermark: { recipient_kind: w.recipientKind, recipient: w.recipientLabel, at: w.at.toISOString(), notice: watermarkLine(w) } };
}

export function csvField(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = v instanceof Date ? v.toISOString() : Array.isArray(v) ? v.join(';') : typeof v === 'object' ? JSON.stringify(v) : String(v);
  // A leading = + - @ would run as a formula in a spreadsheet: prefix it (CSV injection).
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(columns: string[], rows: Record<string, unknown>[]): string {
  return [columns.map(csvField).join(','), ...rows.map((r) => columns.map((c) => csvField(r[c])).join(','))].join('\r\n') + '\r\n';
}

export async function recordWatermark(c: PoolClient, a: { tenantId: string; workspaceId: string | null; w: Watermark; objectType: string; objectId: string | null;
  format: 'csv' | 'json' | 'stix' | 'ics' | 'html' | 'text' | 'binary'; content: string | Buffer }): Promise<string> {
  const sha256 = createHash('sha256').update(a.content).digest('hex');
  await c.query(`INSERT INTO compliance.export_watermarks (tenant_id, workspace_id, recipient_kind, recipient_id, object_type, object_id, format, sha256)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [a.tenantId, a.workspaceId, a.w.recipientKind, a.w.recipientId, a.objectType, a.objectId, a.format, sha256]);
  return sha256;
}
