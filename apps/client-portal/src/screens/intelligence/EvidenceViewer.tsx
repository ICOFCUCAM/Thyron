import { Badge, Button, Form, Table, TextArea, TextField, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useEffect, useRef, useState } from 'react';
import { Facts, Id, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { Case, EvidenceItem, EvidenceView } from '../../lib/types.js';
import { saveBlob } from './CaseWorkbench.js';
import { useAction } from './common.js';
import { StoredIn } from '../trust/explain.js';

/** The media types shown in the page: only those the browser renders without running anything. */
export const INLINE_TYPES: Readonly<Record<'image' | 'video' | 'audio', readonly string[]>> = {
  image: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
  video: ['video/mp4', 'video/webm', 'video/ogg'],
  audio: ['audio/wav', 'audio/mpeg', 'audio/ogg', 'audio/webm'],
};

type WarcRecord = NonNullable<EvidenceView['warc_records']>[number];

/**
 * The evidence viewer (M21; review item 138). The bytes come through the
 * API, which re-checks the hash and records the access in custody. Images,
 * audio and video are shown from an in-memory copy typed by the server's
 * sniffing; plain text is shown as text. HTML, SVG, PDF, office documents
 * and web captures are never rendered in the page: a web capture lists its
 * archived records, and anything else is offered as a download.
 */
export function EvidenceViewer({ c, item, onRedacted }: { c: Case; item: EvidenceItem; onRedacted: () => void }) {
  const { t, fmt } = useI18n();
  const { api, can } = useSession();
  const view = useQuery((signal) => api.get('/intelligence/evidence/{evidenceId}/view', { path: { evidenceId: item.id }, signal }), [item.id]);
  const [shown, setShown] = useState<{ kind: string; url?: string; text?: string } | null>(null);
  const load = useAction();
  const dl = useAction();
  const urlRef = useRef<string | null>(null);
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);
  useEffect(() => { setShown(null); }, [item.id]);
  const v = view.data;
  async function show() {
    if (!v) return;
    await load.run(async () => {
      const blob = await api.get('/intelligence/evidence/{evidenceId}/content', { path: { evidenceId: item.id } }) as unknown as Blob;
      if (v.view_kind === 'text') { setShown({ kind: 'text', text: await blob.text() }); return; }
      const kind = v.view_kind as 'image' | 'video' | 'audio';
      const type = v.media_type ?? '';
      if (!INLINE_TYPES[kind]?.includes(type)) { setShown({ kind: 'download' }); return; }
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = URL.createObjectURL(new Blob([blob], { type }));
      setShown({ kind, url: urlRef.current });
    });
  }
  async function download() {
    await dl.run(async () => {
      saveBlob(v?.file_name ?? item.evidence_number, await api.get('/intelligence/evidence/{evidenceId}/content', { path: { evidenceId: item.id }, query: { download: 'true' } }) as unknown as Blob);
    });
  }
  if (view.error) return <ProblemNotice error={view.error} />;
  if (!v) return null;
  const inline = v.view_kind === 'image' || v.view_kind === 'video' || v.view_kind === 'audio' || v.view_kind === 'text';
  const records: Column<WarcRecord>[] = [
    { key: 'type', header: t('app.intel.viewer.recordType'), rowHeader: true, cell: (r) => r.type },
    { key: 'uri', header: t('app.intel.viewer.target'), cell: (r) => (r.targetUri ? <code dir="ltr" className="cp-id">{r.targetUri}</code> : '') },
    { key: 'status', header: t('app.intel.viewer.httpStatus'), cell: (r) => (r.httpStatus ?? '') },
    { key: 'ctype', header: t('app.intel.viewer.contentType'), cell: (r) => <code dir="ltr">{r.httpContentType ?? r.contentType ?? ''}</code> },
    { key: 'length', header: t('app.intel.viewer.length'), cell: (r) => fmt.number(r.length) },
  ];
  return (
    <section className="cp-panel" aria-labelledby="cp-viewer">
      <h2 id="cp-viewer">{t('app.intel.viewer.title', { number: item.evidence_number })}</h2>
      <Facts items={[
        [t('app.intel.viewer.kind'), t(`app.intel.viewer.kinds.${v.view_kind}`)],
        [t('app.intel.viewer.mediaType'), <code dir="ltr">{v.media_type ?? '—'}</code>],
        [t('app.intel.evidence.sha256'), <code dir="ltr" className="cp-id cp-break">{v.sha256}</code>],
        [t('app.intel.evidence.size'), fmt.number(v.size_bytes)],
        [t('app.trust.residency.storedIn'), <StoredIn type="evidence" id={item.id} />],
        !!v.derived_from && [t('app.intel.viewer.derivedFrom'), <><Id value={v.derived_from} /> <Badge tone="info">{t('app.intel.viewer.redactedCopy')}</Badge></>],
        (v.derived_copies ?? []).length > 0 && [t('app.intel.viewer.copies'), (v.derived_copies ?? []).map((d) => d.evidence_number).join(', ')],
      ]} />
      <p className="cp-muted">{t('app.intel.viewer.safety')}</p>
      {load.error !== null && <ProblemNotice error={load.error} />}
      {dl.error !== null && <ProblemNotice error={dl.error} />}
      <div className="cp-row">
        {inline && !shown && <Button variant="primary" loading={load.busy} onClick={() => void show()}>{t('app.intel.viewer.show')}</Button>}
        <Button loading={dl.busy} onClick={() => void download()}>{t('app.intel.viewer.download')}</Button>
      </div>
      {shown?.kind === 'image' && <img className="cp-evidence-media" src={shown.url} alt={t('app.intel.viewer.imageAlt', { number: item.evidence_number })} referrerPolicy="no-referrer" />}
      {shown?.kind === 'video' && <video className="cp-evidence-media" src={shown.url} controls preload="metadata" aria-label={t('app.intel.viewer.mediaLabel', { number: item.evidence_number })} />}
      {shown?.kind === 'audio' && <audio src={shown.url} controls preload="metadata" aria-label={t('app.intel.viewer.mediaLabel', { number: item.evidence_number })} />}
      {shown?.kind === 'text' && (
        <pre className="cp-evidence-text" tabIndex={0} aria-label={t('app.intel.viewer.textLabel', { number: item.evidence_number })} dir="auto">{shown.text}</pre>
      )}
      {shown?.kind === 'download' && <p role="note">{t('app.intel.viewer.notInline')}</p>}
      {v.view_kind === 'web_capture' && (
        <>
          <p className="cp-muted">{t('app.intel.viewer.warcHelp')}</p>
          {(v.warc_digest_failures ?? []).length > 0
            ? <p role="alert"><Badge tone="danger">{t('app.intel.viewer.warcBroken', { count: (v.warc_digest_failures ?? []).length })}</Badge></p>
            : <p><Badge tone="success">{t('app.intel.viewer.warcIntact')}</Badge></p>}
          <Table caption={t('app.intel.viewer.records')} columns={records} rows={v.warc_records ?? []} rowKey={(r) => r.id} />
        </>
      )}
      {(v.view_kind === 'pdf' || v.view_kind === 'download') && <p role="note">{t('app.intel.viewer.notInline')}</p>}
      {can('redactEvidence') && c.status === 'open' && c.my_access !== 'read' && !v.derived_from && (v.view_kind === 'text' || v.media_type === 'image/png') && (
        <Redact item={item} kind={v.view_kind === 'text' ? 'text' : 'image'} text={shown?.kind === 'text' ? shown.text ?? '' : null} onDone={onRedacted} />
      )}
    </section>
  );
}

/** A redacted copy: text spans chosen by selecting them in the text, or rectangles of a PNG image. The original never changes. */
function Redact({ item, kind, text, onDone }: { item: EvidenceItem; kind: 'text' | 'image'; text: string | null; onDone: () => void }) {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [spans, setSpans] = useState<{ start: number; end: number; reason: string }[]>([]);
  const [regions, setRegions] = useState<{ x: number; y: number; width: number; height: number; reason: string }[]>([]);
  const [rect, setRect] = useState({ x: '', y: '', width: '', height: '' });
  const [why, setWhy] = useState('');
  const [number, setNumber] = useState(`${item.evidence_number}-R1`);
  const [reason, setReason] = useState('');
  const act = useAction();
  const errors = useFormErrors(act.error, { evidence_number: 'cp-rd-number', reason: 'cp-rd-reason', redaction: 'cp-rd-why' },
    { redaction: act.error === 'local' ? t('app.intel.redact.nothing') : undefined });
  function addSelection() {
    const sel = window.getSelection();
    const pre = document.querySelector('.cp-evidence-text');
    if (!sel || !pre || sel.rangeCount === 0 || text === null) return;
    const r = sel.getRangeAt(0);
    if (!pre.contains(r.startContainer) || !pre.contains(r.endContainer)) return;
    const before = document.createRange();
    before.selectNodeContents(pre); before.setEnd(r.startContainer, r.startOffset);
    const start = before.toString().length;
    const end = start + r.toString().length;
    if (end > start && why.trim().length >= 3) { setSpans([...spans, { start, end, reason: why.trim() }]); sel.removeAllRanges(); }
  }
  function addRegion() {
    const n = { x: Number(rect.x), y: Number(rect.y), width: Number(rect.width), height: Number(rect.height) };
    if (Object.values(n).every((x) => Number.isInteger(x) && x >= 0) && n.width > 0 && n.height > 0 && why.trim().length >= 3) {
      setRegions([...regions, { ...n, reason: why.trim() }]); setRect({ x: '', y: '', width: '', height: '' });
    }
  }
  async function submit() {
    if ((kind === 'text' ? spans.length : regions.length) === 0) { act.setError('local'); return; }
    if (await act.run(async () => {
      await api.post('/intelligence/evidence/{evidenceId}/redactions', { path: { evidenceId: item.id }, body: {
        evidence_number: number.trim(), description: t('app.intel.redact.description', { number: item.evidence_number }), reason: reason.trim(),
        redaction: kind === 'text' ? { kind: 'text', spans } : { kind: 'image', regions } } as never });
    })) { toast.show({ message: t('app.intel.redact.done'), tone: 'success' }); setSpans([]); setRegions([]); onDone(); }
  }
  const count = kind === 'text' ? spans.length : regions.length;
  return (
    <Form onSubmit={() => void submit()} errors={errors} aria-labelledby="cp-rd-new">
      <h3 id="cp-rd-new">{t('app.intel.redact.title')}</h3>
      <p className="cp-muted">{t(kind === 'text' ? 'app.intel.redact.textHelp' : 'app.intel.redact.imageHelp')}</p>
      <TextField id="cp-rd-why" label={t('app.intel.redact.why')} hint={t('app.intel.redact.whyHint')} value={why} error={errors.fieldError('redaction')} onChange={(e) => setWhy(e.target.value)} />
      {kind === 'text'
        ? <Button onClick={addSelection} disabled={text === null}>{t('app.intel.redact.addSelection')}</Button>
        : (
          <div className="cp-row">
            {(['x', 'y', 'width', 'height'] as const).map((k) => (
              <TextField key={k} id={`cp-rd-${k}`} label={t(`app.intel.redact.${k}`)} type="number" min={0} dir="ltr" value={rect[k]} onChange={(e) => setRect({ ...rect, [k]: e.target.value })} />
            ))}
            <Button onClick={addRegion}>{t('app.intel.redact.addRegion')}</Button>
          </div>
        )}
      <p role="status">{t('app.intel.redact.count', { count: fmt.number(count) })}</p>
      <TextField id="cp-rd-number" label={t('app.intel.redact.number')} required dir="ltr" value={number} error={errors.fieldError('evidence_number')} onChange={(e) => setNumber(e.target.value)} />
      <TextArea id="cp-rd-reason" label={t('app.intel.redact.reason')} hint={t('app.intel.redact.reasonHint')} required rows={2} value={reason} error={errors.fieldError('reason')} onChange={(e) => setReason(e.target.value)} />
      <Button variant="primary" type="submit" loading={act.busy}>{t('app.intel.redact.make')}</Button>
    </Form>
  );
}
