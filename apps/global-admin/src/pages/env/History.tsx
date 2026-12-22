import { Table, useCursorPagination, useI18n } from '@thyron/ui';
import { useSession } from '../../app/session.js';
import { Code, Section } from '../../components/Layout.js';
import { LoadError } from '../../components/Problem.js';
import type { NationalEnvironment } from '../../lib/types.js';

/** Every committed change is one immutable configuration version with its reason and author (ADR-0026 decision 3). */
export function HistoryTab({ environment }: { environment: NationalEnvironment }) {
  const { api, operatorId } = useSession();
  const { t, fmt } = useI18n();
  const pages = useCursorPagination((cursor) => api.page('/national/environments/{environmentId}/configuration-versions',
    { path: { environmentId: environment.id }, query: { limit: 20, ...(cursor ? { cursor } : {}) } }), [environment.id, environment.configuration_version]);
  return (
    <Section id="ga-history" title={t('ga.history.title')}>
      <p className="ga-muted">{t('ga.history.hint')}</p>
      {pages.error !== null && <LoadError error={pages.error} onRetry={pages.reload} />}
      <Table caption={t('ga.history.caption')} rows={pages.items} rowKey={(r) => r.id} loading={pages.loading} pagination={pages.pagination} empty={t('ga.history.none')}
        columns={[
          { key: 'version', header: t('ga.field.version'), rowHeader: true, align: 'end', cell: (r) => fmt.number(r.version) },
          { key: 'reason', header: t('ga.field.reason'), cell: (r) => r.change_reason },
          { key: 'by', header: t('ga.field.changedBy'), cell: (r) => (r.changed_by ? <><Code>{r.changed_by}</Code>{r.changed_by === operatorId ? ` ${t('ga.common.you')}` : ''}</> : t('ga.history.system')) },
          { key: 'at', header: t('ga.field.at'), cell: (r) => fmt.dateTime(r.created_at ?? '', 'medium', 'short') },
        ]} />
    </Section>
  );
}
