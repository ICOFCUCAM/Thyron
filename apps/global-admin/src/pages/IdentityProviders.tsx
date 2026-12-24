import { Badge, StatusTag, Table, useI18n } from '@thyron/ui';
import { useEffect } from 'react';
import { can } from '../app/access.js';
import { useSession } from '../app/session.js';
import { ActionForm } from '../components/ActionForm.js';
import { Code, Loading, PageHeader, Section } from '../components/Layout.js';
import { LoadError } from '../components/Problem.js';
import { useLoad } from '../lib/load.js';

type Provider = { id: string; tenant_id?: string; tenant_name?: string; alias: string; protocol: 'oidc' | 'saml'; display_name: string; email_domains?: string[];
  status: string; requested_at?: string; requested_by_operator?: string | null; decided_at?: string | null; applied_at?: string | null; last_error?: string | null };

/**
 * Single sign-on requests (M21): a customer's tenant owner asks for their
 * own identity provider; a THYRON super administrator approves or refuses
 * (not the operator who asked, when staff asked), and an approved provider is
 * applied to the identity broker at once. A failed application can be
 * applied again. Operators read.
 */
export function IdentityProviders() {
  const { api, role } = useSession();
  const { t, fmt } = useI18n();
  useEffect(() => { document.title = `${t('ga.nav.identityProviders')} · ${t('ga.brand.title')}`; }, [t]);
  const loaded = useLoad(async () => (await api.get('/global/identity-providers')) as unknown as Provider[], []);
  const decide = can.superOnly(role);
  return (
    <div className="ga-page" aria-busy={loaded.loading}>
      <PageHeader title={t('ga.idp.title')} intro={t('ga.idp.intro')} />
      {loaded.loading && !loaded.data && <Loading />}
      {loaded.error !== null && <LoadError error={loaded.error} onRetry={loaded.reload} />}
      {loaded.data && (
        <Section id="ga-idp" title={t('ga.idp.list')}>
          <Table caption={t('ga.idp.list')} rows={loaded.data} rowKey={(r) => r.id} empty={t('ga.idp.none')}
            columns={[
              { key: 'tenant', header: t('ga.idp.tenant'), rowHeader: true, cell: (r) => r.tenant_name ?? <Code>{r.tenant_id ?? ''}</Code> },
              { key: 'name', header: t('ga.idp.provider'), cell: (r) => <>{r.display_name} <Badge>{r.protocol.toUpperCase()}</Badge></> },
              { key: 'domains', header: t('ga.idp.domains'), cell: (r) => <span dir="ltr">{(r.email_domains ?? []).join(', ')}</span> },
              { key: 'status', header: t('ga.field.status'), cell: (r) => <>{<StatusTag status={r.status} />}{r.last_error ? <span className="ga-muted"> {r.last_error}</span> : null}</> },
              { key: 'asked', header: t('ga.idp.requested'), cell: (r) => (r.requested_at ? fmt.date(r.requested_at) : '') },
              ...(decide ? [{ key: 'act', header: t('ga.field.actions'), cell: (r: Provider) => <Decide p={r} onDone={loaded.reload} /> }] : []),
            ]} />
        </Section>
      )}
    </div>
  );
}

function Decide({ p, onDone }: { p: Provider; onDone: () => void }) {
  const { api } = useSession();
  const { t } = useI18n();
  if (p.status === 'requested') {
    return (
      <div className="ga-actions">
        <ActionForm triggerLabel={t('ga.idp.approve')} title={t('ga.idp.approveTitle', { name: p.display_name })} description={t('ga.idp.approveHint')} submitLabel={t('ga.idp.approve')}
          onSubmit={async (note) => { await api.post('/global/identity-providers/{providerId}/decision', { path: { providerId: p.id }, body: { approve: true, note } }); }} onDone={onDone} />
        <ActionForm triggerLabel={t('ga.idp.refuse')} tone="danger" title={t('ga.idp.refuseTitle', { name: p.display_name })} submitLabel={t('ga.idp.refuse')}
          onSubmit={async (note) => { await api.post('/global/identity-providers/{providerId}/decision', { path: { providerId: p.id }, body: { approve: false, note } }); }} onDone={onDone} />
      </div>
    );
  }
  if (p.status === 'approved' || p.status === 'failed') {
    return (
      <ActionForm triggerLabel={t('ga.idp.apply')} title={t('ga.idp.applyTitle', { name: p.display_name })} submitLabel={t('ga.idp.apply')} reason="none"
        onSubmit={async () => { await api.post('/global/identity-providers/{providerId}/apply', { path: { providerId: p.id } }); }} onDone={onDone} />
    );
  }
  return null;
}
