import type { PoolClient } from 'pg';
import { csvField, toCsv } from '../integrations/watermark';

/**
 * Compliance reports one click away (M22, review item 210): data subject
 * requests, retention and legal holds, as CSV (machine-readable column
 * names) or as a printable page on the M20 brand (ink and aurum, the
 * wordmark, print styles, no script, no external reference), in the
 * reader's language and direction. Read in the reader's own context, so
 * row-level security decides what is in them; the subject's pseudonymous
 * reference and the identity documents are never included.
 */
export const REPORT_CODES = ['data_subject_requests', 'retention', 'legal_holds'] as const;
export type ReportCode = typeof REPORT_CODES[number];
export const REPORT_LANGUAGES = ['en', 'fr', 'ar'] as const;
export type ReportLanguage = typeof REPORT_LANGUAGES[number];

interface ReportSpec { columns: string[]; sql: string }

const SPECS: Record<ReportCode, ReportSpec> = {
  data_subject_requests: {
    columns: ['id', 'request_type', 'status', 'received_at', 'due_at', 'overdue', 'identity_verified', 'completed_at', 'extension_reason', 'refusal_reason'],
    sql: `SELECT d.id, d.request_type, d.status, d.received_at, d.due_at, (d.status NOT IN ('completed', 'refused') AND now() > d.due_at) AS overdue,
                 d.identity_verified, d.completed_at, d.extension_reason, d.refusal_reason
            FROM compliance.data_subject_requests d ORDER BY d.received_at DESC LIMIT 10000`,
  },
  retention: {
    columns: ['data_class', 'retention_days', 'action', 'legal_basis', 'effective_from', 'in_force'],
    sql: `SELECT r.data_class, r.retention_days, r.action, r.legal_basis, to_char(r.effective_from, 'YYYY-MM-DD') AS effective_from,
                 (NOT EXISTS (SELECT 1 FROM compliance.retention_policies n WHERE n.tenant_id = r.tenant_id AND n.data_class = r.data_class
                                 AND n.effective_from > r.effective_from AND n.effective_from <= current_date) AND r.effective_from <= current_date) AS in_force
            FROM compliance.retention_policies r ORDER BY r.data_class, r.effective_from DESC LIMIT 10000`,
  },
  legal_holds: {
    columns: ['id', 'held', 'reason', 'placed_at', 'released_at', 'release_reason'],
    sql: `SELECT h.id, (SELECT string_agg(k, ';' ORDER BY k) FROM jsonb_object_keys(h.scope) k) AS held, h.reason, h.placed_at, h.released_at, h.release_reason
            FROM compliance.legal_holds h ORDER BY h.placed_at DESC LIMIT 10000`,
  },
};

const LABELS: Record<ReportLanguage, { dir: 'ltr' | 'rtl'; generated: string; rows: string; none: string; note: string; titles: Record<ReportCode, string>;
  columns: Record<string, string>; yes: string; no: string }> = {
  en: { dir: 'ltr', generated: 'Generated (UTC)', rows: 'Rows', none: 'No records.', note: 'A printed view of the records at the time shown. The records in THYRON prevail.',
    titles: { data_subject_requests: 'Data subject requests', retention: 'Retention policies', legal_holds: 'Legal holds' },
    columns: { id: 'Reference', request_type: 'Type', status: 'Status', received_at: 'Received', due_at: 'Due', overdue: 'Overdue', identity_verified: 'Identity verified',
      completed_at: 'Completed', extension_reason: 'Extension reason', refusal_reason: 'Refusal reason', data_class: 'Data class', retention_days: 'Days kept',
      action: 'Then', legal_basis: 'Legal basis', effective_from: 'Effective from', in_force: 'In force', held: 'What is held', reason: 'Reason', placed_at: 'Placed',
      released_at: 'Released', release_reason: 'Release reason' }, yes: 'Yes', no: 'No' },
  fr: { dir: 'ltr', generated: 'Produit le (UTC)', rows: 'Lignes', none: 'Aucun enregistrement.', note: 'Une vue imprimée des enregistrements à l\'heure indiquée. Les enregistrements dans THYRON font foi.',
    titles: { data_subject_requests: 'Demandes des personnes concernées', retention: 'Politiques de conservation', legal_holds: 'Gels juridiques' },
    columns: { id: 'Référence', request_type: 'Type', status: 'Statut', received_at: 'Reçue', due_at: 'Échéance', overdue: 'En retard', identity_verified: 'Identité vérifiée',
      completed_at: 'Terminée', extension_reason: 'Motif de prolongation', refusal_reason: 'Motif de refus', data_class: 'Catégorie de données', retention_days: 'Jours conservés',
      action: 'Ensuite', legal_basis: 'Base juridique', effective_from: 'En vigueur depuis', in_force: 'En vigueur', held: 'Ce qui est gelé', reason: 'Motif', placed_at: 'Placé',
      released_at: 'Levé', release_reason: 'Motif de levée' }, yes: 'Oui', no: 'Non' },
  ar: { dir: 'rtl', generated: 'أُنشئ في (التوقيت العالمي)', rows: 'الصفوف', none: 'لا توجد سجلات.', note: 'عرض مطبوع للسجلات في الوقت المبيّن. السجلات في THYRON هي المرجع.',
    titles: { data_subject_requests: 'طلبات أصحاب البيانات', retention: 'سياسات الاحتفاظ', legal_holds: 'الحجوزات القانونية' },
    columns: { id: 'المرجع', request_type: 'النوع', status: 'الحالة', received_at: 'تاريخ الاستلام', due_at: 'الموعد النهائي', overdue: 'متأخر', identity_verified: 'تم التحقق من الهوية',
      completed_at: 'تاريخ الإنجاز', extension_reason: 'سبب التمديد', refusal_reason: 'سبب الرفض', data_class: 'فئة البيانات', retention_days: 'أيام الاحتفاظ',
      action: 'بعد ذلك', legal_basis: 'الأساس القانوني', effective_from: 'ساري منذ', in_force: 'ساري', held: 'ما هو محجوز', reason: 'السبب', placed_at: 'تاريخ الحجز',
      released_at: 'تاريخ الرفع', release_reason: 'سبب الرفع' }, yes: 'نعم', no: 'لا' },
};

export async function reportRows(c: PoolClient, code: ReportCode): Promise<{ columns: string[]; rows: Record<string, unknown>[] }> {
  const spec = SPECS[code];
  return { columns: spec.columns, rows: (await c.query(spec.sql)).rows };
}

export function reportCsv(columns: string[], rows: Record<string, unknown>[]): string {
  return toCsv(columns, rows);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** The printable page: self-contained HTML with print styles, no script. */
export function reportHtml(code: ReportCode, language: ReportLanguage, columns: string[], rows: Record<string, unknown>[], meta: { tenant: string; at: Date; preparedFor: string }): string {
  const L = LABELS[language];
  const cell = (v: unknown) => (v === true ? L.yes : v === false ? L.no : v instanceof Date ? v.toISOString().replace('T', ' ').slice(0, 19) : csvField(v).replace(/^"|"$/g, ''));
  const head = columns.map((c) => `<th scope="col">${esc(L.columns[c] ?? c)}</th>`).join('');
  const body = rows.length === 0 ? `<tr><td colspan="${columns.length}">${esc(L.none)}</td></tr>`
    : rows.map((r) => `<tr>${columns.map((c) => `<td${c === 'id' ? ' dir="ltr"' : ''}>${esc(cell(r[c]))}</td>`).join('')}</tr>`).join('\n');
  return `<!doctype html>
<html lang="${language}" dir="${L.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${esc(L.titles[code])} · THYRON</title>
<style>
:root { --ink: #0C1322; --aurum: #E0A43A; --muted: #535D70; --rule: #CBD2DC; --surface: #F7F8FA; }
* { box-sizing: border-box; }
body { margin: 0; font: 14px/1.5 system-ui, -apple-system, "Segoe UI", "Noto Sans", "Noto Sans Arabic", sans-serif; color: var(--ink); background: #fff; }
header { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; padding: 1.25rem 1.5rem; border-block-end: 3px solid var(--aurum); }
.mark { font-weight: 800; letter-spacing: 0.18em; font-size: 1.1rem; }
h1 { font-size: 1.4rem; margin: 1.25rem 1.5rem 0.25rem; }
.meta { margin: 0 1.5rem 1rem; color: var(--muted); }
table { width: calc(100% - 3rem); margin: 0 1.5rem; border-collapse: collapse; }
th, td { text-align: start; padding: 0.4rem 0.5rem; border-block-end: 1px solid var(--rule); vertical-align: top; overflow-wrap: anywhere; }
th { background: var(--surface); font-weight: 600; }
footer { margin: 1.5rem; color: var(--muted); font-size: 0.85rem; }
@media print { header { padding: 0 0 0.5rem; } h1, .meta, table, footer { margin-inline: 0; } table { width: 100%; } thead { display: table-header-group; } tr { break-inside: avoid; } }
</style>
</head>
<body>
<header><span class="mark" dir="ltr">THYRON</span><span>${esc(meta.tenant)}</span></header>
<main>
<h1>${esc(L.titles[code])}</h1>
<p class="meta">${esc(L.generated)}: <span dir="ltr">${meta.at.toISOString().replace('T', ' ').slice(0, 19)}</span> · ${esc(L.rows)}: ${rows.length} · ${esc(meta.preparedFor)}</p>
<table><thead><tr>${head}</tr></thead><tbody>
${body}
</tbody></table>
</main>
<footer>${esc(L.note)}</footer>
</body>
</html>
`;
}
