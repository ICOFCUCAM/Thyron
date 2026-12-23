import { Badge, Button, Checkbox, Link, Select, StatusTag, Table, useI18n, useToast } from '@thyron/ui';
import { useState } from 'react';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Facts, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { all, useLoad } from '../lib/load.js';
import type { DeadLetter, StaffAccessGrant, Tenant } from '../lib/types.js';

const GRANT_STATUSES = ['requested', 'approved', 'expired', 'lapsed', 'refused', 'revoked'] as const;
export const ACCESS_SCOPES = ['support_read', 'event_replay', 'tenant_deletion'] as const;
const DURATIONS = [15, 30, 60, 120, 240] as const;

/**
 * Platform operations (M18): just-in-time access to a customer (NFR-SE-09,
 * THR-054: time-boxed, with a reason, decided by a second super
 * administrator, audited, ending by itself) and the events the outbox relay
 * set aside after its retries (NFR-RL-05, ALR-04).
 */
export function Operations() {
  const { t } = useI18n();
  return (
    <div className="ga-page">
      <PageHeader title={t('ga.ops.title')} intro={t('ga.ops.intro')} />
      <AccessGrants />
      <DeadLetters />
    </div>
  );
}

function AccessGrants() {
  const { t, fmt } = useI18n();
  const { api, role } = useSession();
  const [status, setStatus] = useState('');
  const loaded = useLoad(async () => {
    const [grants, tenants] = await Promise.all([
      all(api.paginate('/global/access-grants', { query: status ? { status: status as StaffAccessGrant['status'] } : {} })),
      all(api.paginate('/global/tenants')),
    ]);
    return { grants, tenants };
  }, [status]);
  const tenants = loaded.data?.tenants ?? [];
  const name = (id: string, fallback?: string | null) => tenants.find((x) => x.id === id)?.legal_name ?? fallback ?? id.slice(0, 8);
  return (
    <Section id="ga-ops-grants" title={t('ga.ops.grants')} actions={loaded.data && <RequestAccess tenants={tenants} onDone={loaded.reload} />}>
      <p>{t('ga.ops.grantsIntro')}</p>
      <Select id="ga-ops-grant-status" label={t('ga.field.status')} value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.rules.filterAll')}
        options={GRANT_STATUSES.map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} />
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.ops.grants')} rows={loaded.data?.grants ?? []} rowKey={(g) => g.id} loading={loaded.loading} empty={t('ga.ops.noGrants')}
        columns={[
          { key: 'tenant', header: t('ga.ops.tenant'), rowHeader: true, cell: (g) => <Link href={`/tenants/${g.tenant_id}`}>{name(g.tenant_id, g.tenant_name)}</Link> },
          { key: 'scopes', header: t('ga.ops.scopes'), cell: (g) => fmt.list(g.scopes.map((s) => t(`ga.ops.scope.${s}`))) },
          { key: 'reason', header: t('ga.ops.reason'), cell: (g) => g.reason },
          { key: 'duration', header: t('ga.ops.duration'), cell: (g) => t('ga.ops.minutes', { count: g.duration_minutes }) },
          { key: 'status', header: t('ga.field.status'), cell: (g) => <StatusTag status={g.status} /> },
          { key: 'until', header: t('ga.ops.until'), cell: (g) => (g.expires_at ? fmt.dateTime(g.expires_at, 'medium', 'short') : '—') },
          {
            key: 'actions', header: t('ga.ops.actions'), cell: (g) => (
              <div className="ga-actions">
                {g.status === 'requested' && can.superOnly(role) && <Decide grant={g} tenant={name(g.tenant_id, g.tenant_name)} onDone={loaded.reload} />}
                {g.status === 'approved' && <Revoke grant={g} tenant={name(g.tenant_id, g.tenant_name)} onDone={loaded.reload} />}
              </div>
            ),
          },
        ]} />
    </Section>
  );
}

/** Asks for access to one customer: what for, why, and for how long (at most four hours). */
export function RequestAccess({ tenants, tenantId, onDone, initialScope }: { tenants: readonly Tenant[]; tenantId?: string; onDone: () => void; initialScope?: (typeof ACCESS_SCOPES)[number] }) {
  const { t } = useI18n();
  const { api } = useSession();
  const toast = useToast();
  const [tenant, setTenant] = useState(tenantId ?? '');
  const [scopes, setScopes] = useState<string[]>(initialScope ? [initialScope] : ['support_read']);
  const [minutes, setMinutes] = useState('30');
  return (
    <ActionForm triggerLabel={t('ga.ops.request')} title={t('ga.ops.requestTitle')} description={t('ga.ops.requestHint')} submitLabel={t('ga.ops.request')}
      fields={{ tenant_id: 'ga-ra-tenant', scopes: 'ga-ra-scopes', duration_minutes: 'ga-ra-minutes' }} reasonHint={t('ga.ops.reasonHint')}
      onOpen={() => { setTenant(tenantId ?? ''); setScopes(initialScope ? [initialScope] : ['support_read']); setMinutes('30'); }}
      validate={() => ({ tenant_id: tenant ? undefined : t('ga.form.required'), scopes: scopes.length ? undefined : t('ga.form.required') })}
      onSubmit={async (reason) => {
        await api.post('/global/access-grants', { body: { tenant_id: tenant, scopes: scopes as (typeof ACCESS_SCOPES)[number][], reason, duration_minutes: Number(minutes) } });
        toast.show({ message: t('ga.ops.requested'), tone: 'info' });
      }} onDone={onDone}>
      {(errors) => (
        <>
          {!tenantId && (
            <Select id="ga-ra-tenant" label={t('ga.ops.tenant')} required value={tenant} onChange={(e) => setTenant(e.target.value)} placeholder={t('ga.form.choose')}
              options={tenants.map((x) => ({ value: x.id, label: x.legal_name }))} error={errors.fieldError('tenant_id')} />
          )}
          <fieldset id="ga-ra-scopes" className="ga-fieldset">
            <legend>{t('ga.ops.scopes')}</legend>
            {ACCESS_SCOPES.map((s) => (
              <Checkbox key={s} label={t(`ga.ops.scope.${s}`)} hint={t(`ga.ops.scopeHint.${s}`)} checked={scopes.includes(s)}
                onChange={(e) => setScopes((cur) => (e.target.checked ? [...cur, s] : cur.filter((x) => x !== s)))} />
            ))}
            {errors.fieldError('scopes') && <p className="thy-field__error">{errors.fieldError('scopes')}</p>}
          </fieldset>
          <Select id="ga-ra-minutes" label={t('ga.ops.duration')} value={minutes} onChange={(e) => setMinutes(e.target.value)}
            options={DURATIONS.map((m) => ({ value: String(m), label: t('ga.ops.minutes', { count: m }) }))} error={errors.fieldError('duration_minutes')} />
        </>
      )}
    </ActionForm>
  );
}

function Decide({ grant, tenant, onDone }: { grant: StaffAccessGrant; tenant: string; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  const [approve, setApprove] = useState('approve');
  return (
    <ActionForm triggerLabel={t('ga.ops.decide')} title={t('ga.ops.decideTitle', { tenant })} description={t('ga.ops.decideHint', { reason: grant.reason })} submitLabel={t('ga.action.save')}
      fields={{ approve: 'ga-dg-approve' }} onOpen={() => setApprove('approve')}
      onSubmit={async (reason) => { await api.post('/global/access-grants/{grantId}/decision', { path: { grantId: grant.id }, body: { approve: approve === 'approve', reason } }); }} onDone={onDone}>
      {() => (
        <Select id="ga-dg-approve" label={t('ga.ops.decision')} value={approve} onChange={(e) => setApprove(e.target.value)}
          options={[{ value: 'approve', label: t('ga.ops.approve') }, { value: 'refuse', label: t('ga.ops.refuse') }]} />
      )}
    </ActionForm>
  );
}

function Revoke({ grant, tenant, onDone }: { grant: StaffAccessGrant; tenant: string; onDone: () => void }) {
  const { t } = useI18n();
  const { api } = useSession();
  return (
    <ActionForm triggerLabel={t('ga.ops.revoke')} title={t('ga.ops.revokeTitle', { tenant })} submitLabel={t('ga.ops.revoke')} tone="danger" triggerVariant="secondary"
      onSubmit={async (reason) => { await api.post('/global/access-grants/{grantId}/revocation', { path: { grantId: grant.id }, body: { reason } }); }} onDone={onDone} />
  );
}

function DeadLetters() {
  const { t, fmt } = useI18n();
  const { api } = useSession();
  const [status, setStatus] = useState('open');
  const [shown, setShown] = useState<{ letter: DeadLetter; payload: unknown } | null>(null);
  const [payloadError, setPayloadError] = useState<unknown>(null);
  const loaded = useLoad(() => all(api.paginate('/global/dead-letters', { query: status ? { status: status as DeadLetter['status'] } : {} })), [status]);
  async function show(letter: DeadLetter) {
    setPayloadError(null); setShown(null);
    try { setShown({ letter, payload: (await api.get('/global/dead-letters/{deadLetterId}/payload', { path: { deadLetterId: letter.id } })).payload }); } catch (e) { setPayloadError(e); }
  }
  return (
    <Section id="ga-ops-dead" title={t('ga.ops.deadLetters')}>
      <p>{t('ga.ops.deadIntro')}</p>
      <Select id="ga-ops-dead-status" label={t('ga.field.status')} value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('ga.rules.filterAll')}
        options={['open', 'replayed', 'discarded'].map((s) => ({ value: s, label: t(`ui.status.${s}`) }))} />
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      <Table caption={t('ga.ops.deadLetters')} rows={loaded.data ?? []} rowKey={(d) => d.id} loading={loaded.loading} empty={t('ga.ops.noDead')}
        columns={[
          { key: 'type', header: t('ga.ops.eventType'), rowHeader: true, cell: (d) => <Code>{d.event_type}</Code> },
          { key: 'customer', header: t('ga.ops.tenant'), cell: (d) => (d.tenant_id ? <Link href={`/tenants/${d.tenant_id}`}><Code>{d.tenant_id.slice(0, 8)}</Code></Link> : <Badge tone="neutral">{t('ga.ops.platformEvent')}</Badge>) },
          { key: 'attempts', header: t('ga.ops.attempts'), cell: (d) => fmt.number(d.attempts) },
          { key: 'error', header: t('ga.ops.lastError'), cell: (d) => (d.last_error ? <span dir="ltr" className="ga-code">{d.last_error}</span> : '—') },
          { key: 'dead', header: t('ga.ops.deadAt'), cell: (d) => fmt.dateTime(d.dead_at, 'medium', 'short') },
          { key: 'status', header: t('ga.field.status'), cell: (d) => <StatusTag status={d.status} /> },
          {
            key: 'actions', header: t('ga.ops.actions'), cell: (d) => (
              <div className="ga-actions">
                <Button size="small" variant="ghost" onClick={() => void show(d)}>{t('ga.ops.payload')}</Button>
                {d.status === 'open' && (
                  <>
                    <ActionForm triggerLabel={t('ga.ops.replay')} title={t('ga.ops.replayTitle', { type: d.event_type })} description={t('ga.ops.replayHint')} submitLabel={t('ga.ops.replay')}
                      triggerVariant="secondary" onSubmit={async (reason) => { await api.post('/global/dead-letters/{deadLetterId}/replay', { path: { deadLetterId: d.id }, body: { reason } }); }} onDone={loaded.reload} />
                    <ActionForm triggerLabel={t('ga.ops.discard')} title={t('ga.ops.discardTitle', { type: d.event_type })} description={t('ga.ops.discardHint')} submitLabel={t('ga.ops.discard')}
                      tone="danger" triggerVariant="ghost" onSubmit={async (reason) => { await api.post('/global/dead-letters/{deadLetterId}/discard', { path: { deadLetterId: d.id }, body: { reason } }); }} onDone={loaded.reload} />
                  </>
                )}
              </div>
            ),
          },
        ]} />
      {payloadError !== null && <LoadError error={payloadError} />}
      {shown && (
        <section className="ga-section" aria-labelledby="ga-ops-payload">
          <h3 id="ga-ops-payload">{t('ga.ops.payloadOf', { type: shown.letter.event_type })}</h3>
          <Facts items={[{ label: t('ga.ops.aggregate'), value: <Code>{`${shown.letter.aggregate_type}/${shown.letter.aggregate_id}`}</Code> }]} />
          <pre className="ga-pre" dir="ltr">{JSON.stringify(shown.payload, null, 2)}</pre>
        </section>
      )}
    </Section>
  );
}

