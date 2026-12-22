import { Breadcrumbs, Button, Card, ConfirmAction, Select, StatusTag, TextField, useI18n, useToast } from '@thyron/ui';
import { useState } from 'react';
import { useParams } from 'react-router';
import { DefinitionList, Loading, Notice, SectionProblem } from '../app/components.js';
import { FormDialog, useRequired } from '../app/forms.js';
import { useSession } from '../app/Session.js';
import { Page } from '../app/Shell.js';
import type { AccountHealth, PlatformRateLimit, SocialAccount } from '../app/types.js';
import { collect } from '../lib/collect.js';
import { allows } from '../lib/roles.js';
import { useAsync } from '../lib/useAsync.js';
import { RateLimitTable, usePlatforms } from './Accounts.js';
import { rememberConnection } from './ConnectCallback.js';

const METHODS = ['platform_admin_role', 'oauth_owner_confirmation', 'signed_declaration', 'domain_verification'] as const;

/** One account: health, ownership, connection through the platform's consent, the publishing kill switch, revocation and rate limits. */
export function AccountDetailPage() {
  const { workspaceId = '', accountId = '' } = useParams();
  const { t, fmt } = useI18n();
  const s = useSession();
  const toast = useToast();
  const roles = s.rolesIn(workspaceId);
  const account = useAsync<SocialAccount>(() => s.api.get('/accounts/{accountId}', { path: { accountId }, workspaceId }), [s.api, accountId, workspaceId]);
  const health = useAsync<AccountHealth | null>(async () => (allows('getAccountHealth', roles) ? s.api.get('/accounts/{accountId}/health', { path: { accountId }, workspaceId }) : null),
    [s.api, accountId, workspaceId]);
  const platforms = usePlatforms();
  const limits = useAsync<PlatformRateLimit[]>(async () => (await collect(s.api.paginate('/global/rate-limits', { query: { limit: 200 } }), 1000)).items, [s.api]);
  const [connectError, setConnectError] = useState<unknown>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<unknown>(null);
  const manage = allows('revokeAccount', roles);
  const reload = () => { account.reload(); health.reload(); };

  const a = account.data;
  const title = a ? a.account_name : t('app.account.title');
  const platformName = (code: string | undefined) => (platforms.data ?? []).find((p) => p.code === code)?.name ?? code ?? '';

  async function connect() {
    setConnectError(null);
    try {
      const r = await s.api.post('/accounts/{accountId}/connect', { path: { accountId }, workspaceId, body: { redirect_uri: `${window.location.origin}/accounts/connect/callback` } });
      rememberConnection({ accountId, workspaceId, state: r.state });
      window.location.assign(r.authorisation_url);
    } catch (e) {
      setConnectError(e);
    }
  }
  async function check() {
    setChecking(true); setCheckError(null);
    try {
      await s.api.post('/accounts/{accountId}/health-checks', { path: { accountId }, workspaceId });
      toast.show({ message: t('app.account.checked'), tone: 'success' });
      reload();
    } catch (e) { setCheckError(e); } finally { setChecking(false); }
  }

  return (
    <Page title={title} description={a ? t('app.account.description', { workspace: s.workspaceName(a.workspace_id), platform: platformName(a.platform_code) }) : undefined}>
      <Breadcrumbs items={[{ label: t('app.nav.accounts'), href: '/accounts' }, { label: title }]} />
      {account.loading ? <Loading /> : account.error ? <SectionProblem error={account.error} onRetry={account.reload} /> : a && (
        <div className="app-grid">
          <Card title={t('app.account.overview')}>
            <DefinitionList items={[
              [t('app.accounts.platform'), platformName(a.platform_code)],
              [t('app.accounts.type'), t(`app.accountType.${a.account_type}`)],
              [t('app.accounts.publicIdentity'), a.public_identity],
              [t('app.accounts.externalId'), a.external_account_id ? <code dir="ltr">{a.external_account_id}</code> : '—'],
              [t('app.accounts.ownership'), <StatusTag status={a.ownership_status === 'pending' ? 'unverified' : a.ownership_status} />],
              [t('app.accounts.connection'), <StatusTag status={a.connection_status} />],
              [t('app.accounts.publishing'), <StatusTag status={a.publishing_suspended ? 'suspended' : 'active'} />],
              [t('app.account.connectedAt'), a.connected_at ? fmt.dateTime(a.connected_at) : '—'],
              [t('app.account.scopes'), a.permission_scope?.length ? fmt.list(a.permission_scope) : '—'],
              [t('app.account.statusReason'), a.status_reason ?? '—'],
            ]} />
          </Card>

          <Card title={t('app.account.healthTitle')}>
            {health.loading ? <Loading /> : health.error ? <SectionProblem error={health.error} onRetry={health.reload} /> : health.data === null ? <Notice>{t('app.account.healthNotPermitted')}</Notice> : (
              <DefinitionList items={[
                [t('app.accounts.health'), health.data!.status ? <StatusTag status={health.data!.status} /> : t('app.accounts.notChecked')],
                [t('app.accounts.lastCheck'), health.data!.checked_at ? fmt.dateTime(health.data!.checked_at) : '—'],
                [t('app.account.tokenExpires'), health.data!.token_expires_at ? fmt.dateTime(health.data!.token_expires_at) : '—'],
                [t('app.account.detail'), health.data!.detail ?? '—'],
              ]} />
            )}
            {allows('checkAccountHealth', roles) && a.connection_status !== 'revoked' && <Button onClick={() => void check()} loading={checking}>{t('app.account.checkNow')}</Button>}
            {checkError ? <SectionProblem error={checkError} /> : null}
          </Card>

          {manage && a.connection_status !== 'revoked' && (
            <Card title={t('app.account.manage')}>
              {a.ownership_status !== 'verified' && <VerifyOwnership account={a} onDone={reload} />}
              <div className="app-actions">
                <Button variant="primary" onClick={() => void connect()} disabled={a.ownership_status !== 'verified'}>
                  {a.connection_status === 'connected' ? t('app.account.reconnect') : t('app.account.connect')}
                </Button>
                <ConfirmAction triggerLabel={a.publishing_suspended ? t('app.account.resume') : t('app.account.suspend')}
                  title={a.publishing_suspended ? t('app.account.resumeTitle') : t('app.account.suspendTitle')} description={t('app.account.suspendHint')}
                  confirmLabel={a.publishing_suspended ? t('app.account.resume') : t('app.account.suspend')} tone={a.publishing_suspended ? 'primary' : 'danger'}
                  onConfirm={async (reason) => {
                    await s.api.post('/accounts/{accountId}/publishing-suspension', { path: { accountId }, workspaceId, body: { suspended: !a.publishing_suspended, reason } });
                    reload();
                  }} />
                <ConfirmAction triggerLabel={t('app.account.revoke')} title={t('app.account.revokeTitle', { name: a.account_name })} description={t('app.account.revokeHint')}
                  confirmLabel={t('app.account.revoke')} tone="danger"
                  onConfirm={async (reason) => {
                    await s.api.post('/accounts/{accountId}/revoke', { path: { accountId }, workspaceId, body: { reason } });
                    toast.show({ message: t('app.account.revoked'), tone: 'success' });
                    reload();
                  }} />
              </div>
              {a.ownership_status !== 'verified' && <p className="app-muted">{t('app.account.connectNeedsOwnership')}</p>}
              {connectError ? <SectionProblem error={connectError} /> : null}
            </Card>
          )}

          <Card title={t('app.accounts.rateLimits')}>
            {limits.loading ? <Loading /> : limits.error ? <SectionProblem error={limits.error} /> : (
              <RateLimitTable limits={(limits.data ?? []).filter((l) => l.platform_id === a.platform_id || l.platform_code === a.platform_code)} platformName={platformName} />
            )}
            <p className="app-muted">{t('app.account.limitsConfigured', { limits: a.publishing_limits && Object.keys(a.publishing_limits).length ? fmt.list(Object.entries(a.publishing_limits).map(([k, v]) => `${k}: ${String(v)}`)) : '—' })}</p>
          </Card>
        </div>
      )}
    </Page>
  );
}

function VerifyOwnership({ account, onDone }: { account: SocialAccount; onDone: () => void }) {
  const { t } = useI18n();
  const s = useSession();
  const required = useRequired();
  const [method, setMethod] = useState('');
  const [evidence, setEvidence] = useState('');
  const [decision, setDecision] = useState<'verified' | 'rejected'>('verified');
  return (
    <FormDialog triggerLabel={t('app.account.verify')} title={t('app.account.verifyTitle', { name: account.account_name })} description={t('app.account.verifyHint')}
      submitLabel={t('app.account.record')} fields={{ method: 'own-method', evidence_ref: 'own-evidence', decision: 'own-decision' }}
      onOpen={() => { setMethod(''); setEvidence(''); setDecision('verified'); }}
      validate={() => ({ method: required(method, t('app.account.method')), evidence_ref: required(evidence, t('app.account.evidence')) })}
      onSubmit={async () => {
        await s.api.post('/accounts/{accountId}/ownership-verifications', { path: { accountId: account.id }, workspaceId: account.workspace_id,
          body: { method: method as (typeof METHODS)[number], evidence_ref: evidence.trim(), decision } });
        onDone();
      }}>
      {(e) => (
        <>
          <Select id="own-method" label={t('app.account.method')} required placeholder={t('app.form.choose')} value={method} onChange={(ev) => setMethod(ev.target.value)}
            options={METHODS.map((m) => ({ value: m, label: t(`app.verifyMethod.${m}`) }))} error={e.fieldError('method')} />
          <TextField id="own-evidence" label={t('app.account.evidence')} hint={t('app.account.evidenceHint')} required value={evidence} onChange={(ev) => setEvidence(ev.target.value)} error={e.fieldError('evidence_ref')} />
          <Select id="own-decision" label={t('app.account.decision')} value={decision} onChange={(ev) => setDecision(ev.target.value as 'verified' | 'rejected')}
            options={[{ value: 'verified', label: t('ui.status.verified') }, { value: 'rejected', label: t('ui.status.rejected') }]} error={e.fieldError('decision')} />
        </>
      )}
    </FormDialog>
  );
}
