import { Button, Checkbox, Form, Select, StatusTag, Table, useFormErrors, useI18n, useToast, type Column } from '@thyron/ui';
import { useState } from 'react';
import { DataCard, Facts, Id, Page, useLabel } from '../app/components.js';
import { useLocaleControl } from '../app/LocaleRoot.js';
import { useSession } from '../app/session.js';
import { collect, usePoll, useQuery } from '../lib/async.js';
import { useIdempotencyKey } from '../lib/idempotency.js';
import type { Capacity, DataExport, Membership } from '../lib/types.js';
import { EXPORT_FORMATS } from '../lib/vocabulary.js';
import { When } from './shared.js';

type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Settings: the member's profile (language and time zone, within what is offered), memberships, and the tenant owner's data export. */
export function SettingsScreen() {
  const { t } = useI18n();
  const { can } = useSession();
  return (
    <Page title={t('app.settings.title')}>
      <div className="cp-stack">
        <Profile />
        <Memberships />
        {can('getCapacity') && <LicenceAndUsage />}
        {can('listDataExports') && <DataExports />}
      </div>
    </Page>
  );
}

function Profile() {
  const { t, fmt } = useI18n();
  const label = useLabel();
  const { me } = useSession();
  const { locale, settings, source, setLanguage, setTimeZone } = useLocaleControl();
  return (
    <section className="cp-panel" aria-labelledby="cp-profile">
      <h2 id="cp-profile">{t('app.settings.profile')}</h2>
      <Facts items={[
        [t('app.settings.name'), me.user.display_name],
        [t('app.settings.roles'), fmt.list(me.roles.map((r) => label('role', r)))],
        [t('app.settings.tenantType'), label('tenantType', me.tenant_type)],
      ]} />
      <div className="cp-filters">
        <Select label={t('app.shell.language')} value={locale.language} onChange={(e) => setLanguage(e.target.value)}
          options={locale.languages.map((l) => ({ value: l.code, label: l.beta ? t('app.shell.languageBeta', { name: l.name }) : l.name }))} />
        <Select label={t('app.settings.timeZone')} value={locale.timeZone} onChange={(e) => setTimeZone(e.target.value)}
          options={settings.timeZones.map((z) => ({ value: z, label: z }))} />
      </div>
      <p className="cp-muted">{t('app.settings.example', { now: fmt.dateTime(new Date(), 'full', 'short'), number: fmt.number(1234567.89) })}</p>
      {source === 'platform_packs' && <p className="cp-notice">{t('app.settings.localeSourceGap')}</p>}
      {locale.beta && <p className="cp-notice">{t('app.settings.betaLanguage')}</p>}
      <p className="cp-muted">{t('app.settings.savedOnDevice')}</p>
    </section>
  );
}

function Memberships() {
  const { t } = useI18n();
  const label = useLabel();
  const { api, can, me, workspaces } = useSession();
  const list = useQuery((signal) => collect(api.paginate('/memberships', { signal })), [], can('listMemberships'));
  const wsName = (id: string | null | undefined) => (id ? workspaces.find((w) => w.id === id)?.name ?? id.slice(0, 8) : t('app.settings.wholeTenant'));
  if (!can('listMemberships')) {
    return (
      <section className="cp-panel" aria-labelledby="cp-memberships">
        <h2 id="cp-memberships">{t('app.settings.memberships')}</h2>
        <p>{t('app.settings.ownRoles', { workspace: wsName(me.workspace_id) })}</p>
        <ul className="cp-list">{me.roles.map((r) => <li key={r}>{label('role', r)}</li>)}</ul>
      </section>
    );
  }
  const columns: Column<Membership>[] = [
    { key: 'user', header: t('app.settings.user'), rowHeader: true, cell: (m) => (m.user_id === me.user.id ? t('app.settings.you') : <Id value={m.user_id} />) },
    { key: 'role', header: t('app.settings.role'), cell: (m) => label('role', m.role_code) },
    { key: 'workspace', header: t('app.shell.workspace'), cell: (m) => wsName(m.workspace_id) },
    { key: 'status', header: t('app.common.status'), cell: (m) => <StatusTag status={m.status} /> },
    { key: 'granted', header: t('app.settings.granted'), cell: (m) => <When value={m.granted_at} /> },
    { key: 'expires', header: t('app.settings.expires'), cell: (m) => <When value={m.expires_at} /> },
  ];
  return (
    <DataCard title={t('app.settings.memberships')} query={list} empty={(d) => d.length === 0}>
      {(d) => <Table caption={t('app.settings.memberships')} columns={columns} rows={d} rowKey={(m) => m.id} />}
    </DataCard>
  );
}

type UsageRow = Capacity['usage'][number];

/**
 * What the organisation is licensed for and how much is in use (GET
 * /commercial/capacity, M18): licences with their terms, modules, every
 * limit with current use, and the API request rate. Never any price.
 */
function LicenceAndUsage() {
  const { t, fmt } = useI18n();
  const label = useLabel();
  const { api } = useSession();
  const capacity = useQuery((signal) => api.get('/commercial/capacity', { signal }), []);
  const amount = (r: UsageRow, v: number) => (r.metric === 'storage_gb' ? fmt.number(Math.round(v * 1000) / 1000) : fmt.number(v));
  const state = (r: UsageRow) => (r.limit_reached ? 'limitReached' : r.alert ? 'nearing' : 'within');
  const usage: Column<UsageRow>[] = [
    { key: 'metric', header: t('app.licence.metric'), rowHeader: true, cell: (r) => label('metric', r.metric) },
    { key: 'used', header: t('app.licence.used'), align: 'end', cell: (r) => amount(r, r.used) },
    { key: 'limit', header: t('app.licence.limit'), align: 'end', cell: (r) => amount(r, r.contracted_limit) },
    { key: 'period', header: t('app.licence.period'), cell: (r) => label('usagePeriod', r.period) },
    { key: 'kind', header: t('app.licence.kind'), cell: (r) => t(r.hard_limit === false ? 'app.licence.soft' : 'app.licence.hard') },
    { key: 'state', header: t('app.common.status'), cell: (r) => <span data-usage-state={state(r)}>{t(`app.licence.${state(r)}`)}</span> },
  ];
  return (
    <DataCard title={t('app.licence.title')} query={capacity}>
      {(c) => (
        <>
          <p className="cp-muted">{t('app.licence.intro')}</p>
          {c.licences.length === 0 ? <p>{t('app.licence.noLicence')}</p> : (
            <ul className="cp-list">
              {c.licences.map((l) => (
                <li key={l.id}>
                  <Facts items={[
                    [t('app.licence.licensedEntity'), l.licensed_entity],
                    [t('app.licence.edition'), l.edition],
                    [t('app.licence.model'), label('licenceModel', l.licence_model)],
                    [t('app.licence.term'), l.term_end ? t('app.licence.termRange', { start: fmt.calendarDate(l.term_start), end: fmt.calendarDate(l.term_end) })
                      : t('app.licence.termFrom', { start: fmt.calendarDate(l.term_start) })],
                    [t('app.licence.standing'), label('licenceStanding', l.standing)],
                  ]} />
                </li>
              ))}
            </ul>
          )}
          <p>{t(c.api_rate.source === 'licence' ? 'app.licence.apiRate' : 'app.licence.apiRateDefault', { rate: fmt.number(c.api_rate.requests_per_minute) })}</p>
          {c.modules.length > 0 && <p>{t('app.licence.modules', { list: fmt.list([...new Set(c.modules.filter((m) => m.enabled).map((m) => m.name ?? m.module_code))]) })}</p>}
          {c.usage.length === 0 ? <p>{t('app.licence.noLimits')}</p>
            : <Table caption={t('app.licence.usageCaption')} columns={usage} rows={c.usage} rowKey={(r) => `${r.metric}:${r.period}`} />}
          <p className="cp-muted">{t('app.licence.refusalNote')}</p>
        </>
      )}
    </DataCard>
  );
}

/** The tenant's own data export (POST /compliance/data-exports with an Idempotency-Key), followed until it is delivered. */
function DataExports() {
  const { t } = useI18n();
  const { api, can } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const running = (list: DataExport[]) => list.some((x) => x.status === 'requested' || x.status === 'in_progress');
  const list = usePoll((signal) => collect(api.paginate('/compliance/data-exports', { signal })), running, 5000, [nonce]);
  const { key, renew } = useIdempotencyKey();
  const [format, setFormat] = useState<ExportFormat>('jsonl+files');
  const [termination, setTermination] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const errors = useFormErrors(error, { format: 'cp-export-format', termination_related: 'cp-export-termination' });

  async function request() {
    setBusy(true); setError(null);
    try {
      await api.post('/compliance/data-exports', { idempotencyKey: key, body: { scope: 'full', format, termination_related: termination } });
      renew(); setBusy(false); setNonce((n) => n + 1);
      toast.show({ message: t('app.export.requested'), tone: 'info' });
    } catch (e) { setError(e); setBusy(false); }
  }
  const columns: Column<DataExport>[] = [
    { key: 'requested', header: t('app.export.requestedAt'), rowHeader: true, cell: (x) => <When value={x.requested_at} /> },
    { key: 'format', header: t('app.export.format'), cell: (x) => t(`app.exportFormat.${x.format}`) },
    { key: 'status', header: t('app.common.status'), cell: (x) => <StatusTag status={x.status} /> },
    { key: 'delivered', header: t('app.export.delivered'), cell: (x) => <When value={x.delivered_at} /> },
    { key: 'manifest', header: t('app.export.manifest'), cell: (x) => <Id value={x.manifest_sha256} /> },
    { key: 'download', header: t('app.export.download'), cell: (x) => (x.download_url ? <a className="thy-link" href={x.download_url} target="_blank" rel="noopener noreferrer">{t('app.export.download')}</a> : '') },
  ];
  return (
    <>
      <DataCard title={t('app.export.title')} query={list} empty={(d) => d.length === 0}>
        {(d) => (
          <div aria-live="polite">
            <Table caption={t('app.export.title')} columns={columns} rows={d} rowKey={(x) => x.id} />
          </div>
        )}
      </DataCard>
      {can('requestDataExport') && (
        <Form onSubmit={() => void request()} errors={errors} aria-labelledby="cp-export-new" className="cp-panel">
          <h2 id="cp-export-new">{t('app.export.request')}</h2>
          <p>{t('app.export.intro')}</p>
          <Select id="cp-export-format" label={t('app.export.format')} value={format} onChange={(e) => setFormat(e.target.value as ExportFormat)}
            options={EXPORT_FORMATS.map((f) => ({ value: f, label: t(`app.exportFormat.${f}`) }))} />
          <Checkbox id="cp-export-termination" label={t('app.export.termination')} checked={termination} onChange={(e) => setTermination(e.target.checked)} />
          <Button variant="primary" type="submit" loading={busy}>{t('app.export.requestButton')}</Button>
        </Form>
      )}
    </>
  );
}
