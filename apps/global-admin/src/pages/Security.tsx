import { Select, StatusTag, Table, TextArea, TextField, useI18n } from '@thyron/ui';
import type { components } from '@thyron/web-core';
import { useEffect, useState } from 'react';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Loading, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { useLoad } from '../lib/load.js';

type S = components['schemas'];
type Report = S['VulnerabilityReport'];
type Engagement = S['SecurityEngagement'];

const CHANNELS = ['security_contact', 'support', 'partner', 'researcher_platform', 'other'] as const;
const SEVERITIES = ['unrated', 'informational', 'low', 'medium', 'high', 'critical'] as const;
/** The status changes the database allows (global.vulnerability_transition_allowed, migration 0062). */
export const NEXT_STATUS: Record<string, readonly string[]> = {
  received: ['triaging', 'not_applicable', 'duplicate'],
  triaging: ['confirmed', 'not_applicable', 'duplicate'],
  confirmed: ['fixed'],
  fixed: ['disclosed', 'closed'],
  disclosed: ['closed'],
  not_applicable: ['closed', 'triaging'],
  duplicate: ['closed'],
  closed: [],
};
const KINDS = ['penetration_test', 'bug_bounty', 'other_assessment'] as const;

function RecordReport({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const empty = { received_at: '', channel: '', title: '', summary: '', component: '', contact: '' };
  const [f, setF] = useState(empty);
  const ids = { received_at: 'ga-vr-at', channel: 'ga-vr-channel', title: 'ga-vr-title', summary: 'ga-vr-summary', affected_component: 'ga-vr-comp', reporter_contact: 'ga-vr-contact' };
  return (
    <ActionForm triggerLabel={t('ga.security.record')} title={t('ga.security.record')} description={t('ga.security.recordHint')} submitLabel={t('ga.action.save')}
      triggerVariant="primary" reason="none" fields={ids} onOpen={() => setF(empty)}
      validate={() => ({ received_at: Number.isNaN(Date.parse(f.received_at)) ? t('ga.security.dateTimeFormat') : undefined, channel: f.channel ? undefined : t('ga.form.required'),
        title: f.title.trim().length >= 5 ? undefined : t('ga.form.required'), summary: f.summary.trim().length >= 10 ? undefined : t('ga.form.required') })}
      onSubmit={async () => {
        await api.post('/global/security/vulnerability-reports', { body: { received_at: new Date(f.received_at).toISOString(), channel: f.channel as Report['channel'],
          title: f.title.trim(), summary: f.summary.trim(), ...(f.component.trim() ? { affected_component: f.component.trim() } : {}),
          ...(f.contact.trim() ? { reporter_contact: f.contact.trim() } : {}) } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.received_at} label={t('ga.security.receivedAt')} hint={t('ga.security.dateTimeFormat')} required dir="ltr" value={f.received_at}
            onChange={(e) => setF({ ...f, received_at: e.target.value })} error={errors.fieldError('received_at')} />
          <Select id={ids.channel} label={t('ga.security.channel')} required value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })} placeholder={t('ga.form.choose')}
            options={CHANNELS.map((c) => ({ value: c, label: t(`ga.security.channel.${c}`) }))} error={errors.fieldError('channel')} />
          <TextField id={ids.title} label={t('ga.security.reportTitle')} required value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} error={errors.fieldError('title')} />
          <TextArea id={ids.summary} label={t('ga.security.summary')} required value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} error={errors.fieldError('summary')} />
          <TextField id={ids.affected_component} label={t('ga.security.component')} value={f.component} onChange={(e) => setF({ ...f, component: e.target.value })}
            error={errors.fieldError('affected_component')} />
          <TextField id={ids.reporter_contact} label={t('ga.security.contact')} hint={t('ga.security.contactHint')} dir="ltr" value={f.contact}
            onChange={(e) => setF({ ...f, contact: e.target.value })} error={errors.fieldError('reporter_contact')} />
        </>
      )}
    </ActionForm>
  );
}

function Triage({ r, onDone }: { r: Report; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [status, setStatus] = useState('');
  const [severity, setSeverity] = useState<string>(r.severity);
  const [original, setOriginal] = useState('');
  if (r.status === 'closed') return null;
  const ids = { status: `ga-vr-st-${r.id}`, severity: `ga-vr-sev-${r.id}`, duplicate_of: `ga-vr-dup-${r.id}` };
  return (
    <ActionForm triggerLabel={t('ga.security.triage')} title={t('ga.security.triageTitle', { reference: r.reference })} description={t('ga.security.triageHint')}
      submitLabel={t('ga.action.save')} fields={ids} reasonHint={t('ga.security.noteHint')} onOpen={() => { setStatus(''); setSeverity(r.severity); setOriginal(''); }}
      validate={() => ({ status: status || severity !== r.severity ? undefined : t('ga.security.nameAChange'),
        duplicate_of: status !== 'duplicate' || /^[0-9a-f-]{36}$/i.test(original.trim()) ? undefined : t('ga.form.uuid') })}
      onSubmit={async (note) => {
        await api.patch('/global/security/vulnerability-reports/{reportId}', { path: { reportId: r.id }, body: {
          ...(status ? { status: status as Report['status'] } : {}), ...(severity !== r.severity ? { severity: severity as Report['severity'] } : {}),
          ...(status === 'duplicate' ? { duplicate_of: original.trim() } : {}), note } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.status} label={t('ga.security.newStatus')} value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.security.keepStatus')}
            options={(NEXT_STATUS[r.status] ?? []).map((s) => ({ value: s, label: t(`ga.security.status.${s}`) }))} error={errors.fieldError('status')} />
          {status === 'duplicate' && (
            <TextField id={ids.duplicate_of} label={t('ga.security.duplicateOf')} hint={t('ga.security.duplicateOfHint')} required dir="ltr" value={original}
              onChange={(e) => setOriginal(e.target.value)} error={errors.fieldError('duplicate_of')} />
          )}
          <Select id={ids.severity} label={t('ga.security.severity')} value={severity} onChange={(e) => setSeverity(e.target.value)}
            options={SEVERITIES.map((s) => ({ value: s, label: t(`ga.security.severity.${s}`) }))} error={errors.fieldError('severity')} />
        </>
      )}
    </ActionForm>
  );
}

function RecordEngagement({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const empty = { kind: '', provider: '', scope: '', starts_on: '' };
  const [f, setF] = useState(empty);
  const ids = { kind: 'ga-se-kind', provider_name: 'ga-se-prov', scope: 'ga-se-scope', starts_on: 'ga-se-start' };
  return (
    <ActionForm triggerLabel={t('ga.security.recordEngagement')} title={t('ga.security.recordEngagement')} description={t('ga.security.recordEngagementHint')}
      submitLabel={t('ga.action.save')} reason="none" fields={ids} onOpen={() => setF(empty)}
      validate={() => ({ kind: f.kind ? undefined : t('ga.form.required'), provider_name: f.provider.trim().length >= 2 ? undefined : t('ga.form.required'),
        scope: f.scope.trim().length >= 10 ? undefined : t('ga.security.scopeTooShort'), starts_on: /^\d{4}-\d{2}-\d{2}$/.test(f.starts_on) ? undefined : t('ga.assurance.dateFormat') })}
      onSubmit={async () => {
        await api.post('/global/security/engagements', { body: { kind: f.kind as Engagement['kind'], provider_name: f.provider.trim(), scope: f.scope.trim(), starts_on: f.starts_on } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.kind} label={t('ga.security.kind')} required value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} placeholder={t('ga.form.choose')}
            options={KINDS.map((k) => ({ value: k, label: t(`ga.security.kind.${k}`) }))} error={errors.fieldError('kind')} />
          <TextField id={ids.provider_name} label={t('ga.security.provider')} required value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })} error={errors.fieldError('provider_name')} />
          <TextArea id={ids.scope} label={t('ga.security.scope')} required value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })} error={errors.fieldError('scope')} />
          <TextField id={ids.starts_on} label={t('ga.security.startsOn')} hint={t('ga.assurance.dateFormat')} required dir="ltr" value={f.starts_on}
            onChange={(e) => setF({ ...f, starts_on: e.target.value })} error={errors.fieldError('starts_on')} />
        </>
      )}
    </ActionForm>
  );
}

function DraftSummary({ e, onDone }: { e: Engagement; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [text, setText] = useState(e.public_summary ?? '');
  const [lang, setLang] = useState(e.summary_language ?? '');
  if (e.status !== 'completed') return null;
  const ids = { public_summary: `ga-se-sum-${e.id}`, summary_language: `ga-se-lang-${e.id}` };
  return (
    <ActionForm triggerLabel={t('ga.security.draftSummary')} title={t('ga.security.draftSummary')} description={t('ga.security.draftSummaryHint')} submitLabel={t('ga.action.save')}
      reason="none" fields={ids} onOpen={() => { setText(e.public_summary ?? ''); setLang(e.summary_language ?? ''); }}
      validate={() => ({ public_summary: text.trim().length >= 50 ? undefined : t('ga.security.summaryTooShort'), summary_language: /^[a-z]{2,3}$/.test(lang) ? undefined : t('ga.security.languageCode') })}
      onSubmit={async () => {
        await api.post('/global/security/engagements/{engagementId}/summary', { path: { engagementId: e.id }, body: { public_summary: text.trim(), summary_language: lang } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextArea id={ids.public_summary} label={t('ga.security.publicSummary')} required value={text} onChange={(ev) => setText(ev.target.value)} error={errors.fieldError('public_summary')} />
          <TextField id={ids.summary_language} label={t('ga.security.summaryLanguage')} hint={t('ga.security.languageCode')} required dir="ltr" value={lang}
            onChange={(ev) => setLang(ev.target.value)} error={errors.fieldError('summary_language')} />
        </>
      )}
    </ActionForm>
  );
}

function SummaryDecision({ e, onDone }: { e: Engagement; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  if (e.summary_status === 'draft') {
    return (
      <ActionForm triggerLabel={t('ga.security.approveSummary')} title={t('ga.security.approveSummary')} description={t('ga.security.approveSummaryHint')} submitLabel={t('ga.security.approveSummary')}
        onSubmit={async (reason) => { await api.post('/global/security/engagements/{engagementId}/summary/approve', { path: { engagementId: e.id }, body: { reason } }); }} onDone={onDone} />
    );
  }
  if (e.summary_status === 'approved') {
    return (
      <ActionForm triggerLabel={t('ga.security.withdrawSummary')} tone="danger" triggerVariant="ghost" title={t('ga.security.withdrawSummary')} submitLabel={t('ga.security.withdrawSummary')}
        onSubmit={async (reason) => { await api.post('/global/security/engagements/{engagementId}/summary/withdraw', { path: { engagementId: e.id }, body: { reason } }); }} onDone={onDone} />
    );
  }
  return null;
}

function Progress({ e, onDone }: { e: Engagement; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const next = e.status === 'planned' ? 'in_progress' : e.status === 'in_progress' ? 'completed' : null;
  if (!next) return null;
  return (
    <ActionForm triggerLabel={t(`ga.security.mark.${next}`)} title={t(`ga.security.mark.${next}`)} submitLabel={t(`ga.security.mark.${next}`)}
      onSubmit={async (reason) => {
        await api.patch('/global/security/engagements/{engagementId}', { path: { engagementId: e.id },
          body: { status: next, ...(next === 'completed' ? { ends_on: new Date().toISOString().slice(0, 10) } : {}), reason } });
      }} onDone={onDone} />
  );
}

/**
 * Vulnerability disclosure (M22, migration 0062): reports received at the
 * published security contact, triaged with every change logged and audited;
 * and the independent engagements (penetration tests, bug bounties) whose
 * public summary the website shows once a second super administrator has
 * approved it. The website shows nothing until then.
 */
export function Security() {
  const { t, fmt } = useI18n();
  const { api, role } = useSession();
  useEffect(() => { document.title = `${t('ga.nav.security')} · ${t('ga.brand.title')}`; }, [t]);
  const loaded = useLoad(async () => {
    const [reports, engagements] = await Promise.all([api.get('/global/security/vulnerability-reports'), api.get('/global/security/engagements')]);
    return { reports: reports as Report[], engagements: engagements as Engagement[] };
  }, []);
  const d = loaded.data;
  const superAdmin = can.superOnly(role);
  return (
    <div className="ga-page" aria-busy={loaded.loading}>
      <PageHeader title={t('ga.security.title')} intro={t('ga.security.intro')} actions={<RecordReport onDone={loaded.reload} />} />
      {loaded.loading && !d && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {d && (
        <>
          <Section id="ga-security-reports" title={t('ga.security.reports')}>
            <Table caption={t('ga.security.reports')} rows={d.reports} rowKey={(r: Report) => r.id} empty={t('ga.security.noReports')} reflow="cards"
              columns={[
                { key: 'ref', header: t('ga.security.reference'), rowHeader: true, cell: (r: Report) => <Code>{r.reference}</Code> },
                { key: 'title', header: t('ga.security.reportTitle'), cell: (r: Report) => r.title },
                { key: 'sev', header: t('ga.security.severity'), cell: (r: Report) => t(`ga.security.severity.${r.severity}`) },
                { key: 'status', header: t('ga.field.status'), cell: (r: Report) => <StatusTag status={r.status} /> },
                { key: 'at', header: t('ga.security.receivedAt'), cell: (r: Report) => fmt.dateTime(r.received_at) },
                { key: 'act', header: t('ga.field.actions'), cell: (r: Report) => <Triage r={r} onDone={loaded.reload} /> },
              ]} />
          </Section>
          <Section id="ga-security-engagements" title={t('ga.security.engagements')} actions={superAdmin && <RecordEngagement onDone={loaded.reload} />}>
            <p className="ga-muted">{t('ga.security.engagementsHint')}</p>
            <Table caption={t('ga.security.engagements')} rows={d.engagements} rowKey={(r: Engagement) => r.id} empty={t('ga.security.noEngagements')} reflow="cards"
              columns={[
                { key: 'kind', header: t('ga.security.kind'), rowHeader: true, cell: (r: Engagement) => t(`ga.security.kind.${r.kind}`) },
                { key: 'prov', header: t('ga.security.provider'), cell: (r: Engagement) => r.provider_name },
                { key: 'dates', header: t('ga.security.dates'), cell: (r: Engagement) => (r.ends_on ? `${fmt.calendarDate(r.starts_on)} – ${fmt.calendarDate(r.ends_on)}` : fmt.calendarDate(r.starts_on)) },
                { key: 'status', header: t('ga.field.status'), cell: (r: Engagement) => <StatusTag status={r.status} /> },
                { key: 'pub', header: t('ga.security.publicSummary'), cell: (r: Engagement) => t(`ga.security.summaryStatus.${r.summary_status}`) },
                ...(superAdmin ? [{ key: 'act', header: t('ga.field.actions'), cell: (r: Engagement) => (
                  <div className="ga-actions"><Progress e={r} onDone={loaded.reload} /><DraftSummary e={r} onDone={loaded.reload} /><SummaryDecision e={r} onDone={loaded.reload} /></div>
                ) }] : []),
              ]} />
          </Section>
        </>
      )}
    </div>
  );
}
