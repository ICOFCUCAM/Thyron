import { Badge, Button, Checkbox, RadioGroup, Table, useI18n } from '@thyron/ui';
import { isApiError, type ApiClient } from '@thyron/web-core';
import { useEffect, useState } from 'react';

/** A course of the partner track, as the API sends it (the quiz never carries its answers). */
interface PartnerCourse {
  version_id: string; code: string; version: number; language: string; title: string; summary: string; estimated_minutes: number; pass_mark_pct: number;
  lessons: { id: string; title: string; body: string }[]; quiz: { id: string; question: string; options: string[] }[]; completed_lessons: string[]; completed_at: string | null;
}
interface PartnerCertificate { id: string; course_version_id: string; verification_code: string; holder_name: string; issued_at: string; revoked_at: string | null; course_title: string }
interface QuizResult { score_pct: number; passed: boolean; lessons_complete?: boolean; certificate_id?: string | null; verification_code?: string | null }

type Load = { kind: 'loading' } | { kind: 'off' } | { kind: 'failed' } | { kind: 'ready'; courses: PartnerCourse[]; certificates: PartnerCertificate[] };

/**
 * The academy's partner track (M22, review item 235): the courses a certified
 * partner's engineer takes, their own progress, the quiz graded by the API and
 * their certificates. Shown only where the deployment switches the track on
 * (ACADEMY_PARTNER_TRACK); otherwise the API answers 404 and nothing is shown.
 */
export function PartnerAcademy({ api }: { api: ApiClient }) {
  const { t, fmt } = useI18n();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    api.get('/partner-portal/academy', { signal: ctl.signal }).then(
      (d) => setLoad({ kind: 'ready', courses: d.courses as unknown as PartnerCourse[], certificates: d.certificates as unknown as PartnerCertificate[] }),
      (e: unknown) => { if (!ctl.signal.aborted) setLoad(isApiError(e) && e.status === 404 ? { kind: 'off' } : { kind: 'failed' }); });
    return () => ctl.abort();
  }, [api, nonce]);
  if (load.kind === 'off' || load.kind === 'loading') return null;
  if (load.kind === 'failed') return <section className="pp-panel" aria-labelledby="pp-academy"><h2 id="pp-academy">{t('pp.academy.title')}</h2><p>{t('pp.academy.failed')}</p></section>;
  async function pdf(c: PartnerCertificate) {
    const blob: unknown = await api.get('/partner-portal/academy/certificates/{certificateId}/pdf', { path: { certificateId: c.id } });
    const url = URL.createObjectURL(blob instanceof Blob ? blob : new Blob([blob as BlobPart], { type: 'application/pdf' }));
    const a = document.createElement('a'); a.href = url; a.download = `certificate-${c.verification_code}.pdf`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section className="pp-panel" aria-labelledby="pp-academy">
      <h2 id="pp-academy">{t('pp.academy.title')}</h2>
      <p className="pp-muted">{t('pp.academy.intro')}</p>
      {load.courses.length === 0 ? <p>{t('pp.academy.none')}</p> : load.courses.map((c) => <Course key={c.version_id} api={api} course={c} onChanged={() => setNonce((n) => n + 1)} />)}
      <Table caption={t('pp.academy.certificates')} rows={load.certificates} rowKey={(c) => c.id} empty={t('pp.academy.noCertificates')}
        columns={[
          { key: 'course', header: t('pp.academy.course'), rowHeader: true, cell: (c) => c.course_title },
          { key: 'issued', header: t('pp.academy.issued'), cell: (c) => fmt.date(c.issued_at) },
          { key: 'code', header: t('pp.academy.code'), cell: (c) => <code dir="ltr">{c.verification_code}</code> },
          { key: 'state', header: t('pp.status'), cell: (c) => (c.revoked_at ? <Badge tone="danger">{t('pp.academy.revoked')}</Badge> : <Badge tone="success">{t('pp.academy.valid')}</Badge>) },
          { key: 'pdf', header: t('pp.academy.pdf'), cell: (c) => <Button size="small" variant="secondary" onClick={() => void pdf(c)}>{t('pp.academy.download')}</Button> },
        ]} />
    </section>
  );
}

function Course({ api, course: c, onChanged }: { api: ApiClient; course: PartnerCourse; onChanged: () => void }) {
  const { t, fmt } = useI18n();
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [result, setResult] = useState<QuizResult | null>(null);
  const [failed, setFailed] = useState(false);
  async function lesson(id: string) {
    setFailed(false);
    try { await api.post('/partner-portal/academy/courses/{versionId}/lessons', { path: { versionId: c.version_id }, body: { lesson_id: id } }); onChanged(); } catch { setFailed(true); }
  }
  async function submit() {
    setFailed(false);
    try { setResult(await api.post('/partner-portal/academy/courses/{versionId}/quiz', { path: { versionId: c.version_id }, body: { answers } }) as QuizResult); onChanged(); } catch { setFailed(true); }
  }
  const done = new Set(c.completed_lessons);
  return (
    <article className="pp-course" lang={c.language} aria-labelledby={`pp-course-${c.version_id}`}>
      <h3 id={`pp-course-${c.version_id}`}>{c.title}</h3>
      <p>{c.summary}</p>
      <p className="pp-muted">{t('pp.academy.meta', { done: fmt.number(done.size), total: fmt.number(c.lessons.length), pass: fmt.number(c.pass_mark_pct) })}</p>
      <ol>
        {c.lessons.map((l) => (
          <li key={l.id}>
            <h4>{l.title}</h4>
            <p className="pp-prewrap">{l.body}</p>
            <Checkbox label={t('pp.academy.lessonDone', { lesson: l.title })} checked={done.has(l.id)} disabled={done.has(l.id)} onChange={() => void lesson(l.id)} />
          </li>
        ))}
      </ol>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} aria-label={t('pp.academy.quiz')}>
        {c.quiz.map((q) => (
          <RadioGroup key={q.id} label={q.question} value={answers[q.id] === undefined ? null : String(answers[q.id])} onChange={(v) => setAnswers((a) => ({ ...a, [q.id]: Number(v) }))}
            options={q.options.map((o, i) => ({ value: String(i), label: o }))} />
        ))}
        <Button type="submit" variant="primary" disabled={!c.quiz.every((q) => answers[q.id] !== undefined)}>{t('pp.academy.submit')}</Button>
      </form>
      <div aria-live="polite">
        {result && <p>{t(result.passed ? 'pp.academy.passed' : 'pp.academy.notPassed', { score: fmt.number(result.score_pct), pass: fmt.number(c.pass_mark_pct) })}
          {result.verification_code && <> <code dir="ltr">{result.verification_code}</code></>}</p>}
        {failed && <p>{t('pp.academy.failed')}</p>}
      </div>
    </article>
  );
}
