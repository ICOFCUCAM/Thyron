import { StatusTag, Table, useCursorPagination, useI18n, type Column } from '@thyron/ui';
import { AccessNotice, DataCard, Page, ProblemNotice, useLabel } from '../app/components.js';
import { useSession } from '../app/session.js';
import { useQuery } from '../lib/async.js';
import type { ComplianceCase } from '../lib/types.js';
import { When } from './shared.js';

/** Compliance (read-only here): the tenant's compliance cases and legal holds, for compliance officers and auditors. Changing them is the compliance team's work in its own screens. */
export function ComplianceScreen() {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can, access } = useSession();
  const cases = useCursorPagination((cursor) => api.page('/compliance/cases', { query: { limit: 20, ...(cursor ? { cursor } : {}) } }), []);
  const holds = useQuery((signal) => api.page('/compliance/legal-holds', { query: { limit: 20 }, signal }), [], can('listLegalHolds'));
  if (!can('listComplianceCases')) return <Page title={t('app.compliance.title')}><AccessNotice access={access('listComplianceCases')} /></Page>;
  const columns: Column<ComplianceCase>[] = [
    { key: 'type', header: t('app.compliance.caseType'), rowHeader: true, cell: (c) => label('caseType', c.case_type) },
    { key: 'subject', header: t('app.compliance.subject'), cell: (c) => c.subject_ref },
    { key: 'status', header: t('app.common.status'), cell: (c) => <StatusTag status={c.status} /> },
    { key: 'due', header: t('app.compliance.due'), cell: (c) => <When value={c.due_at} /> },
    { key: 'opened', header: t('app.compliance.opened'), cell: (c) => <When value={c.opened_at} /> },
  ];
  return (
    <Page title={t('app.compliance.title')} intro={t('app.compliance.intro')}>
      {cases.error ? <ProblemNotice error={cases.error} /> : (
        <Table caption={t('app.compliance.cases')} columns={columns} rows={cases.items} rowKey={(c) => c.id} loading={cases.loading} pagination={cases.pagination} empty={t('app.compliance.noCases')} />
      )}
      {can('listLegalHolds') && (
        <DataCard title={t('app.compliance.holds')} query={holds} empty={(p) => p.items.length === 0}>
          {(p) => (
            <ul className="cp-list">
              {p.items.map((h) => <li key={h.id}>{h.reason} <span className="cp-muted"><When value={h.placed_at} />{h.released_at ? <> · {t('app.compliance.released')} <When value={h.released_at} /></> : null}</span></li>)}
            </ul>
          )}
        </DataCard>
      )}
    </Page>
  );
}
