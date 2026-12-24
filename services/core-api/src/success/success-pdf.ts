import { assemble, AURUM, INK, Layout, MARGIN, mark, MUTED, PAGE_H, PAGE_W, RULE, SURFACE, width, wordmark } from '../documents/brand-pdf';

/**
 * The customer success documents of M22 on the M20 brand: the academy
 * certificate, an invoice and a statement under the country's approved
 * configuration, the pilot review report and the quarterly business review.
 * Every figure comes from the records passed in; nothing is estimated, and
 * the business review carries no benchmark (none is recorded).
 *
 * The standard PDF fonts cover Latin scripts only (brand-pdf.ts), so the
 * documents are written in English or French; an invoice's required wording
 * is printed as configured and, where it uses another script, the
 * configuration's own language file is the authority.
 */

type Lang = 'en' | 'fr';
const lang = (l: string | null | undefined): Lang => (String(l ?? '').toLowerCase().startsWith('fr') ? 'fr' : 'en');

const L = {
  en: {
    certificate: 'Certificate of completion', certifies: 'This certifies that', completed: 'has completed the course', track: { customer: 'Customer track', partner: 'Partner track' },
    issued: 'Issued', code: 'Verification code', verifyAt: 'Verify this certificate with its code in THYRON (certificate verification).', revoked: 'REVOKED',
    invoice: 'Invoice', statement: 'Statement of account', number: 'Number', issuedOn: 'Issued on', due: 'Due', billTo: 'Bill to', from: 'From', taxIds: 'Tax identifiers',
    amount: 'Amount', tax: 'Tax', total: 'Total', paid: 'Paid', credited: 'Credited', balance: 'Balance', description: 'Description', payments: 'Payments',
    reference: 'Reference', date: 'Date', period: 'Period', opening: 'Invoices in the period', currency: 'Currency',
    pilot: 'Pilot review report', useCases: 'Use cases', criteria: 'Success criteria', metric: 'Metric', target: 'Target', owner: 'Owner', dueOn: 'Due', measured: 'Measured',
    met: 'Met', notMet: 'Not met', notMeasured: 'Not measured yet', fromData: 'from product data', manual: 'recorded by THYRON', summary: 'Summary', result: 'Result',
    status: 'Status', evaluator: 'Evaluator', independent: 'independent evaluation', modules: 'Modules', noCommitment: '',
    qbr: 'Business review', previous: 'Previous period', change: 'Change', monthly: 'Month by month', noBenchmarks: 'No benchmarks: THYRON compares a customer only with its own earlier periods.',
    sandboxExcluded: 'Training sandbox activity is left out.', page: 'Page', generated: 'Generated',
    metrics: {
      alerts_triaged: 'Alerts triaged', alert_triage_hours_median: 'Median hours to triage an alert', approval_hours_median: 'Median hours to an approval decision',
      publications: 'Publications', incidents_handled: 'Incidents handled', incident_resolution_hours_median: 'Median hours to resolve an incident',
      active_people: 'Active people', sources_registered: 'Sources registered', connected_accounts: 'Connected accounts',
    } as Record<string, string>,
  },
  fr: {
    certificate: 'Certificat de réussite', certifies: 'Ce certificat atteste que', completed: 'a suivi avec succès le cours', track: { customer: 'Parcours client', partner: 'Parcours partenaire' },
    issued: 'Délivré le', code: 'Code de vérification', verifyAt: 'Vérifiez ce certificat avec son code dans THYRON (vérification des certificats).', revoked: 'RÉVOQUÉ',
    invoice: 'Facture', statement: 'Relevé de compte', number: 'Numéro', issuedOn: 'Émise le', due: 'Échéance', billTo: 'Facturé à', from: 'Émetteur', taxIds: 'Identifiants fiscaux',
    amount: 'Montant', tax: 'Taxe', total: 'Total', paid: 'Payé', credited: 'Avoirs', balance: 'Solde', description: 'Désignation', payments: 'Paiements',
    reference: 'Référence', date: 'Date', period: 'Période', opening: 'Factures de la période', currency: 'Devise',
    pilot: 'Rapport de bilan du pilote', useCases: 'Cas d\'usage', criteria: 'Critères de réussite', metric: 'Indicateur', target: 'Cible', owner: 'Responsable', dueOn: 'Échéance',
    measured: 'Mesuré', met: 'Atteint', notMet: 'Non atteint', notMeasured: 'Pas encore mesuré', fromData: 'à partir des données du produit', manual: 'saisi par THYRON',
    summary: 'Synthèse', result: 'Résultat', status: 'Statut', evaluator: 'Évaluateur', independent: 'évaluation indépendante', modules: 'Modules', noCommitment: '',
    qbr: 'Bilan d\'activité', previous: 'Période précédente', change: 'Évolution', monthly: 'Mois par mois',
    noBenchmarks: 'Sans référence externe : THYRON ne compare un client qu\'à ses propres périodes antérieures.', sandboxExcluded: 'L\'activité de l\'espace de formation est exclue.',
    page: 'Page', generated: 'Généré le',
    metrics: {
      alerts_triaged: 'Alertes triées', alert_triage_hours_median: 'Délai médian de tri d\'une alerte (h)', approval_hours_median: 'Délai médian de décision d\'approbation (h)',
      publications: 'Publications', incidents_handled: 'Incidents traités', incident_resolution_hours_median: 'Délai médian de résolution d\'un incident (h)',
      active_people: 'Personnes actives', sources_registered: 'Sources enregistrées', connected_accounts: 'Comptes connectés',
    } as Record<string, string>,
  },
};

function branded(title: string): Layout {
  return new Layout((l) => {
    l.rect(0, PAGE_H - 64, PAGE_W, 64, INK);
    l.ops.push(mark(MARGIN, PAGE_H - 52, 40));
    l.ops.push(wordmark(MARGIN + 50, PAGE_H - 40, 15, '#FFFFFF'));
    l.text(PAGE_W - MARGIN - width(title, 'F2', 11), PAGE_H - 38, title, 'F2', 11, '#FFFFFF');
    l.rect(0, PAGE_H - 67, PAGE_W, 3, AURUM);
    l.y = PAGE_H - 92;
  });
}

function footers(layout: Layout, left: string, lg: Lang) {
  const n = layout.pages.length;
  layout.pages.forEach((ops, i) => {
    const pg = `${L[lg].page} ${i + 1} / ${n}`;
    ops.push(`BT /F1 7.5 Tf 0.325 0.365 0.439 rg ${MARGIN} 26 Td (${left.replace(/[()\\]/g, '')}) Tj ET`);
    ops.push(`BT /F1 7.5 Tf 0.325 0.365 0.439 rg ${(PAGE_W - MARGIN - width(pg, 'F1', 7.5)).toFixed(2)} 26 Td (${pg}) Tj ET`);
  });
}

/** Amounts in minor units shown in their currency (ISO 4217 digits from the runtime), never converted. */
export function money(minor: number, currency: string, lg: Lang = 'en'): string {
  let digits = 2;
  try { digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { /* keep 2 */ }
  const v = minor / 10 ** digits;
  const s = new Intl.NumberFormat(lg === 'fr' ? 'fr-FR' : 'en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v).replace(/\u202f|\u00a0/g, ' ');
  return `${currency} ${s}`;
}

// ---------------------------------------------------------------- certificate
export interface CertificateDoc {
  language: string; holder_name: string; course_title: string; track: 'customer' | 'partner'; issued_at: string; verification_code: string;
  score_pct: number; revoked: boolean; organisation: string | null;
}

export function certificatePdf(c: CertificateDoc): Buffer {
  const lg = lang(c.language), t = L[lg];
  const layout = branded(t.certificate);
  const centre = (s: string, font: 'F1' | 'F2' | 'F3', size: number, colour = INK) => {
    layout.text((PAGE_W - width(s, font, size)) / 2, layout.y - size, s, font, size, colour);
    layout.y -= size * 1.6;
  };
  layout.y -= 70;
  layout.ops.push(mark((PAGE_W - 72) / 2, layout.y - 72, 72));
  layout.y -= 110;
  centre(t.certificate, 'F2', 24);
  layout.y -= 10;
  layout.rect((PAGE_W - 120) / 2, layout.y, 120, 2, AURUM);
  layout.y -= 30;
  centre(t.certifies, 'F1', 12, MUTED);
  centre(c.holder_name, 'F2', 22);
  if (c.organisation) centre(c.organisation, 'F1', 11, MUTED);
  layout.y -= 6;
  centre(t.completed, 'F1', 12, MUTED);
  centre(c.course_title, 'F2', 16);
  centre(t.track[c.track], 'F1', 10, MUTED);
  layout.y -= 30;
  centre(`${t.issued}: ${c.issued_at.slice(0, 10)}`, 'F1', 11);
  centre(`${t.code}: ${c.verification_code}`, 'F3', 12);
  layout.y -= 10;
  centre(t.verifyAt, 'F1', 9, MUTED);
  if (c.revoked) {
    layout.y -= 20;
    centre(t.revoked, 'F2', 28, '#B42318');
  }
  footers(layout, `THYRON - ${c.verification_code}`, lg);
  return assemble(layout.pages.map((o) => o.join('\n')), `${t.certificate} ${c.verification_code}`, 'THYRON academy');
}

// ---------------------------------------------------------------- invoice and statement
export interface InvoiceDoc {
  language: string | null; invoice_number: string; invoice_type: string; issued_at: string | null; due_at: string; currency: string;
  amount_minor: number; tax_minor: number; total_minor: number; paid_minor: number; credited_minor: number; balance_minor: number;
  customer: string; localisation: { legal_entity?: Record<string, unknown>; tax_identifiers?: { scheme?: string; value?: string }[];
    wording?: { title?: string; lines?: string[] } | null; language?: string; country_code?: string; config_version?: number } | null;
  tax_lines: { code?: string; label?: string; rate_pct?: number; amount_minor?: number }[];
  payments: { received_on: string; amount_minor: number; reference: string | null }[];
}

export function invoicePdf(i: InvoiceDoc): Buffer {
  const lg = lang(i.localisation?.language ?? i.language), t = L[lg];
  const title = i.localisation?.wording?.title || t.invoice;
  const layout = branded(title);
  const entity = i.localisation?.legal_entity ?? {};
  layout.heading(`${title} ${i.invoice_number}`);
  layout.field(t.from, [entity.name, entity.address, entity.registration_number].filter(Boolean).map(String).join('\n') || '-');
  const ids = (i.localisation?.tax_identifiers ?? []).map((x) => `${x.scheme ?? ''} ${x.value ?? ''}`.trim()).filter(Boolean);
  if (ids.length) layout.field(t.taxIds, ids.join('\n'));
  layout.field(t.billTo, i.customer);
  layout.field(t.issuedOn, (i.issued_at ?? '').slice(0, 10) || '-');
  layout.field(t.due, i.due_at.slice(0, 10));
  layout.field(t.currency, i.currency);
  layout.y -= 6;
  layout.rule();
  const row = (label: string, value: string, bold = false) => {
    layout.need(16);
    layout.text(MARGIN, layout.y - 10, label, bold ? 'F2' : 'F1', 10);
    layout.text(PAGE_W - MARGIN - width(value, bold ? 'F2' : 'F1', 10), layout.y - 10, value, bold ? 'F2' : 'F1', 10);
    layout.y -= 16;
  };
  row(`${t.description}: ${i.invoice_type}`, money(i.amount_minor, i.currency, lg));
  for (const x of i.tax_lines) row(`${t.tax}: ${x.label ?? x.code ?? ''} (${x.rate_pct ?? 0} %)`, money(x.amount_minor ?? 0, i.currency, lg));
  if (!i.tax_lines.length && i.tax_minor) row(t.tax, money(i.tax_minor, i.currency, lg));
  layout.rule();
  row(t.total, money(i.total_minor, i.currency, lg), true);
  if (i.paid_minor) row(t.paid, money(i.paid_minor, i.currency, lg));
  if (i.credited_minor) row(t.credited, money(i.credited_minor, i.currency, lg));
  row(t.balance, money(i.balance_minor, i.currency, lg), true);
  if (i.payments.length) {
    layout.heading(t.payments);
    for (const p of i.payments) row(`${p.received_on.slice(0, 10)}  ${p.reference ?? ''}`, money(p.amount_minor, i.currency, lg));
  }
  const lines = i.localisation?.wording?.lines ?? [];
  if (lines.length) { layout.y -= 10; for (const line of lines) layout.para(line, 'F1', 8.5, MUTED); }
  if (i.localisation?.country_code) layout.para(`${i.localisation.country_code} - v${i.localisation.config_version ?? ''}`, 'F1', 7, MUTED);
  footers(layout, `THYRON - ${t.invoice} ${i.invoice_number}`, lg);
  return assemble(layout.pages.map((o) => o.join('\n')), `${t.invoice} ${i.invoice_number}`, 'THYRON billing');
}

export interface StatementDoc {
  language: string; customer: string; from: string; to: string; generated_at: string;
  invoices: { invoice_number: string | null; issued_at: string | null; due_at: string; currency: string; total_minor: number; paid_minor: number; credited_minor: number;
    balance_minor: number; standing: string }[];
}

export function statementPdf(s: StatementDoc): Buffer {
  const lg = lang(s.language), t = L[lg];
  const layout = branded(t.statement);
  layout.heading(t.statement);
  layout.field(t.billTo, s.customer);
  layout.field(t.period, `${s.from} - ${s.to}`);
  layout.field(t.generated, s.generated_at.slice(0, 10));
  layout.heading(t.opening);
  const cols = [MARGIN, MARGIN + 120, MARGIN + 200, MARGIN + 290, MARGIN + 380];
  layout.need(14);
  [t.number, t.issuedOn, t.total, t.paid, t.balance].forEach((h, k) => layout.text(cols[k]!, layout.y - 8, h, 'F2', 8, MUTED));
  layout.y -= 14;
  const totals = new Map<string, number>();
  for (const i of s.invoices) {
    layout.need(14);
    [i.invoice_number ?? '-', (i.issued_at ?? '').slice(0, 10), money(i.total_minor, i.currency, lg), money(i.paid_minor + i.credited_minor, i.currency, lg),
      money(i.balance_minor, i.currency, lg)].forEach((v, k) => layout.text(cols[k]!, layout.y - 8, v, k === 0 ? 'F3' : 'F1', 8));
    layout.y -= 13;
    totals.set(i.currency, (totals.get(i.currency) ?? 0) + i.balance_minor);
  }
  layout.rule();
  for (const [cur, v] of [...totals.entries()].sort()) layout.field(`${t.balance} ${cur}`, money(v, cur, lg));
  footers(layout, `THYRON - ${t.statement}`, lg);
  return assemble(layout.pages.map((o) => o.join('\n')), t.statement, 'THYRON billing');
}

// ---------------------------------------------------------------- pilot review
export interface PilotDoc {
  language: string; customer: string; use_cases: string[]; modules: string[]; period_start: string; period_end: string; status: string; evaluator: string | null;
  independent_evaluation: boolean; result: string | null; evaluation_summary: string | null; generated_at: string;
  criteria: { criterion: string; measure: string; target: string; metric: string | null; owner_party: string | null; owner_name: string | null; due_on: string | null;
    measured_result: string | null; measured_from: string | null; met: boolean | null }[];
}

export function pilotReportPdf(p: PilotDoc): Buffer {
  const lg = lang(p.language), t = L[lg];
  const layout = branded(t.pilot);
  layout.heading(`${t.pilot}: ${p.customer}`);
  layout.field(t.period, `${p.period_start} - ${p.period_end}`);
  layout.field(t.status, p.status);
  if (p.modules.length) layout.field(t.modules, p.modules.join(', '));
  if (p.evaluator) layout.field(t.evaluator, `${p.evaluator}${p.independent_evaluation ? ` (${t.independent})` : ''}`);
  layout.field(t.useCases, p.use_cases.join('\n'));
  const met = p.criteria.filter((c) => c.met === true).length, measured = p.criteria.filter((c) => c.met !== null).length;
  layout.heading(`${t.criteria} (${met} / ${p.criteria.length} ${t.met.toLowerCase()})`);
  for (const c of p.criteria) {
    layout.need(80);
    layout.rect(MARGIN, layout.y - 18, PAGE_W - 2 * MARGIN, 18, SURFACE);
    const verdict = c.met === null ? t.notMeasured : c.met ? t.met : t.notMet;
    layout.text(MARGIN + 6, layout.y - 13, c.criterion.slice(0, 90), 'F2', 10);
    layout.text(PAGE_W - MARGIN - 6 - width(verdict, 'F2', 10), layout.y - 13, verdict, 'F2', 10, c.met === null ? MUTED : c.met ? '#067647' : '#B42318');
    layout.y -= 24;
    layout.field(t.target, c.target);
    if (c.metric) layout.field(t.metric, t.metrics[c.metric] ?? c.metric);
    if (c.owner_name) layout.field(t.owner, `${c.owner_name} (${c.owner_party === 'thyron' ? 'THYRON' : p.customer})`);
    if (c.due_on) layout.field(t.dueOn, c.due_on);
    if (c.measured_result) layout.field(t.measured, `${c.measured_result} - ${c.measured_from === 'product_data' ? t.fromData : t.manual}`);
    layout.y -= 4;
  }
  layout.heading(t.summary);
  layout.field(t.result, p.result ?? `${measured} / ${p.criteria.length} ${t.measured.toLowerCase()}`);
  if (p.evaluation_summary) layout.para(p.evaluation_summary, 'F1', 9.5);
  layout.y -= 6;
  layout.para(t.sandboxExcluded, 'F1', 8, MUTED);
  footers(layout, `THYRON - ${t.pilot} - ${t.generated} ${p.generated_at.slice(0, 10)}`, lg);
  return assemble(layout.pages.map((o) => o.join('\n')), t.pilot, 'THYRON customer success');
}

// ---------------------------------------------------------------- business review
export interface ReviewDoc {
  language: string; customer: string; from: string; to: string; generated_at: string;
  totals: Record<string, number | null>; previous: Record<string, number | null>;
  monthly: { month: string; values: Record<string, number | null> }[];
  sources_registered: number | null; connected_accounts: number | null;
}

/** A bar chart of one metric by month, drawn with the chart layer's conventions (one hue, labelled values, a baseline). */
function bars(layout: Layout, title: string, points: { label: string; value: number | null }[]) {
  const h = 90, w = PAGE_W - 2 * MARGIN;
  layout.need(h + 40);
  layout.text(MARGIN, layout.y - 10, title, 'F2', 9.5);
  layout.y -= 18;
  const max = Math.max(1, ...points.map((p) => p.value ?? 0));
  const slot = w / Math.max(1, points.length), bw = Math.min(36, slot * 0.6);
  const base = layout.y - h;
  layout.ops.push(`${'0.796 0.824 0.863'} RG 0.6 w ${MARGIN} ${base.toFixed(2)} m ${(MARGIN + w).toFixed(2)} ${base.toFixed(2)} l S`);
  points.forEach((p, k) => {
    const x = MARGIN + slot * k + (slot - bw) / 2;
    const v = p.value ?? 0, bh = (v / max) * (h - 16);
    if (p.value !== null) layout.rect(x, base, bw, Math.max(bh, 0.5), INK);
    const lbl = p.value === null ? '-' : String(Math.round(v * 100) / 100);
    layout.text(x + (bw - width(lbl, 'F1', 7)) / 2, base + bh + 3, lbl, 'F1', 7, MUTED);
    layout.text(x + (bw - width(p.label, 'F1', 7)) / 2, base - 10, p.label, 'F1', 7, MUTED);
  });
  layout.y = base - 22;
}

export function businessReviewPdf(r: ReviewDoc): Buffer {
  const lg = lang(r.language), t = L[lg];
  const layout = branded(t.qbr);
  layout.heading(`${t.qbr}: ${r.customer}`);
  layout.field(t.period, `${r.from} - ${r.to}`);
  layout.field(t.generated, r.generated_at.slice(0, 10));
  layout.y -= 4;
  const cols = [MARGIN, MARGIN + 260, MARGIN + 340, MARGIN + 430];
  layout.need(14);
  [t.metric, t.period, t.previous, t.change].forEach((h, k) => layout.text(cols[k]!, layout.y - 8, h, 'F2', 8, MUTED));
  layout.y -= 14;
  for (const [code, v] of Object.entries(r.totals)) {
    const prev = r.previous[code] ?? null;
    const change = v === null || prev === null ? '-' : prev === 0 ? (v === 0 ? '0' : '+') : `${v >= prev ? '+' : ''}${Math.round(((v - prev) / prev) * 100)} %`;
    layout.need(14);
    [t.metrics[code] ?? code, v === null ? '-' : String(v), prev === null ? '-' : String(prev), change].forEach((x, k) => layout.text(cols[k]!, layout.y - 8, x, 'F1', 8.5));
    layout.y -= 13;
  }
  if (r.sources_registered !== null) layout.field(t.metrics.sources_registered!, String(r.sources_registered));
  if (r.connected_accounts !== null) layout.field(t.metrics.connected_accounts!, String(r.connected_accounts));
  layout.rule();
  layout.heading(t.monthly);
  for (const code of ['publications', 'alerts_triaged', 'incidents_handled', 'active_people']) {
    if (!(code in r.totals)) continue;
    bars(layout, t.metrics[code] ?? code, r.monthly.map((m) => ({ label: m.month.slice(0, 7), value: m.values[code] ?? null })));
  }
  layout.y -= 4;
  layout.ops.push(`${'0.796 0.824 0.863'} RG`);
  layout.para(t.noBenchmarks, 'F1', 8.5, MUTED);
  layout.para(t.sandboxExcluded, 'F1', 8.5, MUTED);
  void RULE;
  footers(layout, `THYRON - ${t.qbr} ${r.from} - ${r.to}`, lg);
  return assemble(layout.pages.map((o) => o.join('\n')), `${t.qbr} ${r.from} ${r.to}`, 'THYRON customer success');
}
