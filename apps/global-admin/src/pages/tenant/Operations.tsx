import { Button, StatusTag, Table, TextField, useI18n, useToast } from '@thyron/ui';
import { isApiError } from '@thyron/web-core';
import { useState } from 'react';
import { can } from '../../app/access.js';
import { useSession } from '../../app/session.js';
import { ActionForm } from '../../components/ActionForm.js';
import { Code, Facts, Section } from '../../components/Layout.js';
import { LoadError } from '../../components/Problem.js';
import { all, useLoad } from '../../lib/load.js';
import type { Tenant, TenantSupportSummary } from '../../lib/types.js';
import { RequestAccess } from '../Operations.js';

const needsGrant = (e: unknown) => isApiError(e) && e.code === 'global.access_grant_required';

/**
 * Operations on one customer (M18), for super administrators and operators:
 * the support summary (only through a live just-in-time grant), the
 * customer-wide publishing suspension (containment: it reads nothing, so it
 * needs no grant), and, for super administrators, the paid add-on switch and
 * the verified deletion, which needs its own approved grant.
 */
export function TenantOperations({ tenant, onChanged }: { tenant: Tenant; onChanged: () => void }) {
  const { role } = useSession();
  if (!can.readPlatform(role)) return null;
  return (
    <>
      <Support tenant={tenant} />
      <PublishingSuspension tenant={tenant} onDone={onChanged} />
      {can.superOnly(role) && <Addon tenant={tenant} />}
      {can.superOnly(role) && <Deletion tenant={tenant} />}
    </>
  );
}

const SUPPORT_PARTS = ['tenant', 'workspaces', 'memberships', 'accounts', 'publishing_jobs_7d', 'ai_tasks_7d', 'open_incidents', 'events'] as const;

function Support({ tenant }: { tenant: Tenant }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [asked, setAsked] = useState(false);
  const [summary, setSummary] = useState<TenantSupportSummary | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true); setError(null); setAsked(true);
    try { setSummary(await api.get('/global/tenants/{tenantId}/support', { path: { tenantId: tenant.id } })); } catch (e) { setError(e); setSummary(null); }
    setBusy(false);
  }
  const show = (v: unknown) => (v && typeof v === 'object' ? Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${String(x)}`).join(' · ') : String(v ?? '—'));
  return (
    <Section id="ga-tenant-support" title={t('ga.tenantOps.support')} actions={<Button onClick={() => void load()} loading={busy}>{t('ga.tenantOps.viewSupport')}</Button>}>
      <p>{t('ga.tenantOps.supportIntro')}</p>
      {asked && needsGrant(error) && (
        <div className="ga-notice" role="status">
          <p>{t('ga.tenantOps.needsGrant')}</p>
          <RequestAccess tenants={[tenant]} tenantId={tenant.id} initialScope="support_read" onDone={() => undefined} />
        </div>
      )}
      {asked && error !== null && !needsGrant(error) && <LoadError error={error} onRetry={() => void load()} />}
      {summary && <Facts items={SUPPORT_PARTS.map((p) => ({ label: t(`ga.tenantOps.part.${p}`), value: <span dir="ltr">{show(summary[p])}</span> }))} />}
    </Section>
  );
}

function PublishingSuspension({ tenant, onDone }: { tenant: Tenant; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const suspended = tenant.publishing_suspended === true;
  const label = t(suspended ? 'ga.tenantOps.resume' : 'ga.tenantOps.suspend');
  return (
    <Section id="ga-tenant-publishing" title={t('ga.tenantOps.publishing')}
      actions={(
        <ActionForm triggerLabel={label} title={t(suspended ? 'ga.tenantOps.resumeTitle' : 'ga.tenantOps.suspendTitle', { name: tenant.legal_name })}
          description={t(suspended ? 'ga.tenantOps.resumeHint' : 'ga.tenantOps.suspendHint')} submitLabel={label} tone={suspended ? 'primary' : 'danger'} triggerVariant={suspended ? 'secondary' : 'danger'}
          onSubmit={async (reason) => {
            await api.put('/global/tenants/{tenantId}/publishing-suspension', { path: { tenantId: tenant.id }, body: { suspended: !suspended, reason } });
            toast.show({ message: t(suspended ? 'ga.tenantOps.resumed' : 'ga.tenantOps.suspended'), tone: 'success' });
          }} onDone={onDone} />
      )}>
      <p role="status">{t(suspended ? 'ga.tenantOps.publishingSuspended' : 'ga.tenantOps.publishingRunning')}</p>
    </Section>
  );
}

const ADDON = 'own_mention_monitoring';

function Addon({ tenant }: { tenant: Tenant }) {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const loaded = useLoad(() => all(api.paginate('/global/tenants/{tenantId}/addons', { path: { tenantId: tenant.id } })), [tenant.id]);
  const current = (loaded.data ?? []).find((a) => a.module_code === ADDON && !a.revoked_at);
  const label = t(current ? 'ga.tenantOps.addonOff' : 'ga.tenantOps.addonOn');
  return (
    <Section id="ga-tenant-addon" title={t('ga.tenantOps.addon')}
      actions={loaded.data && (
        <ActionForm triggerLabel={label} title={t('ga.tenantOps.addonTitle', { name: tenant.legal_name })} description={t('ga.tenantOps.addonHint')} submitLabel={label}
          tone={current ? 'danger' : 'primary'} triggerVariant="secondary"
          onSubmit={async (reason) => { await api.put('/global/tenants/{tenantId}/addons/own_mention_monitoring', { path: { tenantId: tenant.id }, body: { enabled: !current, reason } }); }}
          onDone={loaded.reload} />
      )}>
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <p role="status">{current ? t('ga.tenantOps.addonEnabled', { when: fmt.date(current.approved_at ?? '') }) : t('ga.tenantOps.addonDisabled')}</p>
    </Section>
  );
}

/**
 * Verified deletion (M14): only after the customer's exit export was delivered and confirmed, never before its 30-day
 * clock, never under a legal hold, and (M18) only with an approved `tenant_deletion` grant of a second super administrator.
 */
function Deletion({ tenant }: { tenant: Tenant }) {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const [exportId, setExportId] = useState('');
  const [contractRef, setContractRef] = useState('');
  const [refused, setRefused] = useState<unknown>(null);
  const loaded = useLoad(async () => (await all(api.paginate('/global/tenant-deletions'))).filter((d) => d.tenant_id === tenant.id), [tenant.id]);
  const open = (loaded.data ?? []).some((d) => !['completed', 'cancelled'].includes(d.status));
  return (
    <Section id="ga-tenant-deletion" title={t('ga.tenantOps.deletion')}
      actions={loaded.data && !open && (
        <ActionForm triggerLabel={t('ga.tenantOps.schedule')} title={t('ga.tenantOps.scheduleTitle', { name: tenant.legal_name })} description={t('ga.tenantOps.scheduleHint')}
          submitLabel={t('ga.tenantOps.schedule')} tone="danger" triggerVariant="danger" fields={{ export_id: 'ga-del-export', contract_reference: 'ga-del-contract' }}
          onOpen={() => { setExportId(''); setContractRef(''); setRefused(null); }}
          validate={() => ({ export_id: /^[0-9a-f-]{36}$/i.test(exportId.trim()) ? undefined : t('ga.form.required') })}
          onSubmit={async (reason) => {
            try {
              await api.post('/global/tenants/{tenantId}/deletion', { path: { tenantId: tenant.id }, body: { export_id: exportId.trim(), reason, ...(contractRef.trim() ? { contract_reference: contractRef.trim() } : {}) } });
            } catch (e) { if (needsGrant(e)) setRefused(e); throw e; }
          }} onDone={loaded.reload}>
          {(errors) => (
            <>
              <TextField id="ga-del-export" label={t('ga.tenantOps.exportId')} hint={t('ga.tenantOps.exportIdHint')} required dir="ltr" value={exportId} onChange={(e) => setExportId(e.target.value)} error={errors.fieldError('export_id')} />
              <TextField id="ga-del-contract" label={t('ga.tenantOps.contractRef')} hint={t('ga.tenantOps.contractRefHint')} value={contractRef} onChange={(e) => setContractRef(e.target.value)} error={errors.fieldError('contract_reference')} />
            </>
          )}
        </ActionForm>
      )}>
      <p>{t('ga.tenantOps.deletionIntro')}</p>
      {refused !== null && (
        <div className="ga-notice" role="status">
          <p>{t('ga.tenantOps.deletionNeedsGrant')}</p>
          <RequestAccess tenants={[tenant]} tenantId={tenant.id} initialScope="tenant_deletion" onDone={() => setRefused(null)} />
        </div>
      )}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.tenantOps.deletions')} rows={loaded.data ?? []} rowKey={(d) => d.id} loading={loaded.loading} empty={t('ga.tenantOps.noDeletion')}
        columns={[
          { key: 'scheduled', header: t('ga.tenantOps.scheduledAt'), rowHeader: true, cell: (d) => fmt.dateTime(d.scheduled_at, 'medium', 'short') },
          { key: 'status', header: t('ga.field.status'), cell: (d) => <StatusTag status={d.status} /> },
          { key: 'after', header: t('ga.tenantOps.executeAfter'), cell: (d) => fmt.dateTime(d.execute_after, 'medium', 'short') },
          { key: 'export', header: t('ga.tenantOps.exportId'), cell: (d) => <Code>{d.export_id.slice(0, 8)}</Code> },
        ]} />
    </Section>
  );
}
