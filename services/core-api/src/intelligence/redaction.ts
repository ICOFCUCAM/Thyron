import { z } from 'zod';
import { ApiProblem } from '../http/problem';
import { isPlainText, sniffMediaType } from './media-type';
import { decodePng, encodePng, PngError } from './png';

/**
 * Redaction for disclosure (M21, review item 139). A redaction never
 * touches the original: it reads the original's bytes and returns new
 * bytes, which become a new, derived evidence item (migration 0046); the
 * original keeps its hash and records the redaction in its custody.
 *
 *   * Text: each span (by character offset) is replaced by the same number
 *     of full blocks (U+2588), so offsets elsewhere keep their meaning.
 *   * PNG images: each rectangle is filled with opaque black; the image is
 *     re-encoded without any ancillary chunk (no metadata survives).
 *
 * Anything else is refused (422 evidence.redaction_unsupported): a format
 * the server cannot rewrite exactly is never "redacted" by appearance only.
 */
const reason = z.string().trim().min(3).max(300);
export const RedactionSpec = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('text'),
    spans: z.array(z.strictObject({ start: z.number().int().min(0), end: z.number().int().min(1), reason })).min(1).max(500),
  }),
  z.strictObject({
    kind: z.literal('image'),
    regions: z.array(z.strictObject({ x: z.number().int().min(0), y: z.number().int().min(0), width: z.number().int().min(1), height: z.number().int().min(1), reason }))
      .min(1).max(200),
  }),
]);
export type RedactionSpec = z.infer<typeof RedactionSpec>;

export const BLOCK = '\u2588';

const unsupported = (detail: string) => new ApiProblem(422, 'evidence.redaction_unsupported', 'This evidence cannot be redacted', detail);
const invalid = (detail: string) => new ApiProblem(422, 'evidence.redaction_invalid', 'The redaction does not fit the evidence', detail);

/** The redacted bytes and their media type. The original buffer is never written to. */
export function redact(original: Buffer, spec: RedactionSpec): { bytes: Buffer; mediaType: string } {
  const media = sniffMediaType(original);
  if (spec.kind === 'text') {
    if (media !== 'text/plain' || !isPlainText(original)) throw unsupported('text redaction applies to plain text evidence only');
    const chars = Array.from(original.toString('utf8'));
    const spans = [...spec.spans].sort((a, b) => a.start - b.start);
    for (const s of spans) {
      if (s.end <= s.start || s.end > chars.length) throw invalid(`the span ${s.start}–${s.end} is outside the text (${chars.length} characters)`);
    }
    const out = chars.slice();
    for (const s of spans) for (let i = s.start; i < s.end; i++) if (out[i] !== '\n' && out[i] !== '\r') out[i] = BLOCK;
    return { bytes: Buffer.from(out.join(''), 'utf8'), mediaType: 'text/plain' };
  }
  if (media !== 'image/png') throw unsupported('image redaction applies to PNG images only');
  let img;
  try {
    img = decodePng(original);
  } catch (e) {
    throw unsupported(e instanceof PngError ? e.message : 'the image cannot be read');
  }
  const pixels = Buffer.from(img.pixels);   // a copy: the decoded original stays as it was
  for (const r of spec.regions) {
    if (r.x + r.width > img.width || r.y + r.height > img.height) {
      throw invalid(`the region at ${r.x},${r.y} (${r.width}×${r.height}) is outside the image (${img.width}×${img.height})`);
    }
    for (let y = r.y; y < r.y + r.height; y++) {
      for (let x = r.x; x < r.x + r.width; x++) {
        const at = (y * img.width + x) * img.channels;
        for (let k = 0; k < img.channels; k++) pixels[at + k] = 0;
        if (img.channels === 2 || img.channels === 4) pixels[at + img.channels - 1] = 255;
      }
    }
  }
  return { bytes: encodePng({ ...img, pixels }), mediaType: 'image/png' };
}

/** What the custody record and the derived item say was redacted: positions and reasons, never the redacted content. */
export function redactionDetail(spec: RedactionSpec, originalSha256: string): Record<string, unknown> {
  return spec.kind === 'text'
    ? { kind: 'text', original_sha256: originalSha256, spans: spec.spans.map(({ start, end, reason }) => ({ start, end, reason })) }
    : { kind: 'image', original_sha256: originalSha256, regions: spec.regions.map(({ x, y, width, height, reason }) => ({ x, y, width, height, reason })) };
}
