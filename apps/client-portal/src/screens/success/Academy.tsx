import { Badge, Button, Checkbox, Form, RadioGroup, Table, TextField, useI18n, useToast, Wordmark } from '@thyron/ui';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { AppLink, DataCard, Facts, Loading, Page, ProblemNotice } from '../../app/components.js';
import { useRuntime } from '../../app/context.js';
import { useSession } from '../../app/session.js';
import { useQuery } from '../../lib/async.js';
import type { AcademyCourse, AcademyCourseDetail, AcademyQuizResult, CertificateVerification } from '../../lib/types.js';
import { When } from '../shared.js';
import { savePdf } from './pdf.js';

/**
 * The training academy (M22, review item 234): published courses of the
 * customer track in the member's languages, each person's own progress,
 * quizzes graded by the API (the key never reaches the browser) and
 * certificates with a verification code. Off unless the country switches
 * `training_academy` on; certificates already issued always verify.
 */
export function AcademyScreen() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const courses = useQuery((signal) => api.get('/academy/courses', { signal }), []);
  const certificates = useQuery((signal) => api.get('/academy/certificates', { signal }), []);
  return (
    <Page title={t('app.academy.title')} intro={t('app.academy.intro')} ready={courses.data !== undefined}>
      <div className="cp-stack">
        <DataCard title={t('app.academy.courses')} query={courses}>
          {(c) => !c.enabled ? <p className="cp-notice">{t('app.academy.off')}</p> : c.courses.length === 0 ? <p className="cp-muted">{t('app.academy.noCourses')}</p> : (
            <ul className="cp-cards">
              {c.courses.map((x: AcademyCourse) => (
                <li key={x.version_id} className="cp-panel" lang={x.language}>
                  <h3><AppLink to={`/academy/${x.version_id}`}>{x.title}</AppLink></h3>
                  <p>{x.summary}</p>
                  <p className="cp-muted">{t('app.academy.meta', { lessons: fmt.number(x.lessons ?? 0), minutes: fmt.number(x.estimated_minutes ?? 0), pass: fmt.number(x.pass_mark_pct ?? 0) })}</p>
                  <p>{x.certificate_id ? <Badge tone="success">{t('app.academy.certified')}</Badge>
                    : x.completed_lessons && x.completed_lessons.length > 0 ? <Badge tone="info">{t('app.academy.started', { done: fmt.number(x.completed_lessons.length), total: fmt.number(x.lessons ?? 0) })}</Badge>
                      : <Badge tone="neutral">{t('app.academy.notStarted')}</Badge>}</p>
                  {(x.languages_in_review ?? []).length > 0 && <p className="cp-muted">{t('app.academy.inReview', { languages: fmt.list((x.languages_in_review ?? []).map((l) => fmt.displayName(l, 'language'))) })}</p>}
                </li>
              ))}
            </ul>
          )}
        </DataCard>
        <DataCard title={t('app.academy.certificates')} query={certificates}>
          {(rows) => <Certificates rows={rows} />}
        </DataCard>
      </div>
    </Page>
  );
}

function Certificates({ rows }: { rows: readonly { id: string; course_title?: string; verification_code: string; holder_name: string; issued_at: string; revoked_at?: string | null }[] }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [error, setError] = useState<unknown>(null);
  async function download(id: string, code: string) {
    setError(null);
    try { savePdf(await api.get('/academy/certificates/{certificateId}/pdf', { path: { certificateId: id } }), `certificate-${code}.pdf`); } catch (e) { setError(e); }
  }
  return (
    <>
      <Table caption={t('app.academy.certificates')} rows={rows} rowKey={(r) => r.id} empty={t('app.academy.noCertificates')}
        columns={[
          { key: 'course', header: t('app.academy.course'), rowHeader: true, cell: (r) => r.course_title ?? '' },
          { key: 'holder', header: t('app.academy.holder'), cell: (r) => r.holder_name },
          { key: 'issued', header: t('app.academy.issued'), cell: (r) => <When value={r.issued_at} /> },
          { key: 'code', header: t('app.academy.code'), cell: (r) => <code dir="ltr">{r.verification_code}</code> },
          { key: 'state', header: t('app.academy.state'), cell: (r) => (r.revoked_at ? <Badge tone="danger">{t('app.academy.revoked')}</Badge> : <Badge tone="success">{t('app.academy.valid')}</Badge>) },
          { key: 'pdf', header: t('app.academy.pdf'), cell: (r) => <Button size="small" variant="secondary" onClick={() => void download(r.id, r.verification_code)}>{t('app.academy.downloadPdf')}</Button> },
        ]} />
      {error !== null && <ProblemNotice error={error} />}
    </>
  );
}

/** One course: its lessons (ticked by the learner) and its quiz. */
export function CourseScreen() {
  const { t, fmt } = useI18n();
  const { versionId = '' } = useParams();
  const { api } = useSession();
  const [nonce, setNonce] = useState(0);
  const q = useQuery((signal) => api.get('/academy/courses/{versionId}', { path: { versionId }, signal }), [versionId, nonce]);
  const title = q.data?.title ?? t('app.academy.course');
  return (
    <Page title={title} crumbs={[{ label: t('app.academy.title'), href: '/academy' }, { label: title }]} ready={q.data !== undefined}>
      {q.error ? <ProblemNotice error={q.error} /> : !q.data ? <Loading /> : (
        <div className="cp-stack" lang={q.data.language}>
          <p>{q.data.summary}</p>
          <Facts items={[
            [t('app.academy.version'), fmt.number(q.data.version ?? 1)],
            [t('app.academy.passMark'), t('app.academy.percent', { n: fmt.number(q.data.pass_mark_pct) })],
          ]} />
          <Lessons course={q.data} onSaved={() => setNonce((n) => n + 1)} />
          <Quiz course={q.data} onDone={() => setNonce((n) => n + 1)} />
        </div>
      )}
    </Page>
  );
}

function Lessons({ course, onSaved }: { course: AcademyCourseDetail; onSaved: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const saved = ((course.progress as { completed_lessons?: string[] } | null)?.completed_lessons) ?? [];
  const [done, setDone] = useState<string[]>(saved);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { setDone(saved); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [course.version_id, saved.join(',')]);
  async function toggle(id: string, on: boolean) {
    const next = on ? [...new Set([...done, id])] : done.filter((x) => x !== id);
    setDone(next); setError(null);
    try { await api.put('/academy/courses/{versionId}/progress', { path: { versionId: course.version_id }, body: { completed_lessons: next } }); onSaved(); }
    catch (e) { setError(e); setDone(done); }
  }
  return (
    <section className="cp-panel" aria-labelledby="cp-lessons">
      <h2 id="cp-lessons">{t('app.academy.lessons')}</h2>
      <ol className="cp-stack">
        {course.lessons.map((l) => (
          <li key={l.id}>
            <h3>{l.title}</h3>
            <div className="cp-prewrap">{l.body}</div>
            <Checkbox label={t('app.academy.lessonDone', { lesson: l.title })} checked={done.includes(l.id)} onChange={(e) => void toggle(l.id, e.target.checked)} />
          </li>
        ))}
      </ol>
      {error !== null && <ProblemNotice error={error} />}
    </section>
  );
}

function Quiz({ course, onDone }: { course: AcademyCourseDetail; onDone: () => void }) {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [result, setResult] = useState<AcademyQuizResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const complete = course.quiz.every((q) => answers[q.id] !== undefined);
  async function submit() {
    setBusy(true); setError(null);
    try {
      const r = await api.post('/academy/courses/{versionId}/quiz', { path: { versionId: course.version_id }, body: { answers } });
      setResult(r);
      if (r.certificate_id) toast.show({ message: t('app.academy.certificateIssued'), tone: 'success' });
      onDone();
    } catch (e) { setError(e); }
    setBusy(false);
  }
  return (
    <section className="cp-panel" aria-labelledby="cp-quiz">
      <h2 id="cp-quiz">{t('app.academy.quiz')}</h2>
      <Form onSubmit={() => void submit()} aria-labelledby="cp-quiz">
        {course.quiz.map((q) => (
          <RadioGroup key={q.id} label={q.question} value={answers[q.id] === undefined ? null : String(answers[q.id])}
            onChange={(v) => setAnswers((a) => ({ ...a, [q.id]: Number(v) }))}
            options={q.options.map((o, i) => ({ value: String(i), label: o }))} />
        ))}
        <Button type="submit" variant="primary" loading={busy} disabled={!complete}>{t('app.academy.submit')}</Button>
      </Form>
      {result && (
        <div role="status" className="cp-notice">
          <p>{t(result.passed ? 'app.academy.passed' : 'app.academy.failed', { score: fmt.number(result.score_pct), pass: fmt.number(course.pass_mark_pct) })}</p>
          {result.passed && !result.lessons_complete && <p>{t('app.academy.finishLessons')}</p>}
          {result.verification_code && <p>{t('app.academy.yourCode')} <code dir="ltr">{result.verification_code}</code></p>}
        </div>
      )}
      {error !== null && <ProblemNotice error={error} />}
    </section>
  );
}

type Verify = { kind: 'idle' } | { kind: 'loading' } | { kind: 'unknown' } | { kind: 'failed' } | { kind: 'ready'; v: CertificateVerification };

/**
 * Anyone with a certificate's code checks it here without signing in: the code
 * is the only credential. Shows the holder's name and the course, nothing more.
 */
export function VerifyCertificatePage() {
  const { t, fmt } = useI18n();
  const { code: initial = '' } = useParams();
  const navigate = useNavigate();
  const runtime = useRuntime();
  const [code, setCode] = useState(initial);
  const [state, setState] = useState<Verify>({ kind: 'idle' });
  useEffect(() => {
    if (!initial) { setState({ kind: 'idle' }); return; }
    const ctl = new AbortController();
    setState({ kind: 'loading' });
    runtime.fetch(`${runtime.config.apiBaseUrl}/academy/certificate-verification/${encodeURIComponent(initial)}`, { signal: ctl.signal, headers: { accept: 'application/json' }, referrerPolicy: 'no-referrer' })
      .then(async (r) => {
        if (r.status === 404) return setState({ kind: 'unknown' });
        if (!r.ok) return setState({ kind: 'failed' });
        setState({ kind: 'ready', v: ((await r.json()) as { data: CertificateVerification }).data });
      }, () => { if (!ctl.signal.aborted) setState({ kind: 'failed' }); });
    return () => ctl.abort();
  }, [runtime, initial]);
  return (
    <div className="cp-standalone">
      <header className="cp-standalone__header"><Wordmark /></header>
      <main id="thy-main" className="cp-standalone__main" tabIndex={-1}>
        <h1 className="cp-page__title" ref={(el) => { if (el) document.title = t('app.documentTitle', { page: t('app.verify.title') }); }}>{t('app.verify.title')}</h1>
        <p>{t('app.verify.intro')}</p>
        <Form onSubmit={() => navigate(`/verify-certificate/${encodeURIComponent(code.trim().toUpperCase())}`)} aria-label={t('app.verify.title')}>
          <TextField id="cp-verify-code" label={t('app.verify.code')} hint={t('app.verify.codeHint')} dir="ltr" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
          <Button type="submit" variant="primary" disabled={!code.trim()}>{t('app.verify.check')}</Button>
        </Form>
        <div aria-live="polite">
          {state.kind === 'loading' && <Loading />}
          {state.kind === 'unknown' && <p className="cp-notice">{t('app.verify.unknown')}</p>}
          {state.kind === 'failed' && <p className="cp-notice">{t('app.verify.failed')}</p>}
          {state.kind === 'ready' && (
            <section className="cp-panel" aria-labelledby="cp-verify-result">
              <h2 id="cp-verify-result">{state.v.valid && !state.v.revoked_at ? t('app.verify.valid') : t('app.verify.revoked')}</h2>
              <Facts items={[
                [t('app.academy.holder'), state.v.holder_name],
                [t('app.academy.course'), <span lang={state.v.course_language}>{state.v.course_title}</span>],
                [t('app.academy.issued'), fmt.date(state.v.issued_at, 'long')],
                [t('app.verify.track'), t(`app.verify.tracks.${state.v.track}`)],
                state.v.revoked_at ? [t('app.academy.revoked'), fmt.date(state.v.revoked_at, 'long')] : null,
              ]} />
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
