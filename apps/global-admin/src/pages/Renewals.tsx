import { Link, Select, StatusTag, Table, useCursorPagination, useI18n } from '@thyron/ui';
import { useEffect, useState } from 'react';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, useLoad } from '../lib/load.js';
import type { RenewalAlert } from '../lib/types.js';

const STATUSES = ['open', 'acknowledged', 'renewed', 'lapsed'] as const;

function Acknowledge({ alert, onDone }: { alert: RenewalAlert; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  if (alert.status !== 'open') return null;
  return (
    <ActionForm triggerLabel={t('ga.renewals.acknowledge')} title={t('ga.renewals.acknowledge')} description={t('ga.renewals.acknowledgeHint')} submitLabel={t('ga.renewals.acknowledge')}
      onSubmit={async (reason) => { await api.post('/global/renewal-alerts/{alertId}/acknowledge', { path: { alertId: alert.id }, body: { reason } }); }} onDone={onDone} />
  );
}

/**
 * Renewal alerts (C-011; migration 0035): raised by the scheduled
 * contract-lifecycle check at each contracted notice window before a
 * subscription's term or a perpetual licence's maintenance ends, and closed by
 * it as renewed or lapsed. Commercial administrators acknowledge them.
 */
export function Renewals() {
  const { api } = useSession();
  const { t, fmt } = useI18n();
  const [status, setStatus] = useState('open');
  useEffect(() => { document.title = `${t('ga.nav.renewals')} · ${t('ga.brand.title')}`; }, [t]);
  const tenants = useLoad(async () => all(api.paginate('/global/tenants')), []);
  const pages = useCursorPagination((cursor) => api.page('/global/renewal-alerts', { query: { limit: 50, ...(status ? { status: status as RenewalAlert['status'] } : {}),
    ...(cursor ? { cursor } : {}) } }), [status]);
  const name = (id: string) => tenants.data?.find((x) => x.id === id)?.legal_name ?? id;
  const lastCheck = pages.items[0]?.last_check_at;
  return (
    <div className="ga-page">
      <PageHeader title={t('ga.renewals.title')} intro={t('ga.renewals.intro')} />
      <Section id="ga-renewals" title={t('ga.renewals.list')}>
        <Select id="ga-renewals-status" label={t('ga.field.status')} value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.form.all')}
          options={STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} />
        <p className="ga-muted">{lastCheck ? t('ga.renewals.lastCheck', { at: fmt.date(lastCheck) }) : t('ga.renewals.noCheck')}</p>
        {pages.error !== null && <LoadError error={pages.error} onRetry={pages.reload} />}
        <Table caption={t('ga.renewals.list')} rows={pages.items} rowKey={(r) => r.id} empty={t('ga.renewals.none')} loading={pages.loading} pagination={pages.pagination}
          columns={[
            { key: 'due', header: t('ga.renewals.due'), rowHeader: true, cell: (r) => fmt.calendarDate(r.due_at) },
            { key: 'customer', header: t('ga.field.tenant'), cell: (r) => <Link href={`/tenants/${r.tenant_id}/contracts/${r.contract_id}`}>{name(r.tenant_id)}</Link> },
            { key: 'subject', header: t('ga.field.subject'), cell: (r) => t(`ga.renewals.subject.${r.subject}`) },
            { key: 'model', header: t('ga.field.licenceModel'), cell: (r) => t(`ga.licenceModel.${r.licence_model}`) },
            { key: 'window', header: t('ga.renewals.window'), align: 'end', cell: (r) => (r.notice_days ? t('ga.lifecycle.days', { n: fmt.number(r.notice_days) }) : '—') },
            { key: 'status', header: t('ga.field.status'), cell: (r) => <StatusTag status={r.status} /> },
            { key: 'licence', header: t('ga.field.licence'), cell: (r) => <Code>{r.licence_id}</Code> },
            { key: 'act', header: t('ga.field.actions'), cell: (r) => <Acknowledge alert={r} onDone={pages.reload} /> },
          ]} />
      </Section>
    </div>
  );
}
