import { assemble, AURUM, Layout, MARGIN, mark, MUTED, PAGE_H, PAGE_W, pdfString, rgb, RULE, SURFACE, width, wordmark, INK } from '../documents/brand-pdf';

/**
 * The printable chain-of-custody report of a court bundle (M21, review item
 * 140), as a PDF on the M20 brand (docs/brand: ink 900, aurum 400, the mark
 * and the wordmark as vector paths). A deliberately small PDF 1.7 writer:
 * the standard Helvetica and Courier fonts (no embedded font files),
 * WinAnsi text, no scripts, no forms, no external references, so the file
 * holds nothing active.
 *
 * Limitation (recorded in specification 19 §6): the standard fonts cover
 * Latin scripts only. Characters outside WinAnsi are written as `?`, and the
 * report's labels are English or French until a brand font licensed for
 * embedding covers every catalogue language. The bundle's manifest and
 * VERIFY.txt hold every value exactly, in UTF-8.
 */

export interface CustodyReportItem {
  evidence_number: string;
  description: string;
  sha256: string;
  size_bytes: number;
  media_type: string | null;
  acquired_at: string;
  acquired_by: string;
  acquisition_method: string;
  derived_from: string | null;
  custody: { seq: number; action: string; actor_id: string; occurred_at: string; observed_sha256: string; reason: string; row_hash: string }[];
}

export interface CustodyReport {
  language: string;
  case: { case_number: string; title: string; case_type: string; classification: string; status: string };
  export_id: string;
  exported_at: string;
  exported_by: string;
  purpose: string;
  manifest_sha256: string;
  authorisation: { reference: string; issuing_authority: string; valid_from: string; valid_until: string; status: string } | null;
  items: CustodyReportItem[];
  files: { path: string; sha256: string }[];
}

const LABELS = {
  en: {
    title: 'Chain of custody report', case: 'Case', export: 'Export', exportedAt: 'Exported (UTC)', exportedBy: 'Exported by', purpose: 'Purpose',
    manifest: 'Manifest SHA-256', authorisation: 'Legal authorisation', none: 'None recorded', evidence: 'Evidence items', item: 'Item', sha: 'SHA-256',
    size: 'Size (bytes)', type: 'Media type', acquired: 'Acquired (UTC)', by: 'by', method: 'Method', derived: 'Redacted copy of', custody: 'Custody events',
    seq: 'Seq', action: 'Action', actor: 'Actor', at: 'Time (UTC)', rowHash: 'Row hash', verifyTitle: 'How to verify this bundle',
    verify: [
      '1. Check every file against its SHA-256 below: python3 -I verify_case_export.py PACKAGE.json --extract DIR, then sha256sum -c SHA256SUMS inside DIR.',
      '2. Check the manifest: the SHA-256 of manifest.json in canonical form (keys sorted, no whitespace, UTF-8) must equal the manifest hash above.',
      '3. Check each custody chain: each row hash is the SHA-256 of tenant_id|evidence_id|seq|action|actor_id|from_custodian|to_custodian|',
      '   observed_sha256|reason|occurred_at|prev_hash (absent values left out); each row names the previous row\'s hash; the first names 64 zeros.',
      '4. The stand-alone checker verify_case_export.py (Python 3, no other software) performs steps 1 to 3 on the downloaded package.',
      'This report is a printed view. The manifest and the files are the record; where this report and the manifest differ, the manifest prevails.',
    ],
    hashes: 'Files and their SHA-256', page: 'Page', of: 'of',
  },
  fr: {
    title: 'Rapport de chaîne de possession', case: 'Dossier', export: 'Export', exportedAt: 'Exporté (UTC)', exportedBy: 'Exporté par', purpose: 'Finalité',
    manifest: 'SHA-256 du manifeste', authorisation: 'Autorisation légale', none: 'Aucune enregistrée', evidence: 'Éléments de preuve', item: 'Élément', sha: 'SHA-256',
    size: 'Taille (octets)', type: 'Type de média', acquired: 'Acquis (UTC)', by: 'par', method: 'Méthode', derived: 'Copie caviardée de', custody: 'Événements de possession',
    seq: 'N°', action: 'Action', actor: 'Acteur', at: 'Heure (UTC)', rowHash: 'Empreinte de ligne', verifyTitle: 'Comment vérifier ce dossier',
    verify: [
      '1. Vérifiez chaque fichier avec son SHA-256 ci-dessous : python3 -I verify_case_export.py PACKAGE.json --extract DOSSIER, puis sha256sum -c SHA256SUMS dans DOSSIER.',
      '2. Vérifiez le manifeste : le SHA-256 de manifest.json sous forme canonique (clés triées, sans espaces, UTF-8) doit égaler l\'empreinte ci-dessus.',
      '3. Vérifiez chaque chaîne : l\'empreinte d\'une ligne est le SHA-256 de tenant_id|evidence_id|seq|action|actor_id|from_custodian|to_custodian|',
      '   observed_sha256|reason|occurred_at|prev_hash (valeurs absentes omises) ; chaque ligne nomme l\'empreinte précédente ; la première, 64 zéros.',
      '4. Le vérificateur autonome verify_case_export.py (Python 3, sans autre logiciel) effectue les étapes 1 à 3 sur le paquet téléchargé.',
      'Ce rapport est une vue imprimée. Le manifeste et les fichiers font foi ; en cas d\'écart, le manifeste prévaut.',
    ],
    hashes: 'Fichiers et leur SHA-256', page: 'Page', of: 'sur',
  },
} as const;
type Labels = (typeof LABELS)['en'] | (typeof LABELS)['fr'];
export const REPORT_LANGUAGES = Object.keys(LABELS);

const short = (id: string) => id.slice(0, 8);

/** The report as PDF bytes. Deterministic for the same input. */
export function custodyReportPdf(r: CustodyReport): Buffer {
  const L: Labels = (LABELS as Record<string, Labels>)[r.language.slice(0, 2)] ?? LABELS.en;
  const layout = new Layout((l) => {
    // The brand band at the top of every page.
    l.rect(0, PAGE_H - 64, PAGE_W, 64, INK);
    l.ops.push(mark(MARGIN, PAGE_H - 52, 40));
    l.ops.push(wordmark(MARGIN + 50, PAGE_H - 40, 15, '#FFFFFF'));
    l.text(PAGE_W - MARGIN - width(L.title, 'F2', 11), PAGE_H - 38, L.title, 'F2', 11, '#FFFFFF');
    l.rect(0, PAGE_H - 67, PAGE_W, 3, AURUM);
    l.y = PAGE_H - 92;
  });
  layout.heading(`${L.case} ${r.case.case_number}`);
  layout.field(L.case, `${r.case.title} (${r.case.case_type}, ${r.case.classification}, ${r.case.status})`);
  layout.field(L.export, r.export_id, true);
  layout.field(L.exportedAt, r.exported_at, true);
  layout.field(L.exportedBy, r.exported_by, true);
  layout.field(L.purpose, r.purpose);
  layout.field(L.manifest, r.manifest_sha256, true);
  layout.field(L.authorisation, r.authorisation
    ? `${r.authorisation.reference}, ${r.authorisation.issuing_authority} (${r.authorisation.valid_from} – ${r.authorisation.valid_until}, ${r.authorisation.status})` : L.none);

  layout.heading(`${L.evidence} (${r.items.length})`);
  for (const it of r.items) {
    layout.need(80);
    layout.rect(MARGIN, layout.y - 18, PAGE_W - 2 * MARGIN, 18, SURFACE);
    layout.text(MARGIN + 6, layout.y - 13, `${L.item} ${it.evidence_number}`, 'F2', 10);
    layout.y -= 24;
    layout.field('', it.description);
    layout.field(L.sha, it.sha256, true);
    layout.field(L.size, String(it.size_bytes));
    if (it.media_type) layout.field(L.type, it.media_type);
    layout.field(L.acquired, `${it.acquired_at} ${L.by} ${it.acquired_by}`);
    layout.field(L.method, it.acquisition_method);
    if (it.derived_from) layout.field(L.derived, it.derived_from, true);
    layout.y -= 2;
    layout.text(MARGIN, layout.y - 9, `${L.custody} (${it.custody.length})`, 'F2', 9, MUTED);
    layout.y -= 14;
    const cols = [MARGIN, MARGIN + 28, MARGIN + 100, MARGIN + 160, MARGIN + 300];
    layout.need(14);
    [L.seq, L.action, L.actor, L.at, L.rowHash].forEach((h, i) => layout.text(cols[i]!, layout.y - 8, h, 'F2', 8, MUTED));
    layout.y -= 12;
    for (const e of it.custody) {
      layout.need(24);
      layout.text(cols[0]!, layout.y - 8, String(e.seq), 'F1', 8);
      layout.text(cols[1]!, layout.y - 8, e.action, 'F1', 8);
      layout.text(cols[2]!, layout.y - 8, short(e.actor_id), 'F3', 8);
      layout.text(cols[3]!, layout.y - 8, e.occurred_at.slice(0, 19).replace('T', ' '), 'F3', 8);
      layout.text(cols[4]!, layout.y - 8, e.row_hash.slice(0, 32), 'F3', 7);
      layout.text(cols[4]!, layout.y - 16, e.row_hash.slice(32), 'F3', 7);
      layout.y -= 18;
      layout.para(e.reason.slice(0, 600), 'F1', 7.5, MUTED, 28);
    }
    layout.y -= 4;
    layout.rule();
  }

  layout.newPage();
  layout.heading(L.verifyTitle);
  for (const line of L.verify) layout.para(line, 'F1', 9);
  layout.heading(L.hashes);
  for (const f of r.files) {
    layout.need(26);
    layout.text(MARGIN, layout.y - 9, f.path, 'F1', 9);
    layout.text(MARGIN, layout.y - 20, f.sha256, 'F3', 8.5);
    layout.y -= 28;
  }

  // Footers: page numbers and the manifest hash on every page.
  const n = layout.pages.length;
  layout.pages.forEach((ops, i) => {
    ops.push(`${rgb(RULE)} RG 0.6 w ${MARGIN} 40 m ${PAGE_W - MARGIN} 40 l S`);
    ops.push(`BT /F3 7 Tf ${rgb(MUTED)} rg ${MARGIN} 28 Td ${pdfString(`${L.manifest}: ${r.manifest_sha256}`)} Tj ET`);
    const p = `${L.page} ${i + 1} ${L.of} ${n}`;
    ops.push(`BT /F1 8 Tf ${rgb(MUTED)} rg ${(PAGE_W - MARGIN - width(p, 'F1', 8)).toFixed(2)} 28 Td ${pdfString(p)} Tj ET`);
  });
  return assemble(layout.pages.map((ops) => ops.join('\n')), `${L.title} ${r.case.case_number}`, 'THYRON court export');
}

/** SHA256SUMS: the hash list in `sha256sum -c` form. */
export function hashList(r: CustodyReport): string {
  return r.files.map((f) => `${f.sha256}  ${f.path}`).join('\n') + '\n';
}

/** VERIFY.txt: the instructions and the hash list, for a person to read. UTF-8. */
export function verificationText(r: CustodyReport): string {
  const L: Labels = (LABELS as Record<string, Labels>)[r.language.slice(0, 2)] ?? LABELS.en;
  return [`THYRON — ${L.title}`, `${L.case}: ${r.case.case_number}`, `${L.export}: ${r.export_id}`, `${L.exportedAt}: ${r.exported_at}`,
    `${L.manifest}: ${r.manifest_sha256}`, '', L.verifyTitle, ...L.verify, '', `# ${L.hashes}`,
    ...r.files.map((f) => `${f.sha256}  ${f.path}`), ''].join('\n');
}
