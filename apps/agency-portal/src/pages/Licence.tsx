import { Card, EmptyState, Table, useI18n, type Column } from '@thyron/ui';
import { DefinitionList, Loading, Notice, SectionProblem } from '../app/components.js';
import { useSession } from '../app/Session.js';
import { Page } from '../app/Shell.js';
import type { Capacity } from '../app/types.js';
import { allows } from '../lib/roles.js';
import { useAsync } from '../lib/useAsync.js';

type UsageRow = Capacity['usage'][number];

/**
 * What the agency is licensed for and how much is in use (GET
 * /commercial/capacity, M18): licences with their terms, modules, every
 * limit with current use, and the API request rate. Never any price.
 */
export function LicencePage() {
  const { t, fmt, translator } = useI18n();
  const s = useSession();
  const permitted = allows('getCapacity', s.tenantRoles);
  const capacity = useAsync(async () => (permitted ? s.api.get('/commercial/capacity') : null), [s.api, permitted]);
  const label = (group: string, v: string) => (translator.has(`app.${group}.${v}`) ? t(`app.${group}.${v}`) : v);
  const amount = (r: UsageRow, v: number) => (r.metric === 'storage_gb' ? fmt.number(Math.round(v * 1000) / 1000) : fmt.number(v));
  const state = (r: UsageRow) => (r.limit_reached ? 'limitReached' : r.alert ? 'nearing' : 'within');
  const columns: Column<UsageRow>[] = [
    { key: 'metric', header: t('app.licence.metric'), rowHeader: true, cell: (r) => label('metric', r.metric) },
    { key: 'used', header: t('app.licence.used'), align: 'end', cell: (r) => amount(r, r.used) },
    { key: 'limit', header: t('app.licence.limit'), align: 'end', cell: (r) => amount(r, r.contracted_limit) },
    { key: 'period', header: t('app.licence.period'), cell: (r) => label('usagePeriod', r.period) },
    { key: 'kind', header: t('app.licence.kind'), cell: (r) => t(r.hard_limit === false ? 'app.licence.soft' : 'app.licence.hard') },
    { key: 'state', header: t('app.licence.state'), cell: (r) => <span data-usage-state={state(r)}>{label('licence', state(r))}</span> },
  ];
  const c = capacity.data;
  return (
    <Page title={t('app.licence.title')} description={t('app.licence.intro')}>
      {!permitted ? <Notice>{t('app.licence.notPermitted')}</Notice>
        : capacity.loading ? <Loading />
          : capacity.error ? <SectionProblem error={capacity.error} onRetry={capacity.reload} />
            : c && (
              <>
                <Card title={t('app.licence.licences')}>
                  {c.licences.length === 0 ? <EmptyState title={t('app.licence.noLicence')} /> : c.licences.map((l) => (
                    <DefinitionList key={l.id} items={[
                      [t('app.licence.licensedEntity'), l.licensed_entity],
                      [t('app.licence.edition'), l.edition],
                      [t('app.licence.model'), label('licenceModel', l.licence_model)],
                      [t('app.licence.term'), l.term_end ? t('app.licence.termRange', { start: fmt.calendarDate(l.term_start), end: fmt.calendarDate(l.term_end) })
                        : t('app.licence.termFrom', { start: fmt.calendarDate(l.term_start) })],
                      [t('app.licence.standing'), label('licenceStanding', l.standing)],
                    ]} />
                  ))}
                  <p>{t(c.api_rate.source === 'licence' ? 'app.licence.apiRate' : 'app.licence.apiRateDefault', { rate: fmt.number(c.api_rate.requests_per_minute) })}</p>
                  {c.modules.length > 0 && <p>{t('app.licence.modules', { list: fmt.list([...new Set(c.modules.filter((m) => m.enabled).map((m) => m.name ?? m.module_code))]) })}</p>}
                </Card>
                <Card title={t('app.licence.usage')}>
                  {c.usage.length === 0 ? <EmptyState title={t('app.licence.noLimits')} />
                    : <Table caption={t('app.licence.usageCaption')} columns={columns} rows={c.usage} rowKey={(r) => `${r.metric}:${r.period}`} />}
                  <p className="app-muted">{t('app.licence.refusalNote')}</p>
                </Card>
              </>
            )}
    </Page>
  );
}
