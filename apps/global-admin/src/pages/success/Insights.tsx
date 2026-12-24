import { Badge, BarChart, Donut, Link, StatusTag, Table, useI18n } from '@thyron/ui';
import { useEffect } from 'react';
import { useSession } from '../../app/session.js';
import { PageHeader, Section } from '../../components/Layout.js';
import { LoadError } from '../../components/Problem.js';
import { useLoad } from '../../lib/load.js';
import type { RenewalInsight } from '../../lib/types.js';

const BANDS = ['healthy', 'watch', 'at_risk', 'no_data'] as const;
const BAND_TONE = { healthy: 'success', watch: 'warning', at_risk: 'danger', no_data: 'neutral' } as const;

/**
 * Renewal and expansion insights (M22, review item 236), for THYRON
 * commercial administrators only: every customer's nearest term end, use
 * against its licence limits and health band. Each read is audited. The
 * charts are the design system's (M20), each with its table.
 */
export function Insights() {
  const { api } = useSession();
  const { t, fmt } = useI18n();
  useEffect(() => { document.title = `${t('ga.nav.success')} · ${t('ga.brand.title')}`; }, [t]);
  const q = useLoad(async () => api.get('/global/renewal-insights'), []);
  const rows = (q.data ?? []) as RenewalInsight[];
  const due = rows.filter((r) => r.renewal_due).sort((a, b) => (a.days_to_end ?? 1e9) - (b.days_to_end ?? 1e9));
  const expansion = rows.filter((r) => r.expansion_signal);
  return (
    <div className="ga-page">
      <PageHeader title={t('ga.success.title')} intro={t('ga.success.intro')} />
      {q.error !== null && <LoadError error={q.error} onRetry={q.reload} />}
      <Section id="ga-success-bands" title={t('ga.success.bands')}>
        <Donut title={t('ga.success.bandsChart')} headingLevel={3} loading={q.loading && !q.data}
          items={BANDS.map((b, i) => ({ id: b, label: t(`ga.health.band.${b}`), value: rows.filter((r) => r.health_band === b).length, slot: i }))}
          emptyTitle={t('ga.success.noCustomers')} tableCaption={t('ga.success.bandsChart')} />
        <BarChart title={t('ga.success.daysChart')} description={t('ga.success.daysChartHint')} headingLevel={3} orientation="horizontal" integer
          categories={due.map((r) => r.legal_name)} categoryKind="label" loading={q.loading && !q.data}
          series={[{ id: 'days', label: t('ga.success.daysToEnd'), slot: 0, values: due.map((r) => r.days_to_end ?? null) }]}
          emptyTitle={t('ga.success.noneDue')} tableCaption={t('ga.success.daysChart')} />
      </Section>
      <Section id="ga-success-list" title={t('ga.success.customers')}>
        <p className="ga-muted">{t('ga.success.expansionCount', { n: fmt.number(expansion.length) })}</p>
        <Table caption={t('ga.success.customers')} rows={rows} rowKey={(r) => r.tenant_id} empty={t('ga.success.noCustomers')} loading={q.loading}
          columns={[
            { key: 'name', header: t('ga.field.tenant'), rowHeader: true, cell: (r) => <Link href={`/tenants/${r.tenant_id}/success`}>{r.legal_name}</Link> },
            { key: 'health', header: t('ga.success.health'), cell: (r) => <Badge tone={BAND_TONE[r.health_band]}>{t(`ga.health.band.${r.health_band}`)}{r.health_score !== null && r.health_score !== undefined ? ` · ${fmt.number(r.health_score, { maximumFractionDigits: 0 })}` : ''}</Badge> },
            { key: 'end', header: t('ga.success.termEnd'), cell: (r) => (r.nearest_term_end ? fmt.calendarDate(r.nearest_term_end) : '—') },
            { key: 'days', header: t('ga.success.daysToEnd'), align: 'end', cell: (r) => (r.days_to_end === null || r.days_to_end === undefined ? '—' : fmt.number(r.days_to_end)) },
            { key: 'standing', header: t('ga.success.standing'), cell: (r) => (r.standing ? <StatusTag status={r.standing} /> : '—') },
            { key: 'users', header: t('ga.success.users'), align: 'end', cell: (r) => usage(fmt, r.users_used, r.users_limit) },
            { key: 'accounts', header: t('ga.success.accounts'), align: 'end', cell: (r) => usage(fmt, r.accounts_used, r.accounts_limit) },
            { key: 'signals', header: t('ga.success.signals'), cell: (r) => (
              <>
                {r.renewal_due && <Badge tone="warning">{t('ga.success.renewalDue')}</Badge>}{' '}
                {r.expansion_signal && <Badge tone="info">{t('ga.success.expansion')}</Badge>}
              </>
            ) },
          ]} />
      </Section>
    </div>
  );
}

function usage(fmt: { number: (n: number) => string }, used: number | null | undefined, limit: number | null | undefined): string {
  if (used === null || used === undefined) return '—';
  return limit === null || limit === undefined ? fmt.number(used) : `${fmt.number(used)} / ${fmt.number(limit)}`;
}
