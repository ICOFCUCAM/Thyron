import { addCalendarDays, BarChart, Card, CodeLabel, Donut, KpiRow, KpiTile, Link, Meter, StatusTag, Table, useI18n, WorldMap, type ChartTone, type DonutItem, type MapPoint } from '@thyron/ui';
import type { components } from '@thyron/web-core';
import { FirstRun } from '../app/FirstRun.js';
import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { Loading, PageHeader } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { endingSoon, graceEnds, licenceStanding } from '../lib/licence.js';
import { all, todayIn, useLoad } from '../lib/load.js';
import type { Country, DeploymentHealth, DeploymentRegistration, Licence, NationalEnvironment, Tenant } from '../lib/types.js';

type FinancialMetrics = components['schemas']['FinancialMetrics'];
type RenewalAlert = components['schemas']['RenewalAlert'];
type CapacityRow = components['schemas']['CapacityRow'];

interface OverviewData {
  health?: { summary: Record<string, number>; deployments: DeploymentHealth[] };
  countries?: Country[];
  environments?: NationalEnvironment[];
  tenants?: Tenant[];
  licences?: Licence[];
  registrations?: DeploymentRegistration[];
  metrics?: { now: FinancialMetrics; before: FinancialMetrics | null };
  renewals?: RenewalAlert[];
  usage?: { tenant: Tenant; rows: CapacityRow[] }[];
}

/** Customers whose use is read for the capacity chart: one call each, so at most this many (the busiest first is not knowable without reading). */
export const USAGE_TENANTS = 25;
/** The revenue change compares against the figures as of this many days ago. */
const ARR_LOOKBACK_DAYS = 90;

const HEALTH_TONE: Record<string, ChartTone> = { healthy: 'success', degraded: 'warning', stale: 'warning', down: 'danger', not_monitored: 'neutral' };
const STATUS_TONE: Record<string, ChartTone> = {
  active: 'success', supported: 'success', onboarding: 'info', pending: 'info', pending_validation: 'info', planned: 'info',
  maintenance: 'warning', suspended: 'warning', withdrawn: 'neutral', retired: 'neutral', terminated: 'neutral',
};

function countBy<T>(items: readonly T[], key: (t: T) => string): [string, number][] {
  const m = new Map<string, number>();
  for (const i of items) m.set(key(i), (m.get(key(i)) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function Counts({ entries, label }: { entries: [string, number][]; label: string }) {
  const { t, fmt } = useI18n();
  if (entries.length === 0) return <p className="ga-muted">{t('ga.overview.none')}</p>;
  return (
    <ul className="ga-counts" aria-label={label}>
      {entries.map(([status, n]) => (
        <li key={status}><StatusTag status={status} /> <span className="ga-counts__n">{fmt.number(n)}</span></li>
      ))}
    </ul>
  );
}

/** The staff overview: what needs attention across every country and deployment the signed-in role may see. */
export function Overview() {
  const { api, role } = useSession();
  const { t, fmt, locale } = useI18n();
  const navigate = useNavigate();
  useEffect(() => { document.title = `${t('ga.nav.overview')} · ${t('ga.brand.title')}`; }, [t]);

  const loaded = useLoad<OverviewData>(async () => {
    const out: OverviewData = {};
    const jobs: Promise<unknown>[] = [];
    if (can.readPlatform(role)) jobs.push(api.get('/global/monitoring/deployments').then((h) => { out.health = h as OverviewData['health']; }));
    if (can.readNational(role)) {
      jobs.push(all(api.paginate('/global/countries')).then((c) => { out.countries = c; }));
      jobs.push(all(api.paginate('/national/environments')).then((e) => { out.environments = e; }));
    }
    if (can.readTenants(role)) jobs.push(all(api.paginate('/global/tenants')).then((x) => { out.tenants = x; }));
    if (can.commercial(role)) {
      jobs.push(all(api.paginate('/global/licences')).then((x) => { out.licences = x; }));
      jobs.push(all(api.paginate('/global/deployment-registrations')).then((x) => { out.registrations = x; }));
      const asOf = addCalendarDays(todayIn(locale.timeZone), -ARR_LOOKBACK_DAYS);
      jobs.push(Promise.all([api.get('/global/finance/metrics'), api.get('/global/finance/metrics', { query: { as_of: asOf } }).catch(() => null)])
        .then(([now, before]) => { out.metrics = { now, before }; }));
      jobs.push(all(api.paginate('/global/renewal-alerts', { query: { limit: 200 } }), 1000).then((x) => { out.renewals = x.filter((a) => a.status === 'open' || a.status === 'acknowledged'); }));
    }
    await Promise.all(jobs);
    if (can.commercial(role) && out.tenants) {
      const active = out.tenants.filter((x) => x.status === 'active' || x.status === 'onboarding').slice(0, USAGE_TENANTS);
      out.usage = (await Promise.all(active.map((tenant) => api.get('/global/tenants/{tenantId}/usage', { path: { tenantId: tenant.id } })
        .then((u) => ({ tenant, rows: u.limits }), () => ({ tenant, rows: [] as CapacityRow[] }))))).filter((u) => u.rows.length > 0);
    }
    return out;
  }, [role]);

  const d = loaded.data;
  const today = todayIn(locale.timeZone);
  const attention = (d?.licences ?? []).filter((l) => {
    const s = licenceStanding(l.term_start, l.term_end, today);
    return l.status === 'active' && (s === 'in_grace' || (s === 'in_term' && endingSoon(l.term_end, today)));
  });
  const tenantName = (id?: string) => d?.tenants?.find((x) => x.id === id)?.legal_name ?? id ?? '';
  const countryName = (id: string) => d?.countries?.find((c) => c.id === id)?.name ?? id;
  const statusWord = (status: string) => t(`ui.status.${status}`);
  const donutOf = (entries: [string, number][]): DonutItem[] => entries.map(([status, n]) => ({ id: status, label: statusWord(status), value: n, tone: STATUS_TONE[status] ?? 'neutral' }));

  // The map: countries shaded by their national environments; deployments placed in the countries of the environments they serve.
  const envCode = (e: NationalEnvironment) => e.country_code ?? d?.countries?.find((c) => c.id === e.country_id)?.iso_code ?? null;
  const envByCountry = new Map<string, NationalEnvironment[]>();
  for (const e of d?.environments ?? []) { const c = envCode(e); if (c) envByCountry.set(c, [...(envByCountry.get(c) ?? []), e]); }
  const mapRegions = (d?.countries ?? []).map((c) => ({ code: c.iso_code, value: envByCountry.get(c.iso_code)?.length ?? 0, statusLabel: statusWord(c.status) }));
  const placed = new Set<string>();
  const mapPoints: MapPoint[] = [];
  for (const dep of d?.health?.deployments ?? []) {
    const codes = [...new Set((d?.environments ?? []).filter((e) => e.deployment_id === dep.deployment_id).map(envCode).filter((c): c is string => !!c))];
    for (const code of codes) {
      placed.add(dep.deployment_id);
      mapPoints.push({ id: `${dep.deployment_id}:${code}`, code, label: dep.code, detail: t(`ui.status.${dep.health}`), tone: HEALTH_TONE[dep.health] ?? 'neutral' });
    }
  }
  const unplaced = (d?.health?.deployments ?? []).filter((x) => !placed.has(x.deployment_id));
  const healthItems: DonutItem[] = Object.entries(d?.health?.summary ?? {}).filter(([, n]) => n > 0).sort((a, b) => a[0].localeCompare(b[0]))
    .map(([h, n]) => ({ id: h, label: t(`ui.status.${h}`), value: n, tone: HEALTH_TONE[h] ?? 'neutral' }));

  // Revenue and renewals (commercial administrators).
  // In the reporting currency; without one, only when every figure is in a single currency (never summed across currencies).
  const rcSet = d?.metrics?.now.reporting_currency ?? null;
  const currencies = new Set((['arr', 'backlog', 'recognised', 'collected'] as const).flatMap((k) => Object.keys(d?.metrics?.now[k]?.by_currency ?? {})));
  const rc = rcSet ?? (currencies.size === 1 ? [...currencies][0]! : null);
  const amount = (m: FinancialMetrics | null | undefined, key: 'arr' | 'backlog' | 'recognised' | 'collected') => {
    const f = m?.[key];
    if (!rc || !f) return null;
    if (rcSet) return f.reporting?.amount_minor ?? null;
    const by = Object.entries(f.by_currency ?? {});
    return by.length === 0 ? 0 : by.length === 1 && by[0]![0] === rc ? by[0]![1] : null;
  };
  const minorDigits = rc ? (new Intl.NumberFormat(locale.language, { style: 'currency', currency: rc }).resolvedOptions().maximumFractionDigits ?? 2) : 0;
  // Tiles show a compact amount; the exact amount is the tile's detail line.
  const money = (v: number) => (rc ? fmt.number(v / 10 ** minorDigits, { style: 'currency', currency: rc, notation: 'compact', maximumFractionDigits: 1 }) : fmt.number(v));
  const exact = (v: number | null) => (rc && v !== null ? fmt.moneyMinor(Math.round(v), rc) : undefined);
  const months = Array.from({ length: 12 }, (_, i) => {
    const [y, mo] = today.split('-').map(Number) as [number, number];
    return new Date(Date.UTC(y, mo - 1 + i, 1)).toISOString().slice(0, 7);
  });
  const renewals = d?.renewals ?? [];
  const renewalCats = ['overdue', ...months];
  const bucket = (a: RenewalAlert) => (a.due_at < today ? 'overdue' : a.due_at.slice(0, 7));
  const renewalSeries = (['licence_term', 'maintenance_period'] as const).map((subject, i) => ({
    id: subject, label: t(`ga.overview.renewalSubject.${subject}`), slot: i === 0 ? 0 : 1,
    values: renewalCats.map((c) => renewals.filter((a) => a.subject === subject && bucket(a) === c).length),
  }));
  const usageItems = (d?.usage ?? []).map(({ tenant, rows }) => {
    const top = [...rows].sort((a, b) => b.used / Math.max(1, b.contracted_limit) - a.used / Math.max(1, a.contracted_limit))[0]!;
    return { id: tenant.id, label: tenant.legal_name, note: t(`ga.metric.${top.metric}`), used: top.used, limit: top.contracted_limit, alertPct: top.alert_threshold_pct, hard: top.hard_limit !== false };
  });

  return (
    <div className="ga-page" data-synthetic={loaded.data ? 'dashboard-ready' : undefined} aria-busy={loaded.loading}>
      <PageHeader title={t('ga.overview.title')} intro={t(`ga.overview.intro.${role}`)} />
      <FirstRun />
      {loaded.loading && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {d && (
        <div className="ga-grid">
          {d.metrics && (
            <KpiRow label={t('ga.overview.revenue')} className="ga-card--wide">
              <KpiTile label={t('ga.overview.arr')} value={amount(d.metrics.now, 'arr')} detail={exact(amount(d.metrics.now, 'arr'))} previous={amount(d.metrics.before, 'arr')} goodDirection="up" formatValue={money}
                comparison={t('ga.overview.sinceDays', { days: fmt.number(ARR_LOOKBACK_DAYS) })} unavailable={t('ga.overview.noReportingCurrency')}
                action={<Link href="/finance">{t('ga.overview.openFinance')}</Link>} />
              <KpiTile label={t('ga.overview.backlog')} value={amount(d.metrics.now, 'backlog')} detail={exact(amount(d.metrics.now, 'backlog'))} previous={amount(d.metrics.before, 'backlog')} goodDirection="none" formatValue={money}
                comparison={t('ga.overview.sinceDays', { days: fmt.number(ARR_LOOKBACK_DAYS) })} unavailable={t('ga.overview.noReportingCurrency')} />
              <KpiTile label={t('ga.overview.recognised')} value={amount(d.metrics.now, 'recognised')} detail={exact(amount(d.metrics.now, 'recognised'))} formatValue={money} unavailable={t('ga.overview.noReportingCurrency')} />
              <KpiTile label={t('ga.overview.collected')} value={amount(d.metrics.now, 'collected')} detail={exact(amount(d.metrics.now, 'collected'))} formatValue={money} unavailable={t('ga.overview.noReportingCurrency')} />
              <KpiTile label={t('ga.overview.renewalsDue')} value={renewals.filter((a) => a.due_at <= addCalendarDays(today, 90)).length}
                detail={t('ga.overview.renewalsOverdue', { count: fmt.number(renewals.filter((a) => a.due_at < today).length) })}
                action={<Link href="/renewals">{t('ga.overview.openRenewals')}</Link>} />
            </KpiRow>
          )}
          {(d.health || d.countries) && (
            <WorldMap className="ga-card--wide" title={t('ga.overview.mapTitle')} description={t('ga.overview.mapHelp')}
              valueLabel={t('ga.overview.environments')} pointLabel={t('ga.overview.deployments')}
              regions={mapRegions} points={mapPoints} emptyTitle={t('ga.overview.mapEmpty')}
              onActivate={(code) => { const envs = envByCountry.get(code) ?? []; navigate(envs.length === 1 ? `/environments/${envs[0]!.id}` : '/countries'); }} />
          )}
          {d.health && (
            <Donut title={t('ga.overview.healthTitle')} items={healthItems} totalLabel={t('ga.overview.deploymentsUnit')} emptyTitle={t('ga.overview.none')}
              description={unplaced.length ? t('ga.overview.unplaced', { list: fmt.list(unplaced.map((x) => x.code)) }) : undefined}
              onActivate={() => navigate('/operations')} />
          )}
          {d.tenants && (
            <Donut title={t('ga.overview.tenants')} items={donutOf(countBy(d.tenants, (x) => x.status))} totalLabel={t('ga.overview.tenantsUnit')} emptyTitle={t('ga.overview.none')}
              action={<Link href="/tenants">{t('ga.overview.openTenants')}</Link>} onActivate={() => navigate('/tenants')} />
          )}
          {d.countries && (
            <Donut title={t('ga.overview.countries')} items={donutOf(countBy(d.countries, (c) => c.status))} totalLabel={t('ga.overview.countriesUnit')} emptyTitle={t('ga.overview.none')}
              action={<Link href="/countries">{t('ga.overview.openCountries')}</Link>} onActivate={() => navigate('/countries')} />
          )}
          {d.renewals && (
            <BarChart className="ga-card--wide" title={t('ga.overview.renewalsTitle')} description={t('ga.overview.renewalsHelp')} stacked integer
              categories={renewalCats} formatCategory={(c) => (c === 'overdue' ? t('ga.overview.overdue') : fmt.dateParts(`${c}-01`, { month: 'short', year: '2-digit' }))}
              series={renewalSeries} emptyTitle={t('ga.overview.renewalsNone')} onActivate={() => navigate('/renewals')}
              action={<Link href="/renewals">{t('ga.overview.openRenewals')}</Link>} />
          )}
          {d.usage && (
            <Meter className="ga-card--wide" title={t('ga.overview.capacityTitle')} description={t('ga.overview.capacityHelp', { count: fmt.number(USAGE_TENANTS) })} items={usageItems} emptyTitle={t('ga.overview.capacityNone')} />
          )}
          {d.health && (
            <Card title={t('ga.overview.deployments')} className="ga-card--wide">
              <Counts label={t('ga.overview.deployments')} entries={Object.entries(d.health.summary).filter(([, n]) => n > 0).sort((a, b) => a[0].localeCompare(b[0]))} />
              <Table
                caption={t('ga.overview.deploymentsCaption')}
                rows={d.health.deployments}
                rowKey={(r) => r.deployment_id}
                empty={t('ga.overview.none')}
                columns={[
                  // Plain language first, the code under it in monospace (and on hover).
                  { key: 'code', header: t('ga.field.code'), rowHeader: true, cell: (r) => <CodeLabel code={r.code} /> },
                  { key: 'region', header: t('ga.field.region'), cell: (r) => <CodeLabel code={r.region} /> },
                  { key: 'mode', header: t('ga.field.mode'), cell: (r) => (r.deployment_mode ? t(`ga.mode.${r.deployment_mode}`) : '—') },
                  { key: 'status', header: t('ga.field.status'), cell: (r) => (r.deployment_status ? <StatusTag status={r.deployment_status} /> : '—') },
                  { key: 'health', header: t('ga.field.heartbeat'), cell: (r) => <StatusTag status={r.health} tone={r.health === 'stale' ? 'warning' : undefined} /> },
                  { key: 'reported', header: t('ga.field.reportedAt'), cell: (r) => (r.reported_at ? fmt.dateTime(r.reported_at, 'medium', 'short') : t('ga.overview.never')) },
                  { key: 'drift', header: t('ga.field.version'), cell: (r) => <>{r.registered_version ?? '—'}{r.version_drift ? <> · {t('ga.overview.drift', { reported: r.reported_version ?? '—' })}</> : null}</> },
                  { key: 'envs', header: t('ga.field.activeEnvironments'), align: 'end', cell: (r) => fmt.number(r.active_environments ?? 0) },
                ]}
              />
            </Card>
          )}
          {d.environments && (
            <Card title={t('ga.overview.environments')}>
              <Counts label={t('ga.overview.environments')} entries={countBy(d.environments, (e) => e.status)} />
              <ul className="ga-list">
                {d.environments.map((e) => (
                  <li key={e.id}><Link href={`/environments/${e.id}`}>{e.name}</Link> <span className="ga-muted">{countryName(e.country_id)}</span> <StatusTag status={e.status} /></li>
                ))}
              </ul>
            </Card>
          )}
          {d.licences && (
            <Card title={t('ga.overview.licences')} className="ga-card--wide">
              <p className="ga-muted">{t('ga.overview.licencesHint')}</p>
              <Table
                caption={t('ga.overview.licencesCaption')}
                rows={attention}
                rowKey={(r) => r.id}
                empty={t('ga.overview.licencesNone')}
                columns={[
                  { key: 'tenant', header: t('ga.field.tenant'), rowHeader: true, cell: (r) => <Link href={`/tenants/${r.tenant_id}`}>{tenantName(r.tenant_id)}</Link> },
                  { key: 'entity', header: t('ga.field.licensedEntity'), cell: (r) => r.licensed_entity },
                  { key: 'end', header: t('ga.field.termEnd'), cell: (r) => (r.term_end ? fmt.calendarDate(r.term_end) : '—') },
                  { key: 'standing', header: t('ga.field.standing'), cell: (r) => {
                    const s = licenceStanding(r.term_start, r.term_end, today);
                    return <><StatusTag status={s} tone={s === 'in_grace' ? 'warning' : 'info'} />{s === 'in_grace' && r.term_end ? <> {t('ga.licence.graceUntil', { date: fmt.calendarDate(graceEnds(r.term_end)) })}</> : null}</>;
                  } },
                ]}
              />
            </Card>
          )}
          {d.registrations && (
            <Card title={t('ga.overview.registrations')}>
              <Counts label={t('ga.overview.registrations')} entries={countBy(d.registrations, (x) => x.status)} />
              <Link href="/registrations">{t('ga.overview.registrationsLink')}</Link>
            </Card>
          )}
          {can.readPlatform(role) && (
            <Card title={t('ga.overview.exports')}>
              <p>{t('ga.overview.exportsBody')}</p>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
