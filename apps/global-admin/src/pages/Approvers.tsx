import { Select, StatusTag, Table, TextField, useI18n } from '@thyron/ui';
import { useEffect, useState } from 'react';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Loading, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, useLoad } from '../lib/load.js';
import type { ApproverCapacity } from '../lib/types.js';
import { CAPACITIES } from './tenant/ContractLifecycle.js';

function Grant({ onDone }: { onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  const empty = { operator: '', capacity: '', title: '' };
  const [f, setF] = useState(empty);
  const ids = { operator_id: 'ga-cap-op', capacity: 'ga-cap-c', title: 'ga-cap-t' };
  return (
    <ActionForm triggerLabel={t('ga.approvers.grant')} title={t('ga.approvers.grant')} description={t('ga.approvers.grantHint')} submitLabel={t('ga.approvers.grant')} triggerVariant="primary"
      fields={ids} onOpen={() => setF(empty)}
      validate={() => ({ operator_id: /^[0-9a-f-]{36}$/i.test(f.operator.trim()) ? undefined : t('ga.form.uuid'), capacity: f.capacity ? undefined : t('ga.form.required'),
        title: f.title.trim().length >= 2 ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => {
        await api.post('/global/approver-capacities', { body: { operator_id: f.operator.trim(), capacity: f.capacity as ApproverCapacity['capacity'], title: f.title.trim(), reason } });
      }} onDone={onDone}>
      {(errors) => (
        <>
          <TextField id={ids.operator_id} label={t('ga.approvers.operator')} hint={t('ga.approvers.operatorHint')} required dir="ltr" value={f.operator} onChange={(e) => setF({ ...f, operator: e.target.value })} error={errors.fieldError('operator_id')} />
          <Select id={ids.capacity} label={t('ga.field.capacity')} required value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })} placeholder={t('ga.form.choose')}
            options={CAPACITIES.map((c) => ({ value: c, label: t(`ga.capacity.${c}`) }))} error={errors.fieldError('capacity')} />
          <TextField id={ids.title} label={t('ga.approvers.position')} required value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} error={errors.fieldError('title')} />
        </>
      )}
    </ActionForm>
  );
}

function Revoke({ g, onDone }: { g: ApproverCapacity; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  if (g.status !== 'active') return null;
  return (
    <ActionForm triggerLabel={t('ga.approvers.revoke')} tone="danger" title={t('ga.approvers.revokeTitle', { name: g.operator_name ?? g.operator_id })} submitLabel={t('ga.approvers.revoke')}
      onSubmit={async (reason) => { await api.post('/global/approver-capacities/{capacityId}/revoke', { path: { capacityId: g.id }, body: { reason } }); }} onDone={onDone} />
  );
}

/**
 * The approval authority matrix of specification 11 §16 (data, migration 0035)
 * and the named approvers: who may approve contracts, amendments, IP
 * schedules and subcontracts, and in which capacity. Super administrators
 * name and revoke approvers; commercial administrators read.
 */
export function Approvers() {
  const { api, role } = useSession();
  const { t, fmt } = useI18n();
  useEffect(() => { document.title = `${t('ga.nav.approvers')} · ${t('ga.brand.title')}`; }, [t]);
  const loaded = useLoad(async () => {
    const [matrix, capacities] = await Promise.all([api.get('/global/approval-matrix'), all(api.paginate('/global/approver-capacities'))]);
    return { matrix, capacities };
  }, []);
  const d = loaded.data;
  return (
    <div className="ga-page" aria-busy={loaded.loading}>
      <PageHeader title={t('ga.approvers.title')} intro={t('ga.approvers.intro')} actions={can.superOnly(role) && <Grant onDone={loaded.reload} />} />
      {loaded.loading && !d && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {d && (
        <>
          <Section id="ga-approvers" title={t('ga.approvers.list')}>
            <Table caption={t('ga.approvers.list')} rows={d.capacities} rowKey={(r) => r.id} empty={t('ga.approvers.none')}
              columns={[
                { key: 'who', header: t('ga.approvers.operator'), rowHeader: true, cell: (r) => r.operator_name ?? <Code>{r.operator_id}</Code> },
                { key: 'cap', header: t('ga.field.capacity'), cell: (r) => t(`ga.capacity.${r.capacity}`) },
                { key: 'title', header: t('ga.approvers.position'), cell: (r) => r.title },
                { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
                { key: 'since', header: t('ga.approvers.grantedAt'), cell: (r) => fmt.date(r.granted_at) },
                ...(can.superOnly(role) ? [{ key: 'act', header: t('ga.field.actions'), cell: (r: ApproverCapacity) => <Revoke g={r} onDone={loaded.reload} /> }] : []),
              ]} />
          </Section>
          <Section id="ga-matrix-authorities" title={t('ga.approvers.authorities')}>
            <Table caption={t('ga.approvers.authorities')} rows={d.matrix.authorities} rowKey={(r) => r.code}
              columns={[
                { key: 'code', header: t('ga.field.approvalAuthority'), rowHeader: true, cell: (r) => t(`ga.authority.${r.code}`) },
                { key: 'caps', header: t('ga.approvers.capacitiesNeeded'), cell: (r) => r.required_capacities.map((c) => t(`ga.capacity.${c}`)).join(' + ') },
                { key: 'del', header: t('ga.approvers.delegable'), cell: (r) => (r.delegable_to_executive ? t('ga.approvers.yes') : t('ga.approvers.no')) },
              ]} />
          </Section>
          <Section id="ga-matrix-rules" title={t('ga.approvers.rules')}>
            <Table caption={t('ga.approvers.rules')} rows={d.matrix.rules} rowKey={(r) => r.code}
              columns={[
                { key: 'decision', header: t('ga.approvers.decision'), rowHeader: true, cell: (r) => r.decision },
                { key: 'subject', header: t('ga.field.subject'), cell: (r) => t(`ga.approvers.subject.${r.subject}`) },
                { key: 'auth', header: t('ga.field.approvalAuthority'), cell: (r) => t(`ga.authority.${r.authority}`) },
                { key: 'src', header: t('ga.approvers.source'), cell: (r) => r.source },
              ]} />
          </Section>
          <Section id="ga-matrix-documents" title={t('ga.approvers.documents')}>
            <Table caption={t('ga.approvers.documents')} rows={d.matrix.document_requirements} rowKey={(r) => `${r.required_for}-${r.contract_type ?? ''}-${r.edition ?? ''}-${r.document_type}`}
              columns={[
                { key: 'doc', header: t('ga.field.documentType'), rowHeader: true, cell: (r) => t(`ga.documentType.${r.document_type}`) },
                { key: 'for', header: t('ga.approvers.requiredFor'), cell: (r) => t(`ga.approvers.for.${r.required_for}`) },
                { key: 'type', header: t('ga.field.contractType'), cell: (r) => (r.contract_type ? t(`ga.contractType.${r.contract_type}`) : t('ga.approvers.any')) },
                { key: 'ed', header: t('ga.field.edition'), cell: (r) => (r.edition ? t(`ga.edition.${r.edition}`) : t('ga.approvers.any')) },
              ]} />
          </Section>
        </>
      )}
    </div>
  );
}
