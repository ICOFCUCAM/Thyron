import { StatusTag, Table, useI18n, type Column } from '@thyron/ui';
import { AccessNotice, AppLink, DataCard, Page, useLabel } from '../../app/components.js';
import { useSession } from '../../app/session.js';
import { collect, useQuery } from '../../lib/async.js';
import type { CollectionTask, LegalAuthorisation, ThreatRule } from '../../lib/types.js';
import { When } from '../shared.js';
import { IntelNav, oversightRole } from './common.js';
import { ObservationSummary } from './Observations.js';

/**
 * Oversight (specification 01 §auditor; 19 §2): a read-only view of what
 * the intelligence workspace is authorised to do and does: the legal
 * authorisations and their state, the collection tasks under them, what was
 * collected (counts only), and the detection rules in force. Nothing here
 * changes anything; the audit log and its chain verification are under
 * Compliance.
 */
export function OversightScreen() {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can, access, me } = useSession();
  const auths = useQuery((signal) => collect(api.paginate('/intelligence/legal-authorisations', { signal })), [], can('listLegalAuthorisations'));
  const tasks = useQuery((signal) => collect(api.paginate('/intelligence/collection-tasks', { signal })), [], can('listCollectionTasks'));
  const rules = useQuery((signal) => collect(api.paginate('/intelligence/threat-rules', { query: { status: 'active' }, signal })), [], can('listThreatRules'));
  if (!oversightRole(me.roles) || !can('getObservationSummary')) {
    return <Page title={t('app.intel.oversight.title')}><IntelNav /><AccessNotice access={oversightRole(me.roles) ? access('getObservationSummary') : 'role_missing'} /></Page>;
  }
  const authColumns: Column<LegalAuthorisation>[] = [
    { key: 'reference', header: t('app.intel.auth.reference'), rowHeader: true, cell: (a) => a.reference },
    { key: 'authority', header: t('app.intel.auth.authority'), cell: (a) => a.issuing_authority ?? '' },
    { key: 'modules', header: t('app.intel.auth.modules'), cell: (a) => a.permitted_modules.map((m) => label('module', m)).join(', ') },
    { key: 'individuals', header: t('app.intel.auth.individuals'), cell: (a) => t(a.permits_individuals ? 'app.common.yes' : 'app.common.no') },
    { key: 'until', header: t('app.intel.auth.validUntil'), cell: (a) => <When value={a.valid_until} style="short" /> },
    { key: 'verified', header: t('app.intel.oversight.secondPerson'), cell: (a) => t(a.verified_by && a.verified_by !== a.recorded_by ? 'app.common.yes' : 'app.common.no') },
    { key: 'status', header: t('app.common.status'), cell: (a) => <StatusTag status={a.status} /> },
  ];
  const taskColumns: Column<CollectionTask>[] = [
    { key: 'purpose', header: t('app.intel.tasks.purpose'), rowHeader: true, cell: (x) => x.purpose },
    { key: 'module', header: t('app.intel.tasks.module'), cell: (x) => label('module', x.module_code) },
    { key: 'individuals', header: t('app.intel.tasks.individuals'), cell: (x) => t(x.targets_individuals ? 'app.common.yes' : 'app.common.no') },
    { key: 'authorised', header: t('app.intel.tasks.authorisation'), cell: (x) => (x.authorisation_id
      ? (auths.data ?? []).find((a) => a.id === x.authorisation_id)?.reference ?? x.authorisation_id.slice(0, 8) : t('app.common.none')) },
    { key: 'until', header: t('app.intel.tasks.endsAt'), cell: (x) => <When value={x.ends_at} style="short" /> },
    { key: 'status', header: t('app.common.status'), cell: (x) => <StatusTag status={x.status} /> },
  ];
  const ruleColumns: Column<ThreatRule>[] = [
    { key: 'code', header: t('app.intel.rules.code'), rowHeader: true, cell: (r) => <code dir="ltr">{r.rule_code}</code> },
    { key: 'name', header: t('app.intel.rules.name'), cell: (r) => r.name },
    { key: 'activated', header: t('app.intel.oversight.activated'), cell: (r) => <When value={r.activated_at} /> },
  ];
  return (
    <Page title={t('app.intel.oversight.title')} intro={t('app.intel.oversight.intro')}>
      <IntelNav />
      <p className="cp-muted">{t('app.intel.oversight.readOnly')} {can('queryAuditEvents') && <AppLink to="/compliance">{t('app.intel.oversight.auditLog')}</AppLink>}</p>
      {can('listLegalAuthorisations') && (
        <DataCard title={t('app.intel.auth.title')} query={auths} empty={(d) => d.length === 0}>
          {(d) => <Table caption={t('app.intel.auth.title')} columns={authColumns} rows={d} rowKey={(a) => a.id} />}
        </DataCard>
      )}
      {can('listCollectionTasks') && (
        <DataCard title={t('app.intel.tasks.title')} query={tasks} empty={(d) => d.length === 0}>
          {(d) => <Table caption={t('app.intel.tasks.title')} columns={taskColumns} rows={d} rowKey={(x) => x.id} />}
        </DataCard>
      )}
      <ObservationSummary />
      {can('listThreatRules') && (
        <DataCard title={t('app.intel.oversight.rulesInForce')} query={rules} empty={(d) => d.length === 0}>
          {(d) => <Table caption={t('app.intel.oversight.rulesInForce')} columns={ruleColumns} rows={d} rowKey={(r) => r.id} />}
        </DataCard>
      )}
    </Page>
  );
}
