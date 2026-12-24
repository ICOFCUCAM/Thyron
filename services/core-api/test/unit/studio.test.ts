import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as Y from 'yjs';
import { checkUpdate, docFrom, mergeState, readDocument, seedUpdate } from '../../src/studio/collab';
import { claimsOf, DocumentSchema, fromPlain, linksOf, mediaOf, parseDocument, renderPlain, type ContentDocument } from '../../src/studio/document';
import { MediaRejected, parseCaptions, pdfIsPassive, processMedia, renditionTargets, signDelivery, sniff, verifyDelivery } from '../../src/studio/media';
import { previewFor, type PreviewInput } from '../../src/studio/previews';
import { checkStyle, StyleRules } from '../../src/studio/style';

const doc = (blocks: unknown[]) => ({ type: 'doc', schema: 1, blocks });
const t = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });

describe('the structured document (sanitised, never HTML)', () => {
  const good = doc([
    { id: 'h1', type: 'heading', level: 1, text: [t('Water notice')] },
    { id: 'p1', type: 'paragraph', text: [t('Supply returns on Monday. ', [{ type: 'claim', claim_id: 'c-0001' }]), t('Details', [{ type: 'link', href: 'https://example.org/notice' }]),
      { type: 'footnote_ref', ref: 'f1' }] },
    { id: 'l1', type: 'list_item', list: 'bullet', text: [t('Boil water')] },
    { id: 'tb', type: 'table', header_row: true, rows: [[[t('Area')], [t('Day')]], [[t('North')], [t('Monday')]]] },
    { id: 'm1', type: 'media', media_id: '11111111-1111-4111-8111-111111111111', alt: 'A tap', caption: 'The new tap' },
    { id: 'f1', type: 'footnote', text: [t('Source: the utility')] },
  ]);

  it('accepts headings, lists, links, tables, media and footnotes and renders plain text', () => {
    const d = parseDocument(good);
    const plain = renderPlain(d);
    expect(plain).toContain('Water notice');
    expect(plain).toContain('Area');
    expect(claimsOf(d)).toEqual([{ claim_id: 'c-0001', text: 'Supply returns on Monday. ' }]);
    expect(mediaOf(d)).toEqual(['11111111-1111-4111-8111-111111111111']);
    expect(linksOf(d)).toEqual(['https://example.org/notice']);
  });

  it('refuses raw HTML fields, script links and unknown block types', () => {
    expect(DocumentSchema.safeParse(doc([{ id: 'p1', type: 'paragraph', text: [t('x')], html: '<b>x</b>' }])).success).toBe(false);
    expect(DocumentSchema.safeParse(doc([{ id: 'p1', type: 'html', value: '<script>alert(1)</script>' }])).success).toBe(false);
    for (const href of ['javascript:alert(1)', 'http://example.org', 'data:text/html,<b>', 'https://exa mple.org', 'https://x.org/"onmouseover']) {
      expect(DocumentSchema.safeParse(doc([{ id: 'p1', type: 'paragraph', text: [t('x', [{ type: 'link', href }])] }])).success).toBe(false);
    }
    expect(DocumentSchema.safeParse(doc([{ id: 'p1', type: 'paragraph', text: [t('x', [{ type: 'link', href: 'mailto:press@example.org' }])] }])).success).toBe(true);
  });

  it('removes control characters and bidirectional overrides from text', () => {
    const d = parseDocument(doc([{ id: 'p1', type: 'paragraph', text: [t('safe\u202Etxt.exe\u0007 text')] }]));
    expect(renderPlain(d)).toBe('safetxt.exe text');
  });

  it('refuses duplicate block ids, a footnote reference to nothing and a media block without alternative text', () => {
    expect(DocumentSchema.safeParse(doc([{ id: 'p1', type: 'paragraph', text: [t('a')] }, { id: 'p1', type: 'paragraph', text: [t('b')] }])).success).toBe(false);
    expect(DocumentSchema.safeParse(doc([{ id: 'p1', type: 'paragraph', text: [{ type: 'footnote_ref', ref: 'nope' }] }])).success).toBe(false);
    expect(DocumentSchema.safeParse(doc([{ id: 'm1', type: 'media', media_id: '11111111-1111-4111-8111-111111111111', alt: '' }])).success).toBe(false);
  });

  it('turns plain text into paragraphs', () => {
    const d = fromPlain('One.\n\nTwo.');
    expect(d.blocks.map((b) => b.type)).toEqual(['paragraph', 'paragraph']);
    expect(renderPlain(d)).toBe('One.\n\nTwo.');
  });
});

describe('co-editing (Yjs)', () => {
  const base: ContentDocument = parseDocument(doc([{ id: 'p1', type: 'paragraph', text: [t('Hello')] }]));

  it('merges concurrent edits by two editors on different replicas into one document', () => {
    const seed = seedUpdate(base);
    const a = docFrom(mergeState(null, [seed]));
    const b = docFrom(mergeState(null, [seed]));
    const before = Y.encodeStateVector(a);
    const ta = ((a.getArray('blocks').get(0) as Y.Map<unknown>).get('text')) as Y.Text;
    ta.insert(5, ' world');
    const ua = Y.encodeStateAsUpdate(a, before);
    const tb = ((b.getArray('blocks').get(0) as Y.Map<unknown>).get('text')) as Y.Text;
    tb.insert(0, 'Oh, ');
    const ub = Y.encodeStateAsUpdate(b, before);
    // Applied in either order the result is the same.
    const one = readDocument(docFrom(mergeState(null, [seed, ua, ub])));
    const two = readDocument(docFrom(mergeState(null, [seed, ub, ua])));
    expect(renderPlain(one)).toBe('Oh, Hello world');
    expect(two).toEqual(one);
  });

  it('refuses an update that is not Yjs or is too large', () => {
    const state = mergeState(null, [seedUpdate(base)]);
    expect(checkUpdate(state, Buffer.from('not an update')).ok).toBe(false);
    expect(checkUpdate(state, new Uint8Array(256 * 1024 + 1)).ok).toBe(false);
  });
});

describe('style checks (deterministic)', () => {
  const rules = StyleRules.parse({ max_sentence_words: 8, max_heading_chars: 20, avoid: [{ term: 'utilise', instead: 'use', severity: 'error' }],
    require: { en: ['Contact the press office'] }, max_lix: { en: 40 } });
  const d = parseDocument(doc([
    { id: 'h1', type: 'heading', level: 1, text: [t('A heading that is far too long for the guide')] },
    { id: 'p1', type: 'paragraph', text: [t('We will utilise every available pump across the whole district this week.')] },
  ]));

  it('finds long sentences and headings, avoided words and missing required phrases, with offsets', () => {
    const r = checkStyle(d, 'en', rules);
    const kinds = r.issues.map((i) => i.rule);
    expect(kinds).toEqual(expect.arrayContaining(['sentence_length', 'heading_length', 'avoid', 'require']));
    const avoid = r.issues.find((i) => i.rule === 'avoid')!;
    expect(avoid).toMatchObject({ block_id: 'p1', quote: 'utilise', instead: 'use', severity: 'error', start: 8, end: 15 });
    expect(r.errors).toBeGreaterThanOrEqual(1);
    expect(checkStyle(d, 'en', rules)).toEqual(r);
  });

  it('applies language rules only to the languages they name', () => {
    const r = checkStyle(d, 'fr', rules);
    expect(r.issues.some((i) => i.rule === 'require' || i.rule === 'readability')).toBe(false);
  });
});

describe('platform previews', () => {
  const base: PreviewInput = {
    account: { id: 'a1', platform_code: 'x', display_name: 'Ministry', connection_status: 'connected' },
    version: { title: null, body: 'x'.repeat(300), ai_generated: false, disclosure_label: null, document: null },
    media: [], capabilities: { maxTextLength: 280, lookup: true, takedown: true },
  };

  it('says when the text is too long, the account is not connected or no connector is configured', () => {
    const p = previewFor(base);
    expect(p.problems.map((x) => x.code)).toContain('too_long');
    expect(previewFor({ ...base, account: { ...base.account, connection_status: 'expired' } }).problems.map((x) => x.code)).toContain('not_connected');
    expect(previewFor({ ...base, capabilities: null }).problems.map((x) => x.code)).toContain('no_connector');
  });

  it('requires media on a platform that publishes only media and shows phone and desktop', () => {
    const p = previewFor({ ...base, account: { ...base.account, platform_code: 'instagram' }, version: { ...base.version, body: 'Short' },
      capabilities: { maxTextLength: 2200, lookup: false, takedown: false, requiresMedia: true } });
    expect(p.problems.map((x) => x.code)).toContain('media_required');
    expect(p.devices.map((d) => d.device)).toEqual(['phone', 'desktop']);
    const ok = previewFor({ ...base, account: { ...base.account, platform_code: 'instagram' }, version: { ...base.version, body: 'Short' },
      media: [{ media_id: 'm1', kind: 'image', alt: 'A tap' }], capabilities: { maxTextLength: 2200, lookup: false, takedown: false, requiresMedia: true } });
    expect(ok.problems.filter((x) => x.blocking)).toEqual([]);
    expect(ok.media[0]!.published).toBe(true);
  });
});

describe('media safety', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  it('reads the type from the bytes, not the name or the declared type', () => {
    expect(sniff(png)).toEqual({ mime: 'image/png', kind: 'image' });
    expect(sniff(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniff(Buffer.from('<html><script>alert(1)</script>'))).toBeNull();
    expect(sniff(Buffer.from('MZ\x90\x00executable'))).toBeNull();
    expect(sniff(Buffer.from('%PDF-1.7\n'))).toEqual({ mime: 'application/pdf', kind: 'document' });
  });

  it('refuses a PDF with scripts, actions or embedded files', () => {
    expect(pdfIsPassive(Buffer.from('%PDF-1.7\n1 0 obj << /Type /Page >> endobj\n%%EOF'))).toBe(true);
    for (const bad of ['/JavaScript', '/JS (x)', '/OpenAction', '/Launch', '/EmbeddedFile', '/AA <<', '/RichMedia']) {
      expect(pdfIsPassive(Buffer.from(`%PDF-1.7\n1 0 obj << ${bad} >> endobj`))).toBe(false);
    }
  });

  it('turns SubRip and WebVTT into clean WebVTT without markup, and refuses bad timings', () => {
    const srt = parseCaptions(Buffer.from('1\n00:00:01,000 --> 00:00:02,500\n<b>Hello</b> <script>x</script>world\n\n'));
    expect(srt).toEqual({ vtt: 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nHello xworld\n', cues: 1 });
    expect('error' in parseCaptions(Buffer.from('WEBVTT\n\n00:00:05.000 --> 00:00:02.000\nBackwards\n'))).toBe(true);
    expect('error' in parseCaptions(Buffer.from('nothing here'))).toBe(true);
  });

  it('signs delivery addresses that expire and cannot be altered', () => {
    const key = 'k'.repeat(40);
    const claim = { tenant: 't1', ref: 'media/1', mime: 'image/jpeg', exp: 2000 };
    const tok = signDelivery(key, claim);
    expect(verifyDelivery(key, tok, 1000)).toEqual(claim);
    expect(verifyDelivery(key, tok, 2001)).toBeNull();
    expect(verifyDelivery('x'.repeat(40), tok, 1000)).toBeNull();
    const [body, sig] = tok.split('.');
    const forged = Buffer.from(JSON.stringify({ ...claim, ref: 'evidence/secret' })).toString('base64url');
    expect(verifyDelivery(key, `${forged}.${sig}`, 1000)).toBeNull();
    expect(body).toBeTruthy();
  });

  it('makes a web rendition and one per platform that publishes images', () => {
    const targets = renditionTargets('image').map((r) => r.target);
    expect(targets[0]).toBe('web');
    expect(targets).toEqual(expect.arrayContaining(['instagram']));
    expect(renditionTargets('document')).toEqual([]);
  });

  const tools = existsSync('/usr/bin/ffmpeg') && existsSync('/usr/bin/ffprobe') ? { ffmpeg: '/usr/bin/ffmpeg', ffprobe: '/usr/bin/ffprobe', timeoutMs: 60_000 } : null;
  (tools ? it : it.skip)('processes a real image with ffmpeg: measured, metadata removed, renditions made; a disguised file is rejected', async () => {
    const img = execFileSync(tools!.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=2400x1200', '-frames:v', '1', '-metadata', 'comment=GPS secret',
      '-f', 'image2', '-c:v', 'png', 'pipe:1']);
    const out = await processMedia(tools!, img, sniff(img)!);
    expect(out.probe).toMatchObject({ width: 2400, height: 1200 });
    const web = out.renditions.find((r) => r.target === 'web')!;
    expect(web).toMatchObject({ mime: 'image/jpeg', width: 1600, height: 800 });
    expect(web.bytes.includes(Buffer.from('GPS secret'))).toBe(false);
    const fake = Buffer.concat([png, Buffer.from('this is not really an image')]);
    await expect(processMedia(tools!, fake, sniff(fake)!)).rejects.toThrow();
    await expect(processMedia(tools!, fake, sniff(fake)!)).rejects.not.toBeInstanceOf(TypeError);
    expect(MediaRejected).toBeDefined();
  }, 60_000);
});
