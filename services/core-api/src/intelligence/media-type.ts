/**
 * What an evidence object is, from its bytes (M21, review item 137). The
 * uploader's word is never used: the server sniffs the leading bytes, and
 * only the kinds below are ever shown in the viewer. Everything else,
 * including anything that could be active content (HTML, SVG, XML, scripts,
 * office documents with macros), is offered for download only, as
 * `application/octet-stream` in an attachment.
 */

export type ViewKind = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'web_capture' | 'download';

const startsWith = (b: Buffer, sig: number[], at = 0) => b.length >= at + sig.length && sig.every((x, i) => b[at + i] === x);
const ascii = (b: Buffer, at: number, s: string) => b.length >= at + s.length && b.toString('latin1', at, at + s.length) === s;

/** The media type the bytes show, or application/octet-stream. */
export function sniffMediaType(b: Buffer): string {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a')) return 'image/gif';
  if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) return 'image/webp';
  if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WAVE')) return 'audio/wav';
  if (ascii(b, 0, '%PDF-')) return 'application/pdf';
  if (ascii(b, 0, 'WARC/1.')) return 'application/warc';
  if (ascii(b, 4, 'ftyp')) {
    const brand = b.toString('latin1', 8, 12);
    if (/^M4A /.test(brand)) return 'audio/mp4';
    return 'video/mp4';
  }
  if (startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])) return 'video/webm';
  if (ascii(b, 0, 'OggS')) return 'audio/ogg';
  if (ascii(b, 0, 'ID3') || startsWith(b, [0xff, 0xfb]) || startsWith(b, [0xff, 0xf3]) || startsWith(b, [0xff, 0xf2])) return 'audio/mpeg';
  if (startsWith(b, [0x50, 0x4b, 0x03, 0x04])) return 'application/zip';
  if (isPlainText(b)) return looksLikeMarkup(b) ? 'text/html' : 'text/plain';
  return 'application/octet-stream';
}

/** UTF-8 text without control characters other than tab, newline and carriage return. */
export function isPlainText(b: Buffer): boolean {
  if (b.length === 0) return false;
  const sample = b.subarray(0, Math.min(b.length, 65536));
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(sample.length < b.length ? trimPartial(sample) : sample);
  } catch {
    return false;
  }
  return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text);
}

function trimPartial(b: Buffer): Buffer {
  let end = b.length;
  // Drop a UTF-8 sequence cut off by the sample.
  for (let i = 1; i <= 3 && end - i >= 0; i++) {
    const x = b[end - i]!;
    if ((x & 0xc0) === 0xc0) return b.subarray(0, end - i);
    if ((x & 0x80) === 0) break;
  }
  return b;
}

/** Text that a browser could treat as markup: never rendered, offered as a download. */
function looksLikeMarkup(b: Buffer): boolean {
  const head = b.subarray(0, 1024).toString('utf8').trimStart().toLowerCase();
  return /^<(!doctype|html|svg|\?xml|script|head|body|iframe|object|div|meta)\b/.test(head);
}

/** How the viewer shows a media type. */
export function viewKind(mediaType: string | null): ViewKind {
  switch (mediaType) {
    case 'image/png': case 'image/jpeg': case 'image/gif': case 'image/webp': return 'image';
    case 'video/mp4': case 'video/webm': return 'video';
    case 'audio/mpeg': case 'audio/mp4': case 'audio/ogg': case 'audio/wav': return 'audio';
    case 'application/pdf': return 'pdf';
    case 'text/plain': return 'text';
    case 'application/warc': return 'web_capture';
    default: return 'download';
  }
}

/**
 * The headers an evidence object is served with. Viewable kinds keep their
 * own (sniffed) type, inline; everything else is an octet-stream
 * attachment. Every response forbids sniffing, framing by other origins,
 * scripts and any other content (a sandboxing CSP), and caching.
 */
export function contentHeaders(mediaType: string | null, fileName: string, download: boolean): Record<string, string> {
  const kind = viewKind(mediaType);
  const inline = !download && kind !== 'download' && kind !== 'web_capture';
  const type = inline ? (kind === 'text' ? 'text/plain; charset=utf-8' : mediaType!) : 'application/octet-stream';
  const safeName = fileName.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120) || 'evidence';
  return {
    'Content-Type': type,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; media-src 'self'; object-src 'none'; frame-ancestors 'self'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'SAMEORIGIN',
  };
}

/** A file extension for a media type, for downloads. */
export function extensionOf(mediaType: string | null): string {
  return ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm',
    'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'application/pdf': 'pdf', 'text/plain': 'txt',
    'application/warc': 'warc', 'text/html': 'html.txt', 'application/zip': 'zip' } as Record<string, string>)[mediaType ?? ''] ?? 'bin';
}
