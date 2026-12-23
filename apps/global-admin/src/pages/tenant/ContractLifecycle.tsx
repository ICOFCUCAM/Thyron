import { Badge, Checkbox, DateField, Link, Select, StatusTag, Table, TextArea, TextField, useI18n } from '@thyron/ui';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useSession } from '../../app/session.js';
import { ActionForm } from '../../components/ActionForm.js';
import { Code, Facts, Loading, PageHeader, Section } from '../../components/Layout.js';
import { LoadError } from '../../components/Problem.js';
import { all, splitList, useLoad } from '../../lib/load.js';
import type {
  ApprovalMatrix, ContractAmendment, ContractApproval, ContractDocument, ContractLifecycle, IpSchedule, Licence, MaintenancePeriod, Milestone, SlaCommitment, Subcontract,
} from '../../lib/types.js';

/** The 14 contract documents of specification 11 §9.1. */
export const DOCUMENT_TYPES = ['master_services_agreement', 'software_licence_agreement', 'statement_of_work', 'implementation_acceptance_schedule',
  'data_processing_agreement', 'security_data_residency_schedule', 'service_level_agreement', 'maintenance_support_agreement', 'infrastructure_hosting_schedule',
  'training_knowledge_transfer_schedule', 'change_control_procedure', 'business_continuity_dr_schedule', 'audit_compliance_schedule', 'exit_transition_schedule'] as const;
export const CAPACITIES = ['commercial', 'legal', 'executive', 'security', 'board'] as const;
const SHA = /^[0-9a-f]{64}$/;
const UNITS = ['percent', 'milliseconds', 'seconds', 'minutes', 'hours', 'days', 'count'] as const;
const OWNERSHIP = ['thyron_retained', 'customer_licensed_internal_use', 'assigned_to_customer'] as const;
const SERVICES = ['implementation', 'integration', 'hosting', 'managed_operations', 'support', 'training', 'development'] as const;
const DATA_ACCESS = ['none', 'metadata', 'customer_data'] as const;
const SUB_NEXT: Record<string, string[]> = { draft: ['approved', 'withdrawn'], approved: ['active', 'withdrawn'], active: ['ended'], ended: [], withdrawn: [] };
const short = (s: string | null | undefined) => (s ? `${s.slice(0, 12)}…` : '—');

interface Data {
  lc: ContractLifecycle; documents: ContractDocument[]; approvals: ContractApproval[]; amendments: ContractAmendment[]; milestones: Milestone[];
  sla: SlaCommitment[]; ip: IpSchedule[]; subcontracts: Subcontract[]; licences: Licence[]; matrix: ApprovalMatrix;
}

function useDraftAmendments(d: Data) {
  return d.amendments.filter((a) => a.status === 'draft');
}

function AmendmentSelect({ id, value, set, d, required }: { id: string; value: string; set: (v: string) => void; d: Data; required: boolean }) {
  const { t, fmt } = useI18n();
  const drafts = useDraftAmendments(d);
  return (
    <Select id={id} label={t('ga.lifecycle.underAmendment')} required={required} hint={t(required ? 'ga.lifecycle.amendmentRequired' : 'ga.lifecycle.amendmentOptional')}
      value={value} onChange={(e) => set(e.target.value)} placeholder={required ? t('ga.form.choose') : t('ga.lifecycle.noAmendment')}
      options={drafts.map((a) => ({ value: a.id, label: t('ga.lifecycle.amendmentLabel', { no: fmt.number(a.amendment_no), date: fmt.calendarDate(a.effective_at) }) }))} />
  );
}

const signedLike = (status: string) => ['signed', 'active', 'expired', 'terminated'].includes(status);

// ------------------------------------------------------------------ documents
function RecordDocument({ d, onDone }: { d: Data; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const k = d.lc.contract;
  const empty = { type: '', title: '', key: '', sha: '', amendment: '', note: '' };
  const [f, setF] = useState(empty);
  const after = signedLike(k.status);
  const b = 'ga-doc';
  const ids = { document_type: `${b}-t`, title: `${b}-ti`, storage_key: `${b}-k`, content_sha256: `${b}-h`, amendment_id: `${b}-a`, note: `${b}-n` };
  return (
    <ActionForm triggerLabel={t('ga.lifecycle.recordDocument')} title={t('ga.lifecycle.recordDocument')} description={t('ga.lifecycle.recordDocumentHint')} submitLabel={t('ga.action.save')}
      fields={ids} onOpen={() => setF(empty)}
      validate={() => ({
        document_type: f.type ? undefined : t('ga.form.required'), storage_key: f.key.trim() && !/\s/.test(f.key.trim()) ? undefined : t('ga.lifecycle.storageKeyInvalid'),
        content_sha256: SHA.test(f.sha.trim()) ? undefined : t('ga.lifecycle.shaInvalid'), amendment_id: after && !f.amendment ? t('ga.form.required') : undefined,
      })}
      onSubmit={async (reason) => {
        await api.post('/global/contracts/{contractId}/documents', { path: { contractId: k.id }, body: { document_type: f.type as ContractDocument['document_type'],
          storage_key: f.key.trim(), content_sha256: f.sha.trim(), reason, ...(f.title.trim() ? { title: f.title.trim() } : {}),
          ...(f.amendment ? { amendment_id: f.amendment } : {}), ...(f.note.trim() ? { note: f.note.trim() } : {}) } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.document_type} label={t('ga.field.documentType')} required value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} placeholder={t('ga.form.choose')}
            options={DOCUMENT_TYPES.map((x) => ({ value: x, label: t(`ga.documentType.${x}`) }))} error={errors.fieldError('document_type')} />
          <TextField id={ids.title} label={t('ga.field.title')} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} error={errors.fieldError('title')} />
          <TextField id={ids.storage_key} label={t('ga.field.storageKey')} hint={t('ga.lifecycle.storageKeyHint')} required dir="ltr" value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} error={errors.fieldError('storage_key')} />
          <TextField id={ids.content_sha256} label={t('ga.field.sha256')} required dir="ltr" value={f.sha} onChange={(e) => setF({ ...f, sha: e.target.value })} error={errors.fieldError('content_sha256')} />
          <AmendmentSelect id={ids.amendment_id} value={f.amendment} set={(amendment) => setF({ ...f, amendment })} d={d} required={after} />
          <TextArea id={ids.note} label={t('ga.field.note')} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} error={errors.fieldError('note')} />
        </>
      )}
    </ActionForm>
  );
}

// ------------------------------------------------------------------ approvals
function RecordApproval({ d, onDone }: { d: Data; onDone: () => void }) {
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const k = d.lc.contract;
  const empty = { subject: 'contract', capacity: '', decision: 'approved', delegated: false, reference: '', note: '' };
  const [f, setF] = useState(empty);
  const subjects = [
    { value: 'contract', label: t('ga.lifecycle.subjectContract', { reference: k.reference }) },
    ...d.amendments.filter((a) => a.status === 'draft').map((a) => ({ value: `amendment:${a.id}`, label: t('ga.lifecycle.amendmentLabel', { no: fmt.number(a.amendment_no), date: fmt.calendarDate(a.effective_at) }) })),
    ...d.ip.filter((x) => x.status === 'draft').map((x) => ({ value: `ip_schedule:${x.id}`, label: t('ga.lifecycle.subjectIp', { deliverable: x.deliverable }) })),
    ...d.subcontracts.filter((x) => x.status === 'draft').map((x) => ({ value: `subcontract:${x.id}`, label: t('ga.lifecycle.subjectSubcontract', { name: x.subcontractor_name }) })),
  ];
  const b = 'ga-appr';
  const ids = { subject: `${b}-s`, capacity: `${b}-c`, decision: `${b}-d`, delegated: `${b}-dl`, decision_reference: `${b}-r`, note: `${b}-n` };
  const needsRef = f.capacity === 'board' || f.delegated;
  return (
    <ActionForm triggerLabel={t('ga.lifecycle.recordApproval')} title={t('ga.lifecycle.recordApproval')} description={t('ga.lifecycle.recordApprovalHint')} submitLabel={t('ga.lifecycle.recordDecision')}
      reason="none" fields={ids} onOpen={() => setF(empty)}
      validate={() => ({ capacity: f.capacity ? undefined : t('ga.form.required'), decision_reference: needsRef && f.reference.trim().length < 3 ? t('ga.lifecycle.referenceRequired') : undefined })}
      onSubmit={async () => {
        const [subject, subjectId] = f.subject.split(':');
        await api.post('/global/contracts/{contractId}/approvals', { path: { contractId: k.id }, body: { subject: subject as 'contract', ...(subjectId ? { subject_id: subjectId } : {}),
          capacity: f.capacity as ContractApproval['capacity'], decision: f.decision as 'approved', delegated: f.delegated,
          ...(f.reference.trim() ? { decision_reference: f.reference.trim() } : {}), ...(f.note.trim() ? { note: f.note.trim() } : {}) } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.subject} label={t('ga.field.subject')} required value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} options={subjects} error={errors.fieldError('subject')} />
          <Select id={ids.capacity} label={t('ga.field.capacity')} hint={t('ga.lifecycle.capacityHint')} required value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })}
            placeholder={t('ga.form.choose')} options={CAPACITIES.map((x) => ({ value: x, label: t(`ga.capacity.${x}`) }))} error={errors.fieldError('capacity')} />
          <Select id={ids.decision} label={t('ga.field.decision')} required value={f.decision} onChange={(e) => setF({ ...f, decision: e.target.value })}
            options={['approved', 'refused'].map((x) => ({ value: x, label: t(`ga.decision.${x}`) }))} error={errors.fieldError('decision')} />
          {f.capacity === 'executive' && <Checkbox id={ids.delegated} label={t('ga.lifecycle.delegated')} checked={f.delegated} onChange={(e) => setF({ ...f, delegated: e.target.checked })} />}
          <TextField id={ids.decision_reference} label={t('ga.field.decisionReference')} hint={t('ga.lifecycle.referenceHint')} required={needsRef} dir="ltr" value={f.reference}
            onChange={(e) => setF({ ...f, reference: e.target.value })} error={errors.fieldError('decision_reference')} />
          <TextArea id={ids.note} label={t('ga.field.note')} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} error={errors.fieldError('note')} />
        </>
      )}
    </ActionForm>
  );
}

// ------------------------------------------------------------------ amendments
function RecordAmendment({ d, onDone }: { d: Data; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const k = d.lc.contract;
  const empty = { effective: '', summary: '', termEnd: '', notice: '' };
  const [f, setF] = useState(empty);
  const b = 'ga-amd';
  const ids = { effective_at: `${b}-e`, summary: `${b}-s`, changes: `${b}-te`, notice: `${b}-n` };
  const notice = splitList(f.notice).map(Number);
  return (
    <ActionForm triggerLabel={t('ga.lifecycle.recordAmendment')} title={t('ga.lifecycle.recordAmendment')} description={t('ga.lifecycle.recordAmendmentHint')} submitLabel={t('ga.action.save')}
      fields={ids} disabled={!['signed', 'active'].includes(k.status)} onOpen={() => setF(empty)}
      validate={() => ({
        effective_at: f.effective ? undefined : t('ga.form.required'), summary: f.summary.trim().length >= 5 ? undefined : t('ga.lifecycle.summaryTooShort'),
        notice: f.notice && notice.some((n) => !Number.isInteger(n) || n < 1 || n > 365) ? t('ga.lifecycle.noticeInvalid') : undefined,
      })}
      onSubmit={async (reason) => {
        const contract = { ...(f.termEnd ? { term_end: f.termEnd } : {}), ...(f.notice ? { renewal_notice_days: notice } : {}) };
        await api.post('/global/contracts/{contractId}/amendments', { path: { contractId: k.id }, body: { effective_at: f.effective, summary: f.summary.trim(), reason,
          changes: Object.keys(contract).length ? { contract } : {} } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <DateField id={ids.effective_at} label={t('ga.field.effectiveAt')} required value={f.effective} onChange={(v) => setF({ ...f, effective: v })} error={errors.fieldError('effective_at')} />
          <TextArea id={ids.summary} label={t('ga.field.summary')} required value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} error={errors.fieldError('summary')} />
          <DateField id={ids.changes} label={t('ga.lifecycle.newTermEnd')} value={f.termEnd} onChange={(v) => setF({ ...f, termEnd: v })} error={errors.fieldError('changes')} />
          <TextField id={ids.notice} label={t('ga.lifecycle.newNoticeDays')} hint={t('ga.lifecycle.noticeHint')} dir="ltr" inputMode="numeric" value={f.notice}
            onChange={(e) => setF({ ...f, notice: e.target.value })} error={errors.fieldError('notice')} />
        </>
      )}
    </ActionForm>
  );
}

function AmendmentActions({ a, onDone }: { a: ContractAmendment; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  return (
    <span className="ga-actions">
      {a.status === 'draft' && (
        <ActionForm triggerLabel={t('ga.lifecycle.approve')} title={t('ga.lifecycle.approveAmendment')} description={t('ga.lifecycle.approveAmendmentHint')} submitLabel={t('ga.lifecycle.approve')}
          onSubmit={async (reason) => { await api.post('/global/amendments/{amendmentId}/approve', { path: { amendmentId: a.id }, body: { reason } }); }} onDone={onDone} />
      )}
      {(a.status === 'draft' || a.status === 'approved') && (
        <ActionForm triggerLabel={t('ga.lifecycle.cancel')} tone="danger" title={t('ga.lifecycle.cancelAmendment')} submitLabel={t('ga.lifecycle.cancel')}
          onSubmit={async (reason) => { await api.post('/global/amendments/{amendmentId}/cancel', { path: { amendmentId: a.id }, body: { reason } }); }} onDone={onDone} />
      )}
    </span>
  );
}

function ApplyDue({ contractId, onDone }: { contractId: string; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  return (
    <ActionForm triggerLabel={t('ga.lifecycle.applyDue')} title={t('ga.lifecycle.applyDue')} description={t('ga.lifecycle.applyDueHint')} submitLabel={t('ga.lifecycle.applyDue')}
      onSubmit={async (reason) => { await api.post('/global/contracts/{contractId}/amendments/apply', { path: { contractId }, body: { reason } }); }} onDone={onDone} />
  );
}

// ------------------------------------------------------------------ milestones
function AddMilestone({ d, onDone }: { d: Data; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const next = Math.max(0, ...d.milestones.map((m) => m.sequence)) + 1;
  const empty = { name: '', pct: '', criteria: '', due: '', gate: true };
  const [f, setF] = useState(empty);
  const b = 'ga-ms';
  const ids = { name: `${b}-n`, payment_percentage: `${b}-p`, acceptance_criteria: `${b}-c`, due_on: `${b}-d` };
  const used = d.milestones.reduce((s, m) => s + Number(m.payment_percentage), 0);
  return (
    <ActionForm triggerLabel={t('ga.lifecycle.addMilestone')} title={t('ga.lifecycle.addMilestone')} description={t('ga.lifecycle.milestoneHint', { left: String(Math.max(0, 100 - used)) })}
      submitLabel={t('ga.action.save')} fields={ids} onOpen={() => setF(empty)}
      validate={() => {
        const p = Number(f.pct);
        return { name: f.name.trim().length >= 2 ? undefined : t('ga.form.required'), acceptance_criteria: f.criteria.trim().length >= 5 ? undefined : t('ga.form.required'),
          payment_percentage: f.pct === '' || !(p >= 0 && p <= 100) ? t('ga.lifecycle.percentInvalid') : used + p > 100 ? t('ga.lifecycle.over100') : undefined };
      }}
      onSubmit={async (reason) => {
        await api.post('/global/contracts/{contractId}/milestones', { path: { contractId: d.lc.contract.id }, body: { sequence: next, name: f.name.trim(), payment_percentage: Number(f.pct),
          acceptance_criteria: f.criteria.trim(), payment_requires_acceptance: f.gate, reason, ...(f.due ? { due_on: f.due } : {}) } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.name} label={t('ga.field.name')} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={errors.fieldError('name')} />
          <TextField id={ids.payment_percentage} label={t('ga.field.paymentPercentage')} required inputMode="decimal" dir="ltr" value={f.pct} onChange={(e) => setF({ ...f, pct: e.target.value })} error={errors.fieldError('payment_percentage')} />
          <TextArea id={ids.acceptance_criteria} label={t('ga.field.acceptanceCriteria')} required value={f.criteria} onChange={(e) => setF({ ...f, criteria: e.target.value })} error={errors.fieldError('acceptance_criteria')} />
          <DateField id={ids.due_on} label={t('ga.field.dueOn')} value={f.due} onChange={(v) => setF({ ...f, due: v })} error={errors.fieldError('due_on')} />
          <Checkbox label={t('ga.lifecycle.paymentGated')} checked={f.gate} onChange={(e) => setF({ ...f, gate: e.target.checked })} />
        </>
      )}
    </ActionForm>
  );
}

function RecordAcceptance({ m, onDone }: { m: Milestone; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const empty = { ref: '', sha: '', note: '' };
  const [f, setF] = useState(empty);
  const b = `ga-acc-${m.id}`;
  const ids = { evidence_ref: `${b}-r`, evidence_sha256: `${b}-h`, note: `${b}-n` };
  return (
    <ActionForm triggerLabel={t('ga.lifecycle.recordAcceptance')} title={t('ga.lifecycle.recordAcceptanceTitle', { name: m.name })} description={t('ga.lifecycle.recordAcceptanceHint')}
      submitLabel={t('ga.lifecycle.recordAcceptance')} fields={ids} onOpen={() => setF(empty)}
      validate={() => ({ evidence_ref: f.ref.trim().length >= 3 ? undefined : t('ga.form.required'), evidence_sha256: SHA.test(f.sha.trim()) ? undefined : t('ga.lifecycle.shaInvalid') })}
      onSubmit={async (reason) => {
        await api.post('/global/milestones/{milestoneId}/acceptance', { path: { milestoneId: m.id }, body: { evidence_ref: f.ref.trim(), evidence_sha256: f.sha.trim(), reason,
          ...(f.note.trim() ? { note: f.note.trim() } : {}) } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.evidence_ref} label={t('ga.field.evidenceReference')} required dir="ltr" value={f.ref} onChange={(e) => setF({ ...f, ref: e.target.value })} error={errors.fieldError('evidence_ref')} />
          <TextField id={ids.evidence_sha256} label={t('ga.field.sha256')} required dir="ltr" value={f.sha} onChange={(e) => setF({ ...f, sha: e.target.value })} error={errors.fieldError('evidence_sha256')} />
          <TextArea id={ids.note} label={t('ga.field.note')} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} error={errors.fieldError('note')} />
        </>
      )}
    </ActionForm>
  );
}

// ------------------------------------------------------------------ SLA commitments
function AddSla({ d, onDone }: { d: Data; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const after = signedLike(d.lc.contract.status);
  const empty = { slo: '', metric: '', target: '', value: '', unit: '', period: '', credit: '', creditPct: '', amendment: '' };
  const [f, setF] = useState(empty);
  const b = 'ga-sla';
  const ids = { slo_code: `${b}-slo`, metric: `${b}-m`, target: `${b}-t`, target_value: `${b}-v`, target_unit: `${b}-u`, measurement_period: `${b}-p`, service_credit: `${b}-c`,
    service_credit_pct: `${b}-cp`, amendment_id: `${b}-a` };
  return (
    <ActionForm triggerLabel={t('ga.lifecycle.addSla')} title={t('ga.lifecycle.addSla')} description={t('ga.lifecycle.slaHint')} submitLabel={t('ga.action.save')} fields={ids} onOpen={() => setF(empty)}
      validate={() => ({
        metric: f.metric.trim().length >= 2 ? undefined : t('ga.form.required'), target: f.target.trim() ? undefined : t('ga.form.required'),
        measurement_period: f.period.trim().length >= 2 ? undefined : t('ga.form.required'), amendment_id: after && !f.amendment ? t('ga.form.required') : undefined,
        target_unit: (f.value === '') !== (f.unit === '') ? t('ga.lifecycle.valueWithUnit') : undefined,
      })}
      onSubmit={async (reason) => {
        await api.post('/global/contracts/{contractId}/sla-commitments', { path: { contractId: d.lc.contract.id }, body: { metric: f.metric.trim(), target: f.target.trim(),
          measurement_period: f.period.trim(), reason, ...(f.slo ? { slo_code: f.slo } : {}), ...(f.value !== '' ? { target_value: Number(f.value), target_unit: f.unit as 'percent' } : {}),
          ...(f.credit.trim() ? { service_credit: f.credit.trim() } : {}), ...(f.creditPct ? { service_credit_pct: Number(f.creditPct) } : {}), ...(f.amendment ? { amendment_id: f.amendment } : {}) } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <Select id={ids.slo_code} label={t('ga.field.slo')} hint={t('ga.lifecycle.sloHint')} value={f.slo} onChange={(e) => setF({ ...f, slo: e.target.value })} placeholder={t('ga.lifecycle.noSlo')}
            options={d.matrix.service_level_objectives.map((s) => ({ value: s.code, label: s.code }))} error={errors.fieldError('slo_code')} />
          <TextField id={ids.metric} label={t('ga.field.metric')} required value={f.metric} onChange={(e) => setF({ ...f, metric: e.target.value })} error={errors.fieldError('metric')} />
          <TextField id={ids.target} label={t('ga.field.target')} required value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })} error={errors.fieldError('target')} />
          <TextField id={ids.target_value} label={t('ga.field.targetValue')} inputMode="decimal" dir="ltr" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} error={errors.fieldError('target_value')} />
          <Select id={ids.target_unit} label={t('ga.field.targetUnit')} value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} placeholder={t('ga.form.choose')}
            options={UNITS.map((u) => ({ value: u, label: t(`ga.unit.${u}`) }))} error={errors.fieldError('target_unit')} />
          <TextField id={ids.measurement_period} label={t('ga.field.measurementPeriod')} required value={f.period} onChange={(e) => setF({ ...f, period: e.target.value })} error={errors.fieldError('measurement_period')} />
          <TextField id={ids.service_credit} label={t('ga.field.serviceCredit')} value={f.credit} onChange={(e) => setF({ ...f, credit: e.target.value })} error={errors.fieldError('service_credit')} />
          <TextField id={ids.service_credit_pct} label={t('ga.field.serviceCreditPct')} inputMode="decimal" dir="ltr" value={f.creditPct} onChange={(e) => setF({ ...f, creditPct: e.target.value })} error={errors.fieldError('service_credit_pct')} />
          <AmendmentSelect id={ids.amendment_id} value={f.amendment} set={(amendment) => setF({ ...f, amendment })} d={d} required={after} />
        </>
      )}
    </ActionForm>
  );
}

function RetireSla({ s, d, onDone }: { s: SlaCommitment; d: Data; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const after = signedLike(d.lc.contract.status);
  const [amendment, setAmendment] = useState('');
  return (
    <ActionForm triggerLabel={t('ga.lifecycle.retire')} tone="danger" title={t('ga.lifecycle.retireSla', { metric: s.metric })} submitLabel={t('ga.lifecycle.retire')}
      fields={{ amendment_id: `ga-sla-r-${s.id}` }} onOpen={() => setAmendment('')}
      validate={() => ({ amendment_id: after && !amendment ? t('ga.form.required') : undefined })}
      onSubmit={async (reason) => { await api.post('/global/sla-commitments/{commitmentId}/retire', { path: { commitmentId: s.id }, body: { reason, ...(amendment ? { amendment_id: amendment } : {}) } }); }}
      onDone={onDone}>
      {() => <AmendmentSelect id={`ga-sla-r-${s.id}`} value={amendment} set={setAmendment} d={d} required={after} />}
    </ActionForm>
  );
}

// ------------------------------------------------------------------ IP schedules (§10.3)
function AddIpSchedule({ d, onDone }: { d: Data; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const after = signedLike(d.lc.contract.status);
  const empty = { deliverable: '', description: '', ownership: '', reusable: false, terms: '', back: '', valuation: '', agreement: '', sha: '', amendment: '' };
  const [f, setF] = useState(empty);
  const b = 'ga-ip';
  const ids = { deliverable: `${b}-d`, description: `${b}-ds`, ownership: `${b}-o`, licence_terms: `${b}-lt`, licence_back: `${b}-lb`, valuation_reference: `${b}-v`,
    agreement_reference: `${b}-ar`, agreement_sha256: `${b}-ah`, amendment_id: `${b}-a` };
  const assigned = f.ownership === 'assigned_to_customer';
  return (
    <ActionForm triggerLabel={t('ga.lifecycle.addIp')} title={t('ga.lifecycle.addIp')} description={t('ga.lifecycle.ipHint')} submitLabel={t('ga.action.save')} fields={ids} onOpen={() => setF(empty)}
      validate={() => ({
        deliverable: f.deliverable.trim().length >= 2 ? undefined : t('ga.form.required'), description: f.description.trim().length >= 5 ? undefined : t('ga.form.required'),
        ownership: f.ownership ? undefined : t('ga.form.required'), amendment_id: after && !f.amendment ? t('ga.form.required') : undefined,
        licence_terms: f.ownership === 'customer_licensed_internal_use' && f.terms.trim().length < 5 ? t('ga.form.required') : undefined,
        agreement_sha256: assigned && !SHA.test(f.sha.trim()) ? t('ga.lifecycle.shaInvalid') : undefined,
        valuation_reference: assigned && f.valuation.trim().length < 3 ? t('ga.form.required') : undefined,
        agreement_reference: assigned && f.agreement.trim().length < 3 ? t('ga.form.required') : undefined,
      })}
      onSubmit={async (reason) => {
        const opt = (k: string, v: string) => (v.trim() ? { [k]: v.trim() } : {});
        await api.post('/global/contracts/{contractId}/ip-schedules', { path: { contractId: d.lc.contract.id }, body: { deliverable: f.deliverable.trim(), description: f.description.trim(),
          ownership: f.ownership as IpSchedule['ownership'], reusable_platform_improvement: f.reusable, reason, ...opt('licence_terms', f.terms), ...opt('licence_back', f.back),
          ...opt('valuation_reference', f.valuation), ...opt('agreement_reference', f.agreement), ...opt('agreement_sha256', f.sha), ...(f.amendment ? { amendment_id: f.amendment } : {}) } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.deliverable} label={t('ga.field.deliverable')} required value={f.deliverable} onChange={(e) => setF({ ...f, deliverable: e.target.value })} error={errors.fieldError('deliverable')} />
          <TextArea id={ids.description} label={t('ga.field.description')} required value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} error={errors.fieldError('description')} />
          <Select id={ids.ownership} label={t('ga.field.ownership')} required value={f.ownership} onChange={(e) => setF({ ...f, ownership: e.target.value })} placeholder={t('ga.form.choose')}
            options={OWNERSHIP.map((o) => ({ value: o, label: t(`ga.ownership.${o}`) }))} error={errors.fieldError('ownership')} />
          <Checkbox label={t('ga.lifecycle.reusable')} checked={f.reusable} onChange={(e) => setF({ ...f, reusable: e.target.checked })} />
          <TextArea id={ids.licence_terms} label={t('ga.field.licenceTerms')} value={f.terms} onChange={(e) => setF({ ...f, terms: e.target.value })} error={errors.fieldError('licence_terms')} />
          <TextArea id={ids.licence_back} label={t('ga.field.licenceBack')} value={f.back} onChange={(e) => setF({ ...f, back: e.target.value })} error={errors.fieldError('licence_back')} />
          <TextField id={ids.valuation_reference} label={t('ga.field.valuationReference')} dir="ltr" value={f.valuation} onChange={(e) => setF({ ...f, valuation: e.target.value })} error={errors.fieldError('valuation_reference')} />
          <TextField id={ids.agreement_reference} label={t('ga.field.agreementReference')} dir="ltr" value={f.agreement} onChange={(e) => setF({ ...f, agreement: e.target.value })} error={errors.fieldError('agreement_reference')} />
          <TextField id={ids.agreement_sha256} label={t('ga.field.sha256')} dir="ltr" value={f.sha} onChange={(e) => setF({ ...f, sha: e.target.value })} error={errors.fieldError('agreement_sha256')} />
          <AmendmentSelect id={ids.amendment_id} value={f.amendment} set={(amendment) => setF({ ...f, amendment })} d={d} required={after} />
        </>
      )}
    </ActionForm>
  );
}

function IpActions({ x, onDone }: { x: IpSchedule; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  if (x.status !== 'draft') return null;
  return (
    <span className="ga-actions">
      <ActionForm triggerLabel={t('ga.lifecycle.approve')} title={t('ga.lifecycle.approveIp', { deliverable: x.deliverable })} description={t('ga.lifecycle.approveSubjectHint')} submitLabel={t('ga.lifecycle.approve')}
        onSubmit={async (reason) => { await api.post('/global/ip-schedules/{scheduleId}/approve', { path: { scheduleId: x.id }, body: { reason } }); }} onDone={onDone} />
      <ActionForm triggerLabel={t('ga.lifecycle.withdraw')} tone="danger" title={t('ga.lifecycle.withdraw')} submitLabel={t('ga.lifecycle.withdraw')}
        onSubmit={async (reason) => { await api.post('/global/ip-schedules/{scheduleId}/withdraw', { path: { scheduleId: x.id }, body: { reason } }); }} onDone={onDone} />
    </span>
  );
}

// ------------------------------------------------------------------ subcontracts
function AddSubcontract({ d, onDone }: { d: Data; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const empty = { name: '', services: [] as string[], scope: '', access: '', locations: '', security: '' };
  const [f, setF] = useState(empty);
  const b = 'ga-sub';
  const ids = { subcontractor_name: `${b}-n`, services: `${b}-s`, scope: `${b}-sc`, customer_data_access: `${b}-a`, locations: `${b}-l`, security_obligations: `${b}-so` };
  return (
    <ActionForm triggerLabel={t('ga.lifecycle.addSubcontract')} title={t('ga.lifecycle.addSubcontract')} description={t('ga.lifecycle.subcontractHint')} submitLabel={t('ga.action.save')}
      fields={ids} onOpen={() => setF(empty)}
      validate={() => ({
        subcontractor_name: f.name.trim().length >= 2 ? undefined : t('ga.form.required'), services: f.services.length ? undefined : t('ga.form.required'),
        scope: f.scope.trim().length >= 5 ? undefined : t('ga.form.required'), customer_data_access: f.access ? undefined : t('ga.form.required'),
        security_obligations: f.security.trim().length >= 5 ? undefined : t('ga.form.required'),
      })}
      onSubmit={async (reason) => {
        await api.post('/global/contracts/{contractId}/subcontracts', { path: { contractId: d.lc.contract.id }, body: { subcontractor_name: f.name.trim(),
          services: f.services as Subcontract['services'], scope: f.scope.trim(), customer_data_access: f.access as Subcontract['customer_data_access'],
          locations: splitList(f.locations), security_obligations: f.security.trim(), reason } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.subcontractor_name} label={t('ga.field.subcontractor')} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={errors.fieldError('subcontractor_name')} />
          <fieldset className="ga-fieldset" id={ids.services}>
            <legend>{t('ga.field.services')}</legend>
            {SERVICES.map((s) => (
              <label key={s} className="ga-check">
                <input type="checkbox" checked={f.services.includes(s)} onChange={(e) => setF({ ...f, services: e.target.checked ? [...f.services, s] : f.services.filter((x) => x !== s) })} />
                {' '}{t(`ga.subService.${s}`)}
              </label>
            ))}
            {errors.fieldError('services') && <p className="thy-field__error" role="alert">{errors.fieldError('services')}</p>}
          </fieldset>
          <TextArea id={ids.scope} label={t('ga.field.scope')} required value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })} error={errors.fieldError('scope')} />
          <Select id={ids.customer_data_access} label={t('ga.field.customerDataAccess')} required value={f.access} onChange={(e) => setF({ ...f, access: e.target.value })} placeholder={t('ga.form.choose')}
            options={DATA_ACCESS.map((x) => ({ value: x, label: t(`ga.dataAccess.${x}`) }))} error={errors.fieldError('customer_data_access')} />
          <TextField id={ids.locations} label={t('ga.field.locations')} hint={t('ga.lifecycle.locationsHint')} dir="ltr" value={f.locations} onChange={(e) => setF({ ...f, locations: e.target.value })} error={errors.fieldError('locations')} />
          <TextArea id={ids.security_obligations} label={t('ga.field.securityObligations')} required value={f.security} onChange={(e) => setF({ ...f, security: e.target.value })} error={errors.fieldError('security_obligations')} />
        </>
      )}
    </ActionForm>
  );
}

function SubcontractStatus({ x, onDone }: { x: Subcontract; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const next = SUB_NEXT[x.status] ?? [];
  const [status, setStatus] = useState('');
  if (next.length === 0) return null;
  return (
    <ActionForm triggerLabel={t('ga.action.change')} title={t('ga.lifecycle.subcontractStatus', { name: x.subcontractor_name })} description={t('ga.lifecycle.approveSubjectHint')}
      submitLabel={t('ga.action.save')} fields={{ status: `ga-sub-st-${x.id}` }} onOpen={() => setStatus('')}
      validate={() => ({ status: status ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => { await api.post('/global/subcontracts/{subcontractId}/status', { path: { subcontractId: x.id }, body: { status: status as 'approved', reason } }); }} onDone={onDone}>
      {(errors) => (
        <Select id={`ga-sub-st-${x.id}`} label={t('ga.field.newStatus')} required value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.form.choose')}
          options={next.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} error={errors.fieldError('status')} />
      )}
    </ActionForm>
  );
}

// ------------------------------------------------------------------ maintenance (§4.2, C-003)
function Maintenance({ licence, onChanged }: { licence: Licence; onChanged: () => void }) {
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const loaded = useLoad(async () => {
    const [periods, entitlement] = await Promise.all([all(api.paginate('/global/licences/{licenceId}/maintenance-periods', { path: { licenceId: licence.id } })),
      api.get('/global/licences/{licenceId}/release-entitlements', { path: { licenceId: licence.id } })]);
    return { periods, entitlement };
  }, [licence.id]);
  const empty = { start: '', end: '', fee: '' };
  const [f, setF] = useState(empty);
  const reload = () => { loaded.reload(); onChanged(); };
  const b = `ga-mp-${licence.id}`;
  const ids = { period_start: `${b}-s`, period_end: `${b}-e`, fee_percentage: `${b}-f` };
  const e = loaded.data?.entitlement;
  return (
    <article className="ga-card" aria-label={t('ga.lifecycle.maintenanceOf', { entity: licence.licensed_entity })}>
      <h3>{licence.licensed_entity} · <Code>{licence.licensed_version_scope ?? '—'}</Code></h3>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {e && (
        <Facts items={[
          { label: t('ga.field.maintenanceStanding'), value: <Badge tone={e.maintenance_standing === 'current' ? 'success' : e.maintenance_standing === 'lapsed' ? 'warning' : 'neutral'}>{t(`ga.maintenanceStanding.${e.maintenance_standing}`)}</Badge> },
          { label: t('ga.field.updatesUntil'), value: e.updates_entitled_until ? fmt.calendarDate(e.updates_entitled_until) : null },
          { label: t('ga.field.entitledReleases'), value: e.versions.filter((v) => v.entitlement === 'entitled').map((v) => v.version).join(', ') },
        ]} />
      )}
      <Table caption={t('ga.lifecycle.maintenanceCaption', { entity: licence.licensed_entity })} rows={loaded.data?.periods ?? []} rowKey={(r) => r.id} empty={t('ga.lifecycle.noMaintenance')}
        columns={[
          { key: 'period', header: t('ga.field.period'), rowHeader: true, cell: (r: MaintenancePeriod) => `${fmt.calendarDate(r.period_start)} – ${fmt.calendarDate(r.period_end)}` },
          { key: 'fee', header: t('ga.field.feePercentage'), align: 'end', cell: (r: MaintenancePeriod) => (r.fee_percentage === undefined ? '—' : fmt.number(r.fee_percentage)) },
          { key: 'covers', header: t('ga.field.covers'), cell: (r: MaintenancePeriod) => (r.covers ?? []).map((c) => t(`ga.covers.${c}`)).join(', ') },
          { key: 'status', header: t('ga.field.status'), cell: (r: MaintenancePeriod) => <StatusTag status={r.status} /> },
          { key: 'act', header: t('ga.field.actions'), cell: (r: MaintenancePeriod) => r.status === 'active' && (
            <ActionForm triggerLabel={t('ga.lifecycle.cancel')} tone="danger" title={t('ga.lifecycle.cancelMaintenance')} submitLabel={t('ga.lifecycle.cancel')}
              onSubmit={async (reason) => { await api.post('/global/maintenance-periods/{periodId}/cancel', { path: { periodId: r.id }, body: { reason } }); }} onDone={reload} />
          ) },
        ]} />
      <ActionForm triggerLabel={t('ga.lifecycle.addMaintenance')} title={t('ga.lifecycle.addMaintenance')} description={t('ga.lifecycle.maintenanceHint')} submitLabel={t('ga.action.save')}
        fields={ids} onOpen={() => setF(empty)}
        validate={() => ({
          period_start: f.start ? undefined : t('ga.form.required'), period_end: !f.end ? t('ga.form.required') : f.start && f.end <= f.start ? t('ga.rules.untilAfterFrom') : undefined,
          fee_percentage: f.fee !== '' && Number(f.fee) >= 0 && Number(f.fee) <= 100 ? undefined : t('ga.lifecycle.percentInvalid'),
        })}
        onSubmit={async (reason) => {
          await api.post('/global/licences/{licenceId}/maintenance-periods', { path: { licenceId: licence.id }, body: { period_start: f.start, period_end: f.end, fee_percentage: Number(f.fee), reason } });
        }} onDone={reload}>
        {(errors) => (
          <>
            <DateField id={ids.period_start} label={t('ga.field.periodStart')} required value={f.start} onChange={(v) => setF({ ...f, start: v })} error={errors.fieldError('period_start')} />
            <DateField id={ids.period_end} label={t('ga.field.periodEnd')} hint={t('ga.lifecycle.periodEndHint')} required value={f.end} onChange={(v) => setF({ ...f, end: v })} error={errors.fieldError('period_end')} />
            <TextField id={ids.fee_percentage} label={t('ga.field.feePercentage')} required inputMode="decimal" dir="ltr" value={f.fee} onChange={(e2) => setF({ ...f, fee: e2.target.value })} error={errors.fieldError('fee_percentage')} />
          </>
        )}
      </ActionForm>
    </article>
  );
}

// ------------------------------------------------------------------ the page
/** One contract's lifecycle (M18): documents, approvals, amendments, milestones, SLAs, IP, subcontracting and maintenance. */
export function ContractPage() {
  const { tenantId = '', contractId = '' } = useParams();
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const loaded = useLoad(async (): Promise<Data & { tenantName: string | null }> => {
    const p = { path: { contractId } };
    const [lc, documents, approvals, amendments, milestones, sla, ip, subcontracts, licences, matrix, tenants] = await Promise.all([
      api.get('/global/contracts/{contractId}/lifecycle', p), all(api.paginate('/global/contracts/{contractId}/documents', p)),
      all(api.paginate('/global/contracts/{contractId}/approvals', p)), all(api.paginate('/global/contracts/{contractId}/amendments', p)),
      all(api.paginate('/global/contracts/{contractId}/milestones', p)), all(api.paginate('/global/contracts/{contractId}/sla-commitments', p)),
      all(api.paginate('/global/contracts/{contractId}/ip-schedules', p)), all(api.paginate('/global/contracts/{contractId}/subcontracts', p)),
      all(api.paginate('/global/licences', { query: { tenant_id: tenantId } })), api.get('/global/approval-matrix'), all(api.paginate('/global/tenants')),
    ]);
    return { lc, documents, approvals, amendments, milestones, sla, ip, subcontracts, licences: licences.filter((l) => l.contract_id === contractId), matrix,
      tenantName: tenants.find((x) => x.id === tenantId)?.legal_name ?? null };
  }, [contractId]);
  const d = loaded.data;
  const k = d?.lc.contract;
  useEffect(() => { document.title = `${k?.reference ?? t('ga.lifecycle.one')} · ${t('ga.brand.title')}`; }, [k, t]);
  const crumbs = [{ label: t('ga.nav.tenants'), href: '/tenants' }, { label: d?.tenantName ?? t('ga.tenants.one'), href: `/tenants/${tenantId}` }, { label: k?.reference ?? t('ga.lifecycle.one') }];
  const amendmentNo = (id: string | null | undefined) => (id ? d?.amendments.find((a) => a.id === id)?.amendment_no : undefined);
  const subjectLabel = (r: ContractApproval) => {
    if (r.subject === 'contract') return t('ga.lifecycle.subject.contract');
    if (r.subject === 'amendment') return t('ga.lifecycle.subject.amendment', { no: String(amendmentNo(r.subject_id) ?? '?') });
    if (r.subject === 'ip_schedule') return t('ga.lifecycle.subject.ip_schedule', { name: d?.ip.find((x) => x.id === r.subject_id)?.deliverable ?? '' });
    return t('ga.lifecycle.subject.subcontract', { name: d?.subcontracts.find((x) => x.id === r.subject_id)?.subcontractor_name ?? '' });
  };
  const total = d ? d.milestones.reduce((s, m) => s + Number(m.payment_percentage), 0) : 0;
  return (
    <div className="ga-page" aria-busy={loaded.loading}>
      <PageHeader title={k ? t('ga.lifecycle.title', { reference: k.reference }) : t('ga.lifecycle.one')} intro={t('ga.lifecycle.intro')} crumbs={crumbs} />
      {loaded.loading && !d && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {d && k && (
        <>
          <Section id="ga-lc-terms" title={t('ga.lifecycle.terms')}>
            <Facts items={[
              { label: t('ga.field.contractType'), value: t(`ga.contractType.${k.contract_type}`) },
              { label: t('ga.field.edition'), value: k.edition ? t(`ga.edition.${k.edition}`) : null },
              { label: t('ga.field.status'), value: <StatusTag status={k.status} /> },
              { label: t('ga.field.approvalAuthority'), value: k.approval_authority ? t(`ga.authority.${k.approval_authority}`) : null },
              { label: t('ga.field.approvedBy'), value: k.approved_by },
              { label: t('ga.field.term'), value: k.term_start ? `${fmt.calendarDate(k.term_start)} – ${k.term_end ? fmt.calendarDate(k.term_end) : '…'}` : null },
              { label: t('ga.field.renewalNotice'), value: (k.renewal_notice_days ?? []).map((n) => t('ga.lifecycle.days', { n: fmt.number(n) })).join(', ') },
            ]} />
          </Section>

          <Section id="ga-lc-readiness" title={t('ga.lifecycle.readiness')}>
            <p data-signable={d.lc.signable ? 'yes' : 'no'}>
              <Badge tone={d.lc.signable ? 'success' : 'warning'}>{d.lc.signable ? t('ga.lifecycle.signable') : t('ga.lifecycle.notSignable')}</Badge>
            </p>
            <Facts items={[
              { label: t('ga.lifecycle.missingDocuments'), value: d.lc.missing_documents.signature.map((x) => t(`ga.documentType.${x}`)).join(', ') || t('ga.lifecycle.none') },
              { label: t('ga.lifecycle.missingMaintenance'), value: d.lc.missing_documents.maintenance.map((x) => t(`ga.documentType.${x}`)).join(', ') || t('ga.lifecycle.none') },
              { label: t('ga.lifecycle.authorities'), value: d.lc.approval.authorities.map((a) => t(`ga.authority.${a}`)).join(', ') },
              { label: t('ga.lifecycle.unmet'), value: d.lc.approval.unmet.map((u) => t(`ga.capacity.${u.capacity}`)).join(', ') || t('ga.lifecycle.none') },
              { label: t('ga.lifecycle.draftIp'), value: fmt.number(d.lc.draft_ip_schedules) },
              { label: t('ga.lifecycle.digest'), value: <Code>{short(d.lc.approval.terms_digest)}</Code> },
            ]} />
            <p className="ga-muted">{t('ga.lifecycle.readinessHint')}</p>
          </Section>

          <Section id="ga-lc-documents" title={t('ga.lifecycle.documents')} actions={<RecordDocument d={d} onDone={loaded.reload} />}>
            <Table caption={t('ga.lifecycle.documents')} rows={d.documents} rowKey={(r) => r.id} empty={t('ga.lifecycle.noDocuments')}
              columns={[
                { key: 'type', header: t('ga.field.documentType'), rowHeader: true, cell: (r) => t(`ga.documentType.${r.document_type}`) },
                { key: 'v', header: t('ga.field.version'), align: 'end', cell: (r) => fmt.number(r.version) },
                { key: 'title', header: t('ga.field.title'), cell: (r) => r.title ?? '—' },
                { key: 'key', header: t('ga.field.storageKey'), cell: (r) => <Code>{r.storage_key}</Code> },
                { key: 'sha', header: t('ga.field.sha256'), cell: (r) => <Code>{short(r.content_sha256)}</Code> },
                { key: 'amd', header: t('ga.lifecycle.underAmendment'), cell: (r) => (amendmentNo(r.amendment_id) ? fmt.number(amendmentNo(r.amendment_id)!) : '—') },
                { key: 'at', header: t('ga.field.recordedAt'), cell: (r) => fmt.date(r.created_at) },
              ]} />
          </Section>

          <Section id="ga-lc-approvals" title={t('ga.lifecycle.approvals')} actions={<RecordApproval d={d} onDone={loaded.reload} />}>
            <p className="ga-muted">{t('ga.lifecycle.approvalsHint')}</p>
            <Table caption={t('ga.lifecycle.approvals')} rows={d.approvals} rowKey={(r) => r.id} empty={t('ga.lifecycle.noApprovals')}
              columns={[
                { key: 'subject', header: t('ga.field.subject'), rowHeader: true, cell: subjectLabel },
                { key: 'cap', header: t('ga.field.capacity'), cell: (r) => `${t(`ga.capacity.${r.capacity}`)}${r.delegated ? ` · ${t('ga.lifecycle.delegatedShort')}` : ''}` },
                { key: 'dec', header: t('ga.field.decision'), cell: (r) => <Badge tone={r.decision === 'approved' ? 'success' : 'danger'}>{t(`ga.decision.${r.decision}`)}</Badge> },
                { key: 'who', header: t('ga.field.approver'), cell: (r) => `${r.approver_name} (${r.approver_title})` },
                { key: 'ref', header: t('ga.field.decisionReference'), cell: (r) => r.decision_reference ?? '—' },
                { key: 'digest', header: t('ga.lifecycle.digest'), cell: (r) => <Code>{short(r.terms_digest)}</Code> },
                { key: 'at', header: t('ga.field.decidedAt'), cell: (r) => fmt.date(r.decided_at) },
              ]} />
          </Section>

          <Section id="ga-lc-amendments" title={t('ga.lifecycle.amendments')}
            actions={<><RecordAmendment d={d} onDone={loaded.reload} /><ApplyDue contractId={k.id} onDone={loaded.reload} /></>}>
            <Table caption={t('ga.lifecycle.amendments')} rows={d.amendments} rowKey={(r) => r.id} empty={t('ga.lifecycle.noAmendments')}
              columns={[
                { key: 'no', header: t('ga.field.number'), rowHeader: true, align: 'end', cell: (r) => fmt.number(r.amendment_no) },
                { key: 'eff', header: t('ga.field.effectiveAt'), cell: (r) => fmt.calendarDate(r.effective_at) },
                { key: 'sum', header: t('ga.field.summary'), cell: (r) => r.summary },
                { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
                { key: 'by', header: t('ga.field.approvedBy'), cell: (r) => r.approved_by ?? '—' },
                { key: 'act', header: t('ga.field.actions'), cell: (r) => <AmendmentActions a={r} onDone={loaded.reload} /> },
              ]} />
          </Section>

          <Section id="ga-lc-milestones" title={t('ga.lifecycle.milestones')} actions={<AddMilestone d={d} onDone={loaded.reload} />}>
            <p className="ga-muted" data-milestone-total={total}>{t('ga.lifecycle.milestoneTotal', { total: fmt.number(total) })}</p>
            <Table caption={t('ga.lifecycle.milestones')} rows={d.milestones} rowKey={(r) => r.id} empty={t('ga.lifecycle.noMilestones')}
              columns={[
                { key: 'seq', header: t('ga.field.number'), align: 'end', cell: (r) => fmt.number(r.sequence) },
                { key: 'name', header: t('ga.field.name'), rowHeader: true, cell: (r) => r.name },
                { key: 'pct', header: t('ga.field.paymentPercentage'), align: 'end', cell: (r) => fmt.number(r.payment_percentage) },
                { key: 'due', header: t('ga.field.dueOn'), cell: (r) => (r.due_on ? fmt.calendarDate(r.due_on) : '—') },
                { key: 'acc', header: t('ga.field.accepted'), cell: (r) => (r.accepted_at ? `${r.accepted_by ?? ''} · ${fmt.date(r.accepted_at)}` : t('ga.lifecycle.notAccepted')) },
                { key: 'act', header: t('ga.field.actions'), cell: (r) => !r.accepted_at && <RecordAcceptance m={r} onDone={loaded.reload} /> },
              ]} />
          </Section>

          <Section id="ga-lc-sla" title={t('ga.lifecycle.sla')} actions={<AddSla d={d} onDone={loaded.reload} />}>
            <Table caption={t('ga.lifecycle.sla')} rows={d.sla} rowKey={(r) => r.id} empty={t('ga.lifecycle.noSla')}
              columns={[
                { key: 'metric', header: t('ga.field.metric'), rowHeader: true, cell: (r) => r.metric },
                { key: 'slo', header: t('ga.field.slo'), cell: (r) => (r.slo_code ? <Code>{r.slo_code}</Code> : '—') },
                { key: 'target', header: t('ga.field.target'), cell: (r) => r.target },
                { key: 'period', header: t('ga.field.measurementPeriod'), cell: (r) => r.measurement_period },
                { key: 'credit', header: t('ga.field.serviceCredit'), cell: (r) => r.service_credit ?? (r.service_credit_pct !== null && r.service_credit_pct !== undefined ? `${fmt.number(r.service_credit_pct)} %` : '—') },
                { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
                { key: 'act', header: t('ga.field.actions'), cell: (r) => r.status === 'active' && <RetireSla s={r} d={d} onDone={loaded.reload} /> },
              ]} />
          </Section>

          <Section id="ga-lc-ip" title={t('ga.lifecycle.ip')} actions={<AddIpSchedule d={d} onDone={loaded.reload} />}>
            <Table caption={t('ga.lifecycle.ip')} rows={d.ip} rowKey={(r) => r.id} empty={t('ga.lifecycle.noIp')}
              columns={[
                { key: 'del', header: t('ga.field.deliverable'), rowHeader: true, cell: (r) => r.deliverable },
                { key: 'own', header: t('ga.field.ownership'), cell: (r) => t(`ga.ownership.${r.ownership}`) },
                { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
                { key: 'by', header: t('ga.field.approvedBy'), cell: (r) => r.approved_by ?? '—' },
                { key: 'act', header: t('ga.field.actions'), cell: (r) => <IpActions x={r} onDone={loaded.reload} /> },
              ]} />
          </Section>

          <Section id="ga-lc-sub" title={t('ga.lifecycle.subcontracts')} actions={<AddSubcontract d={d} onDone={loaded.reload} />}>
            <Table caption={t('ga.lifecycle.subcontracts')} rows={d.subcontracts} rowKey={(r) => r.id} empty={t('ga.lifecycle.noSubcontracts')}
              columns={[
                { key: 'name', header: t('ga.field.subcontractor'), rowHeader: true, cell: (r) => r.subcontractor_name },
                { key: 'svc', header: t('ga.field.services'), cell: (r) => r.services.map((s) => t(`ga.subService.${s}`)).join(', ') },
                { key: 'access', header: t('ga.field.customerDataAccess'), cell: (r) => t(`ga.dataAccess.${r.customer_data_access}`) },
                { key: 'major', header: t('ga.field.major'), cell: (r) => (r.major ? t('ga.lifecycle.major') : t('ga.lifecycle.minor')) },
                { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
                { key: 'act', header: t('ga.field.actions'), cell: (r) => <SubcontractStatus x={r} onDone={loaded.reload} /> },
              ]} />
          </Section>

          <Section id="ga-lc-maintenance" title={t('ga.lifecycle.maintenance')}>
            <p className="ga-muted">{t('ga.lifecycle.maintenanceIntro')}</p>
            {d.licences.filter((l) => l.licence_model === 'perpetual').length === 0
              ? <p>{t('ga.lifecycle.noPerpetual')}</p>
              : d.licences.filter((l) => l.licence_model === 'perpetual').map((l) => <Maintenance key={l.id} licence={l} onChanged={loaded.reload} />)}
          </Section>
          <p><Link href={`/tenants/${tenantId}`}>{t('ga.lifecycle.back')}</Link></p>
        </>
      )}
    </div>
  );
}
