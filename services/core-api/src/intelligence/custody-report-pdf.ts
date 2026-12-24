import { WORDMARK_PATH } from './brand-marks';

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

// Helvetica advance widths (AFM, 1/1000 em) for 32–126; other characters 556.
const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278,
  584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500,
  500, 334, 260, 334, 584];
type Font = 'F1' | 'F2' | 'F3';   // Helvetica, Helvetica-Bold, Courier
function width(s: string, font: Font, size: number): number {
  if (font === 'F3') return s.length * 0.6 * size;
  let w = 0;
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    w += (c >= 32 && c <= 126 ? HELV[c - 32]! : 556) * (font === 'F2' ? 1.05 : 1);
  }
  return (w / 1000) * size;
}

/** WinAnsi bytes of a string, as a PDF literal string; characters outside WinAnsi become `?`. */
const WINANSI_EXTRA: Record<number, number> = { 0x2013: 0x96, 0x2014: 0x97, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2026: 0x85, 0x20ac: 0x80,
  0x2022: 0x95, 0x0152: 0x8c, 0x0153: 0x9c };
function pdfString(s: string): string {
  let out = '(';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    const b = c < 0x80 || (c >= 0xa0 && c <= 0xff) ? c : WINANSI_EXTRA[c] ?? 0x3f;
    if (b === 0x28 || b === 0x29 || b === 0x5c) out += `\\${String.fromCharCode(b)}`;
    else if (b < 0x20 || b > 0x7e) out += `\\${b.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(b);
  }
  return `${out})`;
}

const rgb = (hex: string) => [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)).join(' ');
const INK = '#0C1322', AURUM = '#E0A43A', MUTED = '#535D70', RULE = '#CBD2DC', SURFACE = '#F7F8FA';
const PAGE_W = 595.28, PAGE_H = 841.89, MARGIN = 48;

class Layout {
  pages: string[][] = [];
  y = 0;
  constructor(private readonly onPage: (l: Layout) => void) { this.newPage(); }
  get ops() { return this.pages[this.pages.length - 1]!; }
  newPage() { this.pages.push([]); this.y = PAGE_H - MARGIN; this.onPage(this); }
  need(h: number) { if (this.y - h < MARGIN + 24) this.newPage(); }
  text(x: number, y: number, s: string, font: Font, size: number, colour = INK) {
    this.ops.push(`BT /${font} ${size} Tf ${rgb(colour)} rg ${x.toFixed(2)} ${y.toFixed(2)} Td ${pdfString(s)} Tj ET`);
  }
  rect(x: number, y: number, w: number, h: number, colour: string) { this.ops.push(`${rgb(colour)} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`); }
  rule(colour = RULE) { this.ops.push(`${rgb(colour)} RG 0.6 w ${MARGIN} ${this.y.toFixed(2)} m ${(PAGE_W - MARGIN).toFixed(2)} ${this.y.toFixed(2)} l S`); this.y -= 8; }
  /** Wrapped text from the cursor; returns the lines used. */
  para(s: string, font: Font, size: number, colour = INK, indent = 0, maxW = PAGE_W - 2 * MARGIN) {
    const lines = wrap(s, font, size, maxW - indent);
    for (const line of lines) {
      this.need(size * 1.4);
      this.text(MARGIN + indent, this.y - size, line, font, size, colour);
      this.y -= size * 1.4;
    }
  }
  field(label: string, value: string, mono = false) {
    const lw = 130;
    const lines = wrap(value, mono ? 'F3' : 'F1', 9, PAGE_W - 2 * MARGIN - lw);
    this.need(lines.length * 12.6 + 2);
    this.text(MARGIN, this.y - 9, label, 'F2', 9, MUTED);
    for (const line of lines) {
      this.text(MARGIN + lw, this.y - 9, line, mono ? 'F3' : 'F1', 9);
      this.y -= 12.6;
    }
    this.y -= 2;
  }
  heading(s: string) {
    this.need(40);
    this.y -= 10;
    this.rect(MARGIN, this.y - 14, 3, 14, AURUM);
    this.text(MARGIN + 10, this.y - 12, s, 'F2', 13);
    this.y -= 24;
  }
}

function wrap(s: string, font: Font, size: number, maxW: number): string[] {
  const out: string[] = [];
  for (const para of s.split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      const next = line + word;
      if (width(next, font, size) <= maxW || line === '') {
        if (width(word, font, size) > maxW) {
          // A long token (a hash): split it by characters.
          let piece = line;
          for (const ch of word) {
            if (width(piece + ch, font, size) > maxW) { out.push(piece); piece = ''; }
            piece += ch;
          }
          line = piece;
        } else line = next;
      } else {
        out.push(line.trimEnd());
        line = word.trimStart();
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

/** The mark (docs/brand/logo/thyron-mark.svg, 64 × 64) at (x, y) bottom-left, s units wide. */
function mark(x: number, y: number, s: number): string {
  const k = s / 64;
  const rr = (rx: number, ry: number, w: number, h: number, r: number) => {
    // A rounded rectangle in SVG coordinates (y down), drawn in PDF coordinates.
    const X = (v: number) => (x + v * k).toFixed(2), Y = (v: number) => (y + (64 - v) * k).toFixed(2), c = 0.5523 * r;
    return `${X(rx + r)} ${Y(ry)} m ${X(rx + w - r)} ${Y(ry)} l ${X(rx + w - r + c)} ${Y(ry)} ${X(rx + w)} ${Y(ry + r - c)} ${X(rx + w)} ${Y(ry + r)} c `
      + `${X(rx + w)} ${Y(ry + h - r)} l ${X(rx + w)} ${Y(ry + h - r + c)} ${X(rx + w - r + c)} ${Y(ry + h)} ${X(rx + w - r)} ${Y(ry + h)} c `
      + `${X(rx + r)} ${Y(ry + h)} l ${X(rx + r - c)} ${Y(ry + h)} ${X(rx)} ${Y(ry + h - r + c)} ${X(rx)} ${Y(ry + h - r)} c `
      + `${X(rx)} ${Y(ry + r)} l ${X(rx)} ${Y(ry + r - c)} ${X(rx + r - c)} ${Y(ry)} ${X(rx + r)} ${Y(ry)} c h f`;
  };
  const X = (v: number) => (x + v * k).toFixed(2), Y = (v: number) => (y + (64 - v) * k).toFixed(2);
  // The arc from (21, 24.5) over the top to (43, 24.5), radius 11: two quarter circles.
  const c = 0.5523 * 11;
  const arc = `${X(21)} ${Y(24.5)} m ${X(21)} ${Y(24.5 - c)} ${X(32 - c)} ${Y(13.5)} ${X(32)} ${Y(13.5)} c ${X(32 + c)} ${Y(13.5)} ${X(43)} ${Y(24.5 - c)} ${X(43)} ${Y(24.5)} c S`;
  return [`${rgb(INK)} rg`, rr(0, 0, 64, 64, 15), `${rgb(AURUM)} RG ${(5 * k).toFixed(2)} w 1 J`, arc, '1 1 1 rg', rr(12, 29, 40, 6, 3), rr(29, 29, 6, 22, 3)].join('\n');
}

function wordmark(x: number, y: number, heightPt: number, colour: string): string {
  const k = heightPt / 28.4;
  return `q ${rgb(colour)} rg ${k.toFixed(4)} 0 0 ${k.toFixed(4)} ${x.toFixed(2)} ${y.toFixed(2)} cm ${WORDMARK_PATH} f Q`;
}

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
  return assemble(layout.pages.map((ops) => ops.join('\n')), `${L.title} ${r.case.case_number}`);
}

function assemble(contents: string[], title: string): Buffer {
  const objs: string[] = [];
  const add = (s: string) => { objs.push(s); return objs.length; };
  const catalog = add('');   // 1, filled below
  const pages = add('');     // 2
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const f3 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  for (const c of contents) {
    const stream = add(`<< /Length ${Buffer.byteLength(c, 'latin1')} >>\nstream\n${c}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${stream} 0 R `
      + `/Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R /F3 ${f3} 0 R >> >> >>`));
  }
  const info = add(`<< /Title ${pdfString(title)} /Producer (THYRON) /Creator (THYRON court export) >>`);
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
  objs[pages - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.7\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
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
