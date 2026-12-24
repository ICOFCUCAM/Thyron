import { Badge, Button, Select, Table, TextArea, TextField, useI18n, type Tone } from '@thyron/ui';
import type { components } from '@thyron/web-core';
import { useEffect, useState } from 'react';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Loading, PageHeader, Section } from '../components/Layout.js';
import { LoadError, ProblemDetail } from '../components/Problem.js';
import { useLoad } from '../lib/load.js';

type S = components['schemas'];
type Overview = S['ControlOverview'];
type Control = S['ControlStatus'];
type Mechanism = S['ControlMechanismStatus'];
type Review = S['AccessReview'];
type Training = S['TrainingRecord'];

const TONE: Record<string, Tone> = { collected: 'success', attention: 'warning', missing: 'danger' };

/** An evidence status as a labelled tag: the colour is never the only signal. */
export function EvidenceTag({ status }: { status: string | null | undefined }) {
  const { t } = useI18n();
  const s = status ?? 'missing';
  return <Badge tone={TONE[s] ?? 'neutral'}><span className="thy-badge__dot" aria-hidden="true" />{t(`ga.assurance.status.${s}`)}</Badge>;
}

const SCOPES = ['platform_operators', 'national_admins', 'commercial_admins', 'service_accounts', 'infrastructure'] as const;
const dateOk = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

function RecordReview({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const empty = { scope: '', reviewed_on: '', accounts: '', changes: '', notes: '' };
  const [f, setF] = useState(empty);
  const ids = { scope: 'ga-ar-scope', reviewed_on: 'ga-ar-date', accounts_reviewed: 'ga-ar-accounts', changes_made: 'ga-ar-changes', notes: 'ga-ar-notes' };
  const int = (s: string) => /^\d{1,6}$/.test(s.trim());
  return (
    <ActionForm triggerLabel={t('ga.assurance.recordReview')} title={t('ga.assurance.recordReview')} description={t('ga.assurance.recordReviewHint')}
      submitLabel={t('ga.action.save')} reason="none" fields={ids} onOpen={() => setF(empty)}
      validate={() => ({ scope: f.scope ? undefined : t('ga.form.required'), reviewed_on: dateOk(f.reviewed_on) ? undefined : t('ga.assurance.dateFormat'),
        accounts_reviewed: int(f.accounts) ? undefined : t('ga.assurance.wholeNumber'), changes_made: int(f.changes) ? undefined : t('ga.assurance.wholeNumber'),
        notes: f.notes.trim().length >= 10 ? undefined : t('ga.assurance.notesTooShort') })}
      onSubmit={async () => {
        await api.post('/global/assurance/access-reviews', { body: { scope: f.scope as Review['scope'], reviewed_on: f.reviewed_on, accounts_reviewed: Number(f.accounts),
          changes_made: Number(f.changes), notes: f.notes.trim() } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.scope} label={t('ga.assurance.scope')} required value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })} placeholder={t('ga.form.choose')}
            options={SCOPES.map((s) => ({ value: s, label: t(`ga.assurance.scope.${s}`) }))} error={errors.fieldError('scope')} />
          <TextField id={ids.reviewed_on} label={t('ga.assurance.reviewedOn')} hint={t('ga.assurance.dateFormat')} required dir="ltr" inputMode="numeric"
            value={f.reviewed_on} onChange={(e) => setF({ ...f, reviewed_on: e.target.value })} error={errors.fieldError('reviewed_on')} />
          <TextField id={ids.accounts_reviewed} label={t('ga.assurance.accountsReviewed')} required inputMode="numeric" dir="ltr"
            value={f.accounts} onChange={(e) => setF({ ...f, accounts: e.target.value })} error={errors.fieldError('accounts_reviewed')} />
          <TextField id={ids.changes_made} label={t('ga.assurance.changesMade')} required inputMode="numeric" dir="ltr"
            value={f.changes} onChange={(e) => setF({ ...f, changes: e.target.value })} error={errors.fieldError('changes_made')} />
          <TextArea id={ids.notes} label={t('ga.assurance.notes')} required value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} error={errors.fieldError('notes')} />
        </>
      )}
    </ActionForm>
  );
}

function RecordTraining({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const empty = { operator: '', course: '', completed_on: '', note: '' };
  const [f, setF] = useState(empty);
  const ids = { operator_id: 'ga-tr-op', course: 'ga-tr-course', completed_on: 'ga-tr-date', evidence_note: 'ga-tr-note' };
  return (
    <ActionForm triggerLabel={t('ga.assurance.recordTraining')} title={t('ga.assurance.recordTraining')} description={t('ga.assurance.recordTrainingHint')}
      submitLabel={t('ga.action.save')} reason="none" fields={ids} onOpen={() => setF(empty)}
      validate={() => ({ operator_id: /^[0-9a-f-]{36}$/i.test(f.operator.trim()) ? undefined : t('ga.form.uuid'), course: f.course.trim().length >= 3 ? undefined : t('ga.form.required'),
        completed_on: dateOk(f.completed_on) ? undefined : t('ga.assurance.dateFormat'), evidence_note: f.note.trim().length >= 5 ? undefined : t('ga.form.required') })}
      onSubmit={async () => {
        await api.post('/global/assurance/training-records', { body: { operator_id: f.operator.trim(), course: f.course.trim(), completed_on: f.completed_on, evidence_note: f.note.trim() } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.operator_id} label={t('ga.assurance.operator')} hint={t('ga.approvers.operatorHint')} required dir="ltr" value={f.operator}
            onChange={(e) => setF({ ...f, operator: e.target.value })} error={errors.fieldError('operator_id')} />
          <TextField id={ids.course} label={t('ga.assurance.course')} required value={f.course} onChange={(e) => setF({ ...f, course: e.target.value })} error={errors.fieldError('course')} />
          <TextField id={ids.completed_on} label={t('ga.assurance.completedOn')} hint={t('ga.assurance.dateFormat')} required dir="ltr" inputMode="numeric"
            value={f.completed_on} onChange={(e) => setF({ ...f, completed_on: e.target.value })} error={errors.fieldError('completed_on')} />
          <TextField id={ids.evidence_note} label={t('ga.assurance.evidenceNote')} hint={t('ga.assurance.evidenceNoteHint')} required value={f.note}
            onChange={(e) => setF({ ...f, note: e.target.value })} error={errors.fieldError('evidence_note')} />
        </>
      )}
    </ActionForm>
  );
}

/** The auditor export: a zip with an index, every item and how to verify it. A super administrator's action; audited. */
function ExportButton() {
  const { t } = useI18n();
  const { api } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  async function run() {
    setBusy(true); setError(null); setDone(false);
    try {
      const blob = await api.get('/global/assurance/export', { query: { days: 90 } }) as unknown as Blob;
      if (typeof URL.createObjectURL === 'function') {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `thyron-control-evidence.zip`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
      setDone(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button variant="secondary" loading={busy} onClick={() => void run()}>{t('ga.assurance.export')}</Button>
      <span role="status" className="ga-muted">{done ? t('ga.assurance.exported') : ''}</span>
      {error !== null && <ProblemDetail error={error} />}
    </>
  );
}

function CollectButton({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  return (
    <ActionForm triggerLabel={t('ga.assurance.collect')} title={t('ga.assurance.collect')} description={t('ga.assurance.collectHint')} submitLabel={t('ga.assurance.collect')}
      triggerVariant="primary" reason="none" onSubmit={async () => { await api.post('/global/assurance/collect', { body: {} }); }} onDone={onDone} />
  );
}

const FRAMEWORKS = ['iso27001_2022', 'soc2_tsc'] as const;

/**
 * Control evidence (M22, review item 206; migration 0061): for each ISO/IEC
 * 27001 Annex A control and SOC 2 criterion in the catalogue, the status of
 * the evidence its mechanisms produced. Evidence for a control, never a
 * certification: the page says so at the top, as the export does.
 */
export function Assurance() {
  const { t, fmt } = useI18n();
  const { api, role } = useSession();
  useEffect(() => { document.title = `${t('ga.nav.assurance')} · ${t('ga.brand.title')}`; }, [t]);
  const loaded = useLoad(async () => {
    const [overview, reviews, training] = await Promise.all([api.get('/global/assurance/controls'), api.get('/global/assurance/access-reviews'),
      api.get('/global/assurance/training-records')]);
    return { overview: overview as Overview, reviews: reviews as Review[], training: training as Training[] };
  }, []);
  const d = loaded.data;
  const superAdmin = can.superOnly(role);
  return (
    <div className="ga-page" aria-busy={loaded.loading}>
      <PageHeader title={t('ga.assurance.title')} intro={t('ga.assurance.intro')}
        actions={superAdmin && <><CollectButton onDone={loaded.reload} /><ExportButton /></>} />
      {loaded.loading && !d && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {d && (
        <>
          <div className="ga-notice" role="note">
            <p><strong>{t('ga.assurance.notCertified')}</strong></p>
            <p>{d.overview.chain_intact ? t('ga.assurance.chainIntact') : t('ga.assurance.chainBroken')}</p>
          </div>
          <Section id="ga-assurance-mechanisms" title={t('ga.assurance.mechanisms')}>
            <Table caption={t('ga.assurance.mechanisms')} rows={d.overview.mechanisms} rowKey={(r: Mechanism) => r.code} reflow="cards"
              columns={[
                { key: 'name', header: t('ga.assurance.mechanism'), rowHeader: true, cell: (r: Mechanism) => t(`ga.assurance.mechanism.${r.code}`) },
                { key: 'source', header: t('ga.assurance.source'), cell: (r: Mechanism) => t(`ga.assurance.sourceKind.${r.source_kind}`) },
                { key: 'status', header: t('ga.field.status'), cell: (r: Mechanism) => <EvidenceTag status={r.stale && r.status ? 'attention' : r.status} /> },
                { key: 'at', header: t('ga.assurance.collectedAt'), cell: (r: Mechanism) => (r.collected_at ? fmt.dateTime(r.collected_at) : t('ga.assurance.never')) },
                { key: 'stale', header: t('ga.assurance.freshness'), cell: (r: Mechanism) => (r.stale ? t('ga.assurance.stale', { hours: fmt.number(r.max_age_hours) }) : t('ga.assurance.fresh')) },
                { key: 'hash', header: t('ga.assurance.hash'), cell: (r: Mechanism) => (r.sha256 ? <Code>{r.sha256.slice(0, 16)}…</Code> : '—') },
              ]} />
          </Section>
          {FRAMEWORKS.map((fw) => (
            <Section key={fw} id={`ga-assurance-${fw}`} title={t(`ga.assurance.framework.${fw}`)}>
              <Table caption={t(`ga.assurance.framework.${fw}`)} rows={d.overview.controls.filter((c) => c.framework === fw)} rowKey={(r: Control) => r.control_id} reflow="cards"
                columns={[
                  { key: 'id', header: t('ga.assurance.control'), rowHeader: true, cell: (r: Control) => <Code>{r.control_id}</Code> },
                  { key: 'title', header: t('ga.assurance.controlTitle'), cell: (r: Control) => r.title },
                  { key: 'mech', header: t('ga.assurance.mechanisms'), cell: (r: Control) => r.mechanisms.map((m) => t(`ga.assurance.mechanism.${m}`)).join(', ') },
                  { key: 'status', header: t('ga.assurance.evidence'), cell: (r: Control) => <EvidenceTag status={r.evidence_status} /> },
                ]} />
            </Section>
          ))}
          <Section id="ga-assurance-reviews" title={t('ga.assurance.reviews')} actions={superAdmin && <RecordReview onDone={loaded.reload} />}>
            <Table caption={t('ga.assurance.reviews')} rows={d.reviews} rowKey={(r: Review) => r.id ?? r.reviewed_on} empty={t('ga.assurance.noReviews')}
              columns={[
                { key: 'date', header: t('ga.assurance.reviewedOn'), rowHeader: true, cell: (r: Review) => fmt.calendarDate(r.reviewed_on) },
                { key: 'scope', header: t('ga.assurance.scope'), cell: (r: Review) => t(`ga.assurance.scope.${r.scope}`) },
                { key: 'acc', header: t('ga.assurance.accountsReviewed'), cell: (r: Review) => fmt.number(r.accounts_reviewed) },
                { key: 'chg', header: t('ga.assurance.changesMade'), cell: (r: Review) => fmt.number(r.changes_made) },
                { key: 'notes', header: t('ga.assurance.notes'), cell: (r: Review) => r.notes },
              ]} />
          </Section>
          <Section id="ga-assurance-training" title={t('ga.assurance.training')} actions={superAdmin && <RecordTraining onDone={loaded.reload} />}>
            <Table caption={t('ga.assurance.training')} rows={d.training} rowKey={(r: Training) => r.id ?? `${r.operator_id}-${r.completed_on}`} empty={t('ga.assurance.noTraining')}
              columns={[
                { key: 'date', header: t('ga.assurance.completedOn'), rowHeader: true, cell: (r: Training) => fmt.calendarDate(r.completed_on) },
                { key: 'who', header: t('ga.assurance.operator'), cell: (r: Training) => <Code>{r.operator_id}</Code> },
                { key: 'course', header: t('ga.assurance.course'), cell: (r: Training) => r.course },
                { key: 'note', header: t('ga.assurance.evidenceNote'), cell: (r: Training) => r.evidence_note },
              ]} />
          </Section>
        </>
      )}
    </div>
  );
}
