import { execFile } from 'node:child_process';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLATFORM_PROFILES } from '../accounts/platforms/profiles';

/**
 * The media library's file handling (M21; review items 153–154). Malware
 * safety comes from what THYRON accepts and never does:
 * - the type is read from the file's own bytes (magic numbers), never from
 *   the name or the declared type, and only JPEG, PNG, WebP, MP4, WebM and
 *   PDF are accepted (no SVG, HTML or scripts, which a browser would run);
 * - a PDF with active content (JavaScript, launch actions, embedded files,
 *   forms with scripts) is refused;
 * - the size is capped while the upload is read;
 * - files are never executed or opened by a viewer on the server: images
 *   and videos are decoded only by ffmpeg in a separate process, with no
 *   shell, no network protocols, a time limit and a private temporary
 *   directory, and re-encoded without their metadata (location, camera,
 *   author), which also minimises personal data;
 * - files are served back with their sniffed type, nosniff and a sandboxing
 *   content security policy.
 */
export type MediaKind = 'image' | 'video' | 'document';
export interface Sniffed { mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'video/mp4' | 'video/webm' | 'application/pdf'; kind: MediaKind }

export function sniff(b: Buffer): Sniffed | null {
  const at = (o: number, s: string) => b.length >= o + s.length && b.subarray(o, o + s.length).toString('latin1') === s;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', kind: 'image' };
  if (at(0, '\x89PNG\r\n\x1a\n')) return { mime: 'image/png', kind: 'image' };
  if (at(0, 'RIFF') && at(8, 'WEBP')) return { mime: 'image/webp', kind: 'image' };
  if (at(4, 'ftyp')) return { mime: 'video/mp4', kind: 'video' };
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { mime: 'video/webm', kind: 'video' };
  if (at(0, '%PDF-')) return { mime: 'application/pdf', kind: 'document' };
  return null;
}

/** Active content a PDF reader could run: refused (names may be written with #xx escapes, so those are decoded first). */
const PDF_ACTIVE = /\/(JavaScript|JS|Launch|EmbeddedFile|RichMedia|XFA|AA|OpenAction|SubmitForm|ImportData)\b/;
export function pdfIsPassive(b: Buffer): boolean {
  const text = b.toString('latin1').replace(/#([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  return !PDF_ACTIVE.test(text);
}

// ---------------------------------------------------------------- captions and subtitles
export interface Captions { vtt: string; cues: number }
const TIME = /^(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})$/;
const toMs = (t: string) => {
  const m = TIME.exec(t.trim());
  if (!m) return null;
  return ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(m[4]);
};
const fmt = (ms: number) => {
  const h = Math.floor(ms / 3_600_000); const m = Math.floor(ms / 60_000) % 60; const s = Math.floor(ms / 1000) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
};

/**
 * Parses WebVTT or SubRip captions into clean WebVTT: cue timings checked,
 * every markup tag and control character removed from the text (a caption
 * file is never a way to put markup into a player), at most 10 000 cues.
 */
export function parseCaptions(raw: Buffer): Captions | { error: string } {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { return { error: 'must be UTF-8 text' }; }
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  if (blocks[0]?.startsWith('WEBVTT')) blocks.shift();
  const cues: string[] = [];
  for (const block of blocks) {
    if (/^(NOTE|STYLE|REGION)\b/.test(block)) continue;
    const lines = block.split('\n');
    const ti = lines.findIndex((l) => l.includes('-->'));
    if (ti < 0 || ti > 1) return { error: `cue ${cues.length + 1} has no timing line` };
    const [a, rest] = lines[ti]!.split('-->');
    const start = toMs(a ?? '');
    const end = toMs((rest ?? '').trim().split(/\s+/)[0] ?? '');
    if (start === null || end === null || end <= start) return { error: `cue ${cues.length + 1} has an invalid timing` };
    // eslint-disable-next-line no-control-regex
    const body = lines.slice(ti + 1).map((l) => l.replace(/<[^>]*>/g, '').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').replace(/-->/g, '→').trim())
      .filter(Boolean).join('\n');
    if (body.length === 0) continue;
    if (body.length > 1000) return { error: `cue ${cues.length + 1} is too long` };
    cues.push(`${fmt(start)} --> ${fmt(end)}\n${body}`);
    if (cues.length > 10_000) return { error: 'at most 10 000 cues' };
  }
  if (cues.length === 0) return { error: 'has no cues' };
  return { vtt: `WEBVTT\n\n${cues.join('\n\n')}\n`, cues: cues.length };
}

// ---------------------------------------------------------------- signed delivery addresses
/**
 * A media file is reached by a platform only through an address that names
 * the object, its type and an expiry, signed with the deployment's key
 * (HMAC-SHA256). The address reveals no tenant data beyond the object's
 * hash-named reference and expires after MEDIA_DELIVERY_TTL_SECONDS.
 */
export interface DeliveryClaim { tenant: string; ref: string; mime: string; exp: number }
export function signDelivery(key: string, c: DeliveryClaim): string {
  const payload = Buffer.from(JSON.stringify({ t: c.tenant, r: c.ref, m: c.mime, e: c.exp })).toString('base64url');
  const sig = createHmac('sha256', key).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
export function verifyDelivery(key: string, token: string, nowSeconds: number): DeliveryClaim | null {
  const [payload, sig] = token.split('.');
  if (!payload || !sig || token.length > 2000) return null;
  const want = createHmac('sha256', key).update(payload).digest();
  let got: Buffer;
  try { got = Buffer.from(sig, 'base64url'); } catch { return null; }
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const o = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { t?: unknown; r?: unknown; m?: unknown; e?: unknown };
    if (typeof o.t !== 'string' || typeof o.r !== 'string' || typeof o.m !== 'string' || typeof o.e !== 'number') return null;
    if (o.e < nowSeconds) return null;
    return { tenant: o.t, ref: o.r, mime: o.m, exp: o.e };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- processing (the worker)
export interface Tools { ffmpeg: string; ffprobe: string; timeoutMs: number }
export interface Probe { width: number | null; height: number | null; durationMs: number | null; format: string }
export interface Rendition { target: string; mime: 'image/jpeg' | 'video/mp4'; width: number | null; height: number | null; bytes: Buffer }

/** The renditions made for every upload: the library's own ('web') and one per platform profile that publishes media of the kind. */
export function renditionTargets(kind: MediaKind): { target: string; maxWidth: number; maxHeight: number; maxSeconds?: number }[] {
  if (kind === 'document') return [];
  const out = [{ target: 'web', maxWidth: kind === 'image' ? 1600 : 1280, maxHeight: kind === 'image' ? 1600 : 1280 }];
  for (const p of PLATFORM_PROFILES) {
    const r = p.preview?.rendition;
    const takes = kind === 'image' ? (p.preview?.media.images ?? 0) : (p.preview?.media.videos ?? 0);
    if (r && takes > 0) out.push({ target: p.platformCode, maxWidth: r.maxWidth, maxHeight: r.maxHeight, ...(r.maxVideoSeconds ? { maxSeconds: r.maxVideoSeconds } : {}) });
  }
  return out;
}

function run(bin: string, args: string[], timeoutMs: number): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    // No shell; a clean environment; a time limit; bounded output.
    execFile(bin, args, { shell: false, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: { PATH: '/usr/bin:/bin' }, windowsHide: true },
      (err, stdout) => {
        if (!err) { resolve({ stdout: String(stdout) }); return; }
        const e = err as NodeJS.ErrnoException & { killed?: boolean };
        // The exit code when the tool ran to its end and refused; nothing when it was killed (time limit) or could not start.
        reject(Object.assign(new Error('the media tool failed'), typeof e.code === 'number' && !e.killed ? { exitCode: e.code } : {}));
      });
  });
}

const FORMATS: Record<string, RegExp> = {
  'image/jpeg': /(^|,)(image2|jpeg_pipe|mjpeg)(,|$)/, 'image/png': /(^|,)(png_pipe|image2|apng)(,|$)/, 'image/webp': /(^|,)(webp_pipe|webp|image2)(,|$)/,
  'video/mp4': /(^|,)(mov|mp4|m4a|3gp|3g2|mj2)(,|$)/, 'video/webm': /(^|,)(matroska|webm)(,|$)/,
};

/**
 * Measures the file, checks the decoder agrees with the sniffed type, and
 * makes the renditions. Throws (and the worker rejects the file or retries)
 * when the tools refuse it.
 */
/** The decoder refusing the file (a non-zero exit, not a time-out or a missing tool) rejects it for good. */
const refused = (e: unknown): never => { throw (e as { exitCode?: unknown }).exitCode !== undefined ? new MediaRejected('media.undecodable') : e; };

export async function processMedia(t: Tools, bytes: Buffer, sniffed: Sniffed): Promise<{ probe: Probe; renditions: Rendition[] }> {
  const dir = await mkdtemp(join(tmpdir(), 'thyron-media-'));
  try {
    const input = join(dir, 'in');
    await writeFile(input, bytes, { mode: 0o600 });
    const base = ['-v', 'error', '-protocol_whitelist', 'file'];
    const { stdout } = await run(t.ffprobe, [...base, '-show_entries', 'format=duration,format_name:stream=codec_type,width,height', '-of', 'json', input], t.timeoutMs)
      .catch(refused);
    const j = JSON.parse(stdout) as { format?: { duration?: string; format_name?: string }; streams?: { codec_type?: string; width?: number; height?: number }[] };
    const format = j.format?.format_name ?? '';
    if (!FORMATS[sniffed.mime]?.test(format)) throw new MediaRejected('media.type_mismatch');
    const v = j.streams?.find((s) => s.codec_type === 'video');
    if (!v) throw new MediaRejected('media.no_picture');
    const duration = sniffed.kind === 'video' && j.format?.duration ? Math.round(Number(j.format.duration) * 1000) : null;
    const probe: Probe = { width: v.width ?? null, height: v.height ?? null, durationMs: Number.isFinite(duration) ? duration : null, format };
    const renditions: Rendition[] = [];
    for (const r of renditionTargets(sniffed.kind)) {
      const out = join(dir, `${r.target}.${sniffed.kind === 'image' ? 'jpg' : 'mp4'}`);
      const scale = `scale='min(${r.maxWidth},iw)':'min(${r.maxHeight},ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2`;
      const common = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file', '-i', input, '-map_metadata', '-1', '-vf', scale];
      const args = sniffed.kind === 'image'
        ? [...common, '-frames:v', '1', '-q:v', '3', '-f', 'image2', '-y', out]
        : [...common, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart',
            ...(r.maxSeconds ? ['-t', String(r.maxSeconds)] : []), '-f', 'mp4', '-y', out];
      await run(t.ffmpeg, args, t.timeoutMs).catch(refused);
      const rb = await readFile(out);
      const m = await run(t.ffprobe, [...base, '-show_entries', 'stream=width,height', '-select_streams', 'v:0', '-of', 'json', out], t.timeoutMs);
      const s = (JSON.parse(m.stdout) as { streams?: { width?: number; height?: number }[] }).streams?.[0];
      renditions.push({ target: r.target, mime: sniffed.kind === 'image' ? 'image/jpeg' : 'video/mp4', width: s?.width ?? null, height: s?.height ?? null, bytes: rb });
    }
    return { probe, renditions };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The file is refused for good (not retried). */
export class MediaRejected extends Error {
  constructor(readonly code: string) { super(code); }
}
