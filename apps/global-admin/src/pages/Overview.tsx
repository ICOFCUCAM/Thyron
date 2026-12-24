import { Card, CodeLabel, Link, StatusTag, Table, useI18n } from '@thyron/ui';
import { FirstRun } from '../app/FirstRun.js';
import { useEffect } from 'react';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { Loading, PageHeader } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { endingSoon, graceEnds, licenceStanding } from '../lib/licence.js';
import { all, todayIn, useLoad } from '../lib/load.js';
import type { Country, DeploymentHealth, DeploymentRegistration, Licence, NationalEnvironment, Tenant } from '../lib/types.js';

interface OverviewData {
  health?: { summary: Record<string, number>; deployments: DeploymentHealth[] };
  countries?: Country[];
  environments?: NationalEnvironment[];
  tenants?: Tenant[];
  licences?: Licence[];
  registrations?: DeploymentRegistration[];
}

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
    }
    await Promise.all(jobs);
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

  return (
    <div className="ga-page" data-synthetic={loaded.data ? 'dashboard-ready' : undefined} aria-busy={loaded.loading}>
      <PageHeader title={t('ga.overview.title')} intro={t(`ga.overview.intro.${role}`)} />
      <FirstRun />
      {loaded.loading && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {d && (
        <div className="ga-grid">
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
          {d.countries && (
            <Card title={t('ga.overview.countries')}>
              <Counts label={t('ga.overview.countries')} entries={countBy(d.countries, (c) => c.status)} />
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
          {d.tenants && (
            <Card title={t('ga.overview.tenants')}>
              <Counts label={t('ga.overview.tenants')} entries={countBy(d.tenants, (x) => x.status)} />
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
