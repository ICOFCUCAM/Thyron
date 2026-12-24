import { WORDMARK_PATH } from '../intelligence/brand-marks';

/**
 * The small PDF 1.7 writer of THYRON's printed documents on the M20 brand
 * (docs/brand: ink 900, aurum 400, the mark and the wordmark as vector
 * paths), shared by the chain-of-custody report (M21) and the customer
 * success documents of M22 (certificates, invoices, business reviews and
 * pilot reports). The standard Helvetica and Courier fonts (no embedded
 * font files), WinAnsi text, no scripts, no forms, no external references,
 * so a file holds nothing active.
 *
 * Limitation (specification 19 §6): the standard fonts cover Latin scripts
 * only. Characters outside WinAnsi are written as `?`; documents are
 * labelled in English or French until a brand font licensed for embedding
 * covers every catalogue language.
 */

// Helvetica advance widths (AFM, 1/1000 em) for 32–126; other characters 556.
const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278,
  584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500,
  500, 334, 260, 334, 584];
export type Font = 'F1' | 'F2' | 'F3';   // Helvetica, Helvetica-Bold, Courier
export function width(s: string, font: Font, size: number): number {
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
export function pdfString(s: string): string {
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

export const rgb = (hex: string) => [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)).join(' ');
export const INK = '#0C1322', AURUM = '#E0A43A', MUTED = '#535D70', RULE = '#CBD2DC', SURFACE = '#F7F8FA';
export const PAGE_W = 595.28, PAGE_H = 841.89, MARGIN = 48;

export class Layout {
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

export function wrap(s: string, font: Font, size: number, maxW: number): string[] {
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
export function mark(x: number, y: number, s: number): string {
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

export function wordmark(x: number, y: number, heightPt: number, colour: string): string {
  const k = heightPt / 28.4;
  return `q ${rgb(colour)} rg ${k.toFixed(4)} 0 0 ${k.toFixed(4)} ${x.toFixed(2)} ${y.toFixed(2)} cm ${WORDMARK_PATH} f Q`;
}

export function assemble(contents: string[], title: string, creator = 'THYRON'): Buffer {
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
  const info = add(`<< /Title ${pdfString(title)} /Producer (THYRON) /Creator ${pdfString(creator)} >>`);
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

