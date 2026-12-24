import { Badge, Button, Form, Select, StatusTag, Table, TextArea, TextField, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { AccessNotice, DataCard, ProblemNotice } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { collect, usePoll, useQuery } from '../../lib/async.js';
import { listOf } from '../../lib/list.js';
import type { ItemContext } from '../ContentDetail.js';

interface Issue { rule: string; severity: 'error' | 'warning'; block_id: string | null; quote?: string; instead?: string; detail: string }
interface Finding { severity: string; area: string; finding: string; suggestion: string }
const RUNNING = new Set(['created', 'validating', 'queued', 'executing']);

/**
 * Quality before approval (review items 160–161): the institution's style
 * guide, checked by rules (no AI); every marked claim linked to a source;
 * and, where AI is configured for the customer, suggestions from the AI
 * gateway's editorial check, which a person reads and applies (never
 * applied automatically).
 */
export function QualityTab({ ctx }: { ctx: ItemContext }) {
  const { t, fmt } = useI18n();
  const { api, can, access, me, workspaceId } = useSession();
  const toast = useToast();
  const id = ctx.item.id;
  const v = ctx.item.current_version;
  const [nonce, setNonce] = useState(0);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [aiTask, setAiTask] = useState<string | null>(null);
  const checks = useQuery(async (signal) => listOf(await api.get('/content/{contentId}/style-checks', { path: { contentId: id }, signal })), [id, ctx.revision, nonce], can('listStyleChecks'));
  const claims = useQuery((signal) => api.get('/content/{contentId}/claims', { path: { contentId: id }, signal }), [id, ctx.revision, nonce], can('listContentClaims'));
  const sources = useQuery(async (signal) => listOf(await api.get('/content/{contentId}/sources', { path: { contentId: id }, signal })), [id, ctx.revision, nonce], can('listContentSources'));
  const aiTypes = useQuery(async (signal) => (await collect(api.paginate('/global/ai-task-types', { signal })))
    .filter((x) => x.code === 'editorial_check' && x.status === 'active' && x.requester_roles.some((r) => me.roles.includes(r))), [], can('createAiTask'));
  const suspension = useQuery((signal) => api.get('/ai/suspension', { signal }), [], can('getAiSuspension'));
  const ai = usePoll((signal) => api.get('/ai/tasks/{taskId}', { path: { taskId: aiTask! }, signal }), (x) => RUNNING.has(x.status), 2000, [aiTask], aiTask !== null);

  async function runCheck() {
    setRunning(true); setError(null);
    try {
      await api.post('/content/{contentId}/style-checks', { path: { contentId: id }, body: v ? { version_id: v.id } : {} });
      setNonce((n) => n + 1);
    } catch (e) { setError(e); }
    setRunning(false);
  }
  async function askAi() {
    setError(null);
    try {
      const task = await api.post('/ai/tasks', { body: { workspace_id: workspaceId!, task_type: 'editorial_check', asset_id: id,
        input: { brief: t('app.quality.aiBrief'),
          ...(v && /^[a-z]{2,3}(-[A-Z]{2})?$/.test(v.language) ? { language: v.language } : {}) } } });
      setAiTask(task.id);
      toast.show({ message: t('app.quality.aiAsked'), tone: 'info' });
    } catch (e) { setError(e); }
  }
  const last = checks.data?.[0];
  const issues = ((last?.issues ?? []) as unknown as Issue[]);
  const columns: Column<Issue>[] = [
    { key: 'severity', header: t('app.quality.severity'), cell: (i) => <Badge tone={i.severity === 'error' ? 'danger' : 'warning'}>{t(`app.quality.severity.${i.severity}`)}</Badge> },
    { key: 'rule', header: t('app.quality.rule'), rowHeader: true, cell: (i) => t(`app.quality.rule.${i.rule}`) },
    { key: 'quote', header: t('app.quality.where'), cell: (i) => i.quote ?? '' },
    { key: 'instead', header: t('app.quality.instead'), cell: (i) => i.instead ?? '' },
    { key: 'detail', header: t('app.quality.detail'), cell: (i) => i.detail },
  ];
  const aiAvailable = can('createAiTask') && (aiTypes.data?.length ?? 0) > 0 && !suspension.data?.suspended;
  const findings = ((ai.data?.output as { findings?: Finding[] } | null)?.findings ?? []);

  return (
    <div className="cp-stack">
      {error !== null && <ProblemNotice error={error} />}
      <DataCard title={t('app.quality.styleTitle')} query={checks}
        actions={can('runStyleCheck') ? <Button size="small" loading={running} onClick={() => void runCheck()}>{t('app.quality.run')}</Button> : undefined}>
        {() => last ? (
          <>
            <p role="status">{t('app.quality.summary', { errors: fmt.number(last.error_count), warnings: fmt.number(last.warning_count) })}</p>
            {last.metrics && <p className="cp-muted">{t('app.quality.metrics', {
              words: fmt.number(Number((last.metrics as Record<string, number>).words ?? 0)),
              perSentence: fmt.number(Number((last.metrics as Record<string, number>).words_per_sentence ?? 0), { maximumFractionDigits: 1 }),
              lix: fmt.number(Number((last.metrics as Record<string, number>).lix ?? 0), { maximumFractionDigits: 0 }),
            })}</p>}
            <Table caption={t('app.quality.issues')} columns={columns} rows={issues} rowKey={(i) => `${i.rule}-${i.block_id}-${i.quote ?? ''}-${i.detail}`} empty={t('app.quality.noIssues')} />
          </>
        ) : <p className="cp-muted">{t('app.quality.notChecked')}</p>}
      </DataCard>
      <StyleGuidePanel language={v?.language ?? ''} />
      <DataCard title={t('app.quality.claimsTitle')} query={claims}>
        {(c) => c.claims.length === 0 ? <p className="cp-muted">{t('app.quality.noClaims')}</p> : (
          <ul className="cp-list">
            {c.claims.map((cl) => (
              <ClaimRow key={cl.claim_id ?? cl.text} contentId={id} versionId={c.version_id!} claim={{ claim_id: cl.claim_id ?? '', text: cl.text ?? '', sources: (cl.sources ?? []).map((x) => ({ source_id: x.source_id ?? '', source_title: x.source_title, verification_status: x.verification_status ?? 'unverified' })) }} sources={sources.data ?? []}
                editable={can('linkClaimSource') && ctx.item.status === 'draft'} onChanged={() => setNonce((n) => n + 1)} />
            ))}
          </ul>
        )}
      </DataCard>
      <section className="cp-panel" aria-labelledby="cp-ai-quality">
        <h2 id="cp-ai-quality">{t('app.quality.aiTitle')}</h2>
        <p className="cp-muted">{t('app.quality.aiIntro')}</p>
        {aiAvailable ? <Button onClick={() => void askAi()}>{t('app.quality.askAi')}</Button>
          : can('createAiTask') ? <p className="cp-muted">{t('app.quality.aiNotConfigured')}</p> : <AccessNotice access={access('createAiTask')} />}
        {ai.data && (
          <div className="cp-stack">
            <p><StatusTag status={ai.data.status} /></p>
            {findings.length > 0 && (
              <ul className="cp-list">
                {findings.map((f, i) => <li key={i}><Badge tone={f.severity === 'blocker' ? 'danger' : f.severity === 'warning' ? 'warning' : 'info'}>{f.area}</Badge> {f.finding} {f.suggestion && <span className="cp-muted">{t('app.quality.aiSuggestion', { text: f.suggestion })}</span>}</li>)}
              </ul>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function ClaimRow({ contentId, versionId, claim, sources, editable, onChanged }: {
  contentId: string; versionId: string; claim: { claim_id: string; text: string; sources: { source_id: string; source_title?: string | null; verification_status: string }[] };
  sources: { id: string; version_id: string; source_title?: string | null; source_url?: string | null }[]; editable: boolean; onChanged: () => void;
}) {
  const { t } = useI18n();
  const { api } = useSession();
  const [pick, setPick] = useState('');
  const [error, setError] = useState<unknown>(null);
  const options = sources.filter((s) => s.version_id === versionId && !claim.sources.some((x) => x.source_id === s.id));
  return (
    <li className="cp-claim-row">
      <p><mark className="cp-claim">{claim.text}</mark> {claim.sources.length === 0 ? <Badge tone="danger">{t('app.quality.unsourced')}</Badge> : <Badge tone="success">{t('app.quality.sourced')}</Badge>}</p>
      {claim.sources.length > 0 && <ul>{claim.sources.map((s) => <li key={s.source_id}>{s.source_title ?? s.source_id} <StatusTag status={s.verification_status} /></li>)}</ul>}
      {editable && options.length > 0 && (
        <div className="cp-row">
          <Select label={t('app.quality.linkSource')} value={pick} onChange={(e) => setPick(e.target.value)}
            options={[{ value: '', label: t('app.quality.chooseSource') }, ...options.map((s) => ({ value: s.id, label: s.source_title ?? s.source_url ?? s.id }))]} />
          <Button size="small" disabled={!pick} onClick={async () => {
            try { await api.post('/content/{contentId}/claims/{claimId}/sources', { path: { contentId, claimId: claim.claim_id }, body: { version_id: versionId, source_id: pick } }); setPick(''); onChanged(); }
            catch (e) { setError(e); }
          }}>{t('app.quality.link')}</Button>
        </div>
      )}
      {error !== null && <ProblemNotice error={error} />}
    </li>
  );
}

interface Rules { max_sentence_words?: number; max_paragraph_words?: number; max_heading_chars?: number; max_lix?: Record<string, number>;
  avoid?: { term: string; instead?: string; severity?: 'error' | 'warning' }[]; require?: Record<string, string[]> }

/** `term => instead` per line; a leading `!` makes the term an error rather than a warning. */
const avoidText = (a: Rules['avoid']) => (a ?? []).map((x) => `${x.severity === 'error' ? '!' : ''}${x.term}${x.instead ? ` => ${x.instead}` : ''}`).join('\n');
const parseAvoid = (s: string): NonNullable<Rules['avoid']> => s.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
  const error = l.startsWith('!');
  const [term, instead] = (error ? l.slice(1) : l).split('=>').map((x) => x.trim());
  return { term: term!, ...(instead ? { instead } : {}), severity: error ? 'error' : 'warning' };
});

/**
 * The workspace's style guide (review item 160), which the check above
 * applies: a new revision each time it is changed (earlier ones are kept).
 * Editorial managers change it; everyone can read it.
 */
export function StyleGuidePanel({ language }: { language: string }) {
  const { t, fmt } = useI18n();
  const { api, can, workspaceId } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const guides = useQuery(async (signal) => listOf(await api.get('/style-guides', { query: { workspace_id: workspaceId! }, signal })), [workspaceId, nonce], can('listStyleGuides'));
  const guide = guides.data?.[0];
  const rules = (guide?.rules ?? {}) as Rules;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [sentence, setSentence] = useState('');
  const [paragraph, setParagraph] = useState('');
  const [lix, setLix] = useState('');
  const [avoid, setAvoid] = useState('');
  const [require, setRequire] = useState('');
  const [error, setError] = useState<unknown>(null);
  const errors = useFormErrors(error, { name: 'cp-sg-name' });
  function start() {
    setName(guide?.name ?? ''); setSentence(rules.max_sentence_words ? String(rules.max_sentence_words) : ''); setParagraph(rules.max_paragraph_words ? String(rules.max_paragraph_words) : '');
    setLix(rules.max_lix?.[language] ? String(rules.max_lix[language]) : ''); setAvoid(avoidText(rules.avoid)); setRequire((rules.require?.[language] ?? []).join('\n'));
    setEditing(true);
  }
  async function save() {
    setError(null);
    const next: Rules = { ...rules };
    const n = (v: string) => (v.trim() ? Number(v) : undefined);
    next.max_sentence_words = n(sentence); next.max_paragraph_words = n(paragraph);
    const lixes = { ...(rules.max_lix ?? {}) }; if (n(lix)) lixes[language] = n(lix)!; else delete lixes[language];
    next.max_lix = lixes;
    next.avoid = parseAvoid(avoid);
    const req = { ...(rules.require ?? {}) }; const lines = require.split('\n').map((x) => x.trim()).filter(Boolean);
    if (lines.length) req[language] = lines; else delete req[language];
    next.require = req;
    const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined && !(typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0)));
    try {
      await api.post('/style-guides', { body: { workspace_id: workspaceId!, name: name.trim(), rules: clean as never } });
      toast.show({ message: t('app.quality.guideSaved'), tone: 'success' });
      setEditing(false); setNonce((x) => x + 1);
    } catch (e) { setError(e); }
  }
  return (
    <DataCard title={t('app.quality.guideTitle')} query={guides}
      actions={can('reviseStyleGuide') && !editing ? <Button size="small" onClick={start}>{guide ? t('app.quality.guideRevise') : t('app.quality.guideCreate')}</Button> : undefined}>
      {() => editing ? (
        <Form onSubmit={() => void save()} errors={errors} aria-label={t('app.quality.guideTitle')}>
          <TextField id="cp-sg-name" label={t('app.quality.guideName')} required value={name} maxLength={200} error={errors.fieldError('name')} onChange={(e) => setName(e.target.value)} />
          <div className="cp-row">
            <TextField label={t('app.quality.guideSentence')} type="number" inputMode="numeric" value={sentence} onChange={(e) => setSentence(e.target.value)} />
            <TextField label={t('app.quality.guideParagraph')} type="number" inputMode="numeric" value={paragraph} onChange={(e) => setParagraph(e.target.value)} />
            <TextField label={t('app.quality.guideLix', { language: fmt.displayName(language, 'language') })} type="number" inputMode="numeric" value={lix} onChange={(e) => setLix(e.target.value)} />
          </div>
          <TextArea label={t('app.quality.guideAvoid')} hint={t('app.quality.guideAvoidHint')} rows={4} value={avoid} onChange={(e) => setAvoid(e.target.value)} />
          <TextArea label={t('app.quality.guideRequire', { language: fmt.displayName(language, 'language') })} hint={t('app.quality.guideRequireHint')} rows={2} value={require} onChange={(e) => setRequire(e.target.value)} />
          <div className="cp-row">
            <Button variant="primary" type="submit" disabled={!name.trim()}>{t('app.quality.guideSave')}</Button>
            <Button onClick={() => setEditing(false)}>{t('ui.common.cancel')}</Button>
          </div>
          {error !== null && !errors.fieldError('name') && <ProblemNotice error={error} />}
        </Form>
      ) : guide ? (
        <ul className="cp-list">
          <li>{t('app.quality.guideRevision', { name: guide.name, revision: fmt.number(guide.revision ?? 1) })}</li>
          {rules.max_sentence_words && <li>{t('app.quality.guideSentenceIs', { n: fmt.number(rules.max_sentence_words) })}</li>}
          {rules.max_paragraph_words && <li>{t('app.quality.guideParagraphIs', { n: fmt.number(rules.max_paragraph_words) })}</li>}
          {(rules.avoid?.length ?? 0) > 0 && <li>{t('app.quality.guideAvoidIs', { terms: fmt.list((rules.avoid ?? []).map((a) => a.term)) })}</li>}
        </ul>
      ) : <p className="cp-muted">{t('app.quality.noGuide')}</p>}
    </DataCard>
  );
}
