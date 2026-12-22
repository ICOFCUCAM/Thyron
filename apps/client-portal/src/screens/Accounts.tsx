import { Button, ConfirmAction, StatusTag, Table, useI18n, useToast, type Column } from '@thyron/ui';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { AccessNotice, AppLink, Loading, Page, ProblemNotice } from '../app/components.js';
import { useSession } from '../app/session.js';
import { collect, useQuery } from '../lib/async.js';
import type { AccountHealth, SocialAccount } from '../lib/types.js';
import { When } from './shared.js';

/** Where the platform sends the consent result back; the API accepts only addresses in its OAUTH_REDIRECT_URIS. */
export const CONNECT_CALLBACK_PATH = '/accounts/connect/callback';
const PENDING_PREFIX = 'thyron.client-portal.connect.';

function connectCallbackUri(): string {
  return `${location.origin}${CONNECT_CALLBACK_PATH}`;
}

/** The account a consent round trip belongs to, kept for the trip only (by the state the API issued; no token). */
function rememberPending(state: string, accountId: string) {
  try { sessionStorage.setItem(PENDING_PREFIX + state, accountId); } catch { /* without it the callback asks the user to start again */ }
}
function takePending(state: string): string | null {
  try {
    const v = sessionStorage.getItem(PENDING_PREFIX + state);
    sessionStorage.removeItem(PENDING_PREFIX + state);
    return v;
  } catch { return null; }
}

/** Official accounts of the workspace with their health; connect through the platform's consent page and revoke with a reason. */
export function AccountsScreen() {
  const { t } = useI18n();
  const { api, can, access } = useSession();
  const toast = useToast();
  const [nonce, setNonce] = useState(0);
  const accounts = useQuery((signal) => collect(api.paginate('/accounts', { signal })), [nonce], can('listAccounts'));
  const [health, setHealth] = useState<Record<string, AccountHealth>>({});
  const [actionError, setActionError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);

  if (!can('listAccounts')) return <Page title={t('app.accounts.title')}><AccessNotice access={access('listAccounts')} /></Page>;

  async function check(a: SocialAccount) {
    setBusy(a.id); setActionError(null);
    try {
      const h = await api.post('/accounts/{accountId}/health-checks', { path: { accountId: a.id } });
      setHealth((m) => ({ ...m, [a.id]: h }));
      toast.show({ message: t('app.accounts.checked', { name: a.account_name }), tone: h.status === 'healthy' ? 'success' : 'warning' });
    } catch (e) { setActionError(e); }
    setBusy(null);
  }
  async function connect(a: SocialAccount) {
    setBusy(a.id); setActionError(null);
    try {
      const r = await api.post('/accounts/{accountId}/connect', { path: { accountId: a.id }, body: { redirect_uri: connectCallbackUri() } });
      rememberPending(r.state, a.id);
      location.assign(r.authorisation_url);
    } catch (e) { setActionError(e); setBusy(null); }
  }

  const columns: Column<SocialAccount>[] = [
    { key: 'name', header: t('app.accounts.name'), rowHeader: true, cell: (a) => <>{a.account_name}<br /><span className="cp-muted">{a.public_identity}</span></> },
    { key: 'platform', header: t('app.accounts.platform'), cell: (a) => a.platform_code ?? '' },
    { key: 'ownership', header: t('app.accounts.ownership'), cell: (a) => <StatusTag status={a.ownership_status} /> },
    { key: 'connection', header: t('app.accounts.connection'), cell: (a) => <StatusTag status={a.connection_status} /> },
    { key: 'health', header: t('app.accounts.health'), cell: (a) => {
      const h = health[a.id];
      const status = h?.status ?? a.last_health_status;
      return status ? <><StatusTag status={status} /> <span className="cp-muted"><When value={h?.checked_at ?? a.last_health_check} /></span>{h?.detail && <><br />{h.detail}</>}</>
        : <span className="cp-muted">{t('app.accounts.notChecked')}</span>;
    } },
    { key: 'publishing', header: t('app.accounts.publishing'), cell: (a) => (a.publishing_suspended ? <StatusTag status="suspended" /> : t('app.accounts.publishingOn')) },
    { key: 'actions', header: t('app.common.actions'), cell: (a) => (
      <div className="cp-row">
        {can('checkAccountHealth') && <Button size="small" onClick={() => void check(a)} loading={busy === a.id}>{t('app.accounts.check')}</Button>}
        {can('connectAccount') && a.connection_status !== 'connected' && a.connection_status !== 'revoked' && (
          <Button size="small" onClick={() => void connect(a)} disabled={busy === a.id}>{t('app.accounts.connect')}</Button>
        )}
        {can('revokeAccount') && a.connection_status !== 'revoked' && (
          <ConfirmAction triggerLabel={t('app.accounts.revoke')} title={t('app.accounts.revokeTitle', { name: a.account_name })} description={t('app.accounts.revokeIntro')}
            confirmLabel={t('app.accounts.revoke')} tone="danger"
            onConfirm={async (reason) => {
              const r = await api.post('/accounts/{accountId}/revoke', { path: { accountId: a.id }, body: { reason } });
              toast.show({ message: t(r.platform_revoked ? 'app.accounts.revokedAtPlatform' : 'app.accounts.revokedHere'), tone: 'info' });
              setNonce((n) => n + 1);
            }} />
        )}
      </div>
    ) },
  ];

  return (
    <Page title={t('app.accounts.title')} intro={t('app.accounts.intro')}>
      {actionError ? <ProblemNotice error={actionError} /> : null}
      {accounts.error ? <ProblemNotice error={accounts.error} /> : (
        <Table caption={t('app.accounts.caption')} columns={columns} rows={accounts.data ?? []} rowKey={(a) => a.id} loading={accounts.loading} empty={t('app.accounts.empty')} />
      )}
    </Page>
  );
}

/** The platform's answer to a consent request: completes the connection (POST /accounts/{id}/connect/complete). */
export function AccountConnectCallback() {
  const { t } = useI18n();
  const { api } = useSession();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const [outcome, setOutcome] = useState<{ account?: SocialAccount; error?: unknown; reason?: string } | null>(null);
  const once = useRef(false);

  useEffect(() => {
    if (once.current) return;
    once.current = true;
    const code = search.get('code'), state = search.get('state'), providerError = search.get('error');
    // The code and state leave the address bar at once.
    navigate(CONNECT_CALLBACK_PATH, { replace: true });
    if (providerError) { setOutcome({ reason: 'app.accounts.consentRefused' }); return; }
    if (!code || !state) { setOutcome({ reason: 'app.accounts.consentMissing' }); return; }
    const accountId = takePending(state);
    if (!accountId) { setOutcome({ reason: 'app.accounts.consentUnknown' }); return; }
    api.post('/accounts/{accountId}/connect/complete', { path: { accountId }, body: { state, code } })
      .then((account) => setOutcome({ account }), (error: unknown) => setOutcome({ error }));
  }, [api, navigate, search]);

  return (
    <Page title={t('app.accounts.connectTitle')}>
      {!outcome ? <Loading /> : outcome.account ? (
        <p role="status">{t('app.accounts.connected', { name: outcome.account.account_name })}</p>
      ) : outcome.error ? <ProblemNotice error={outcome.error} /> : <p role="alert">{t(outcome.reason!)}</p>}
      <p><AppLink to="/accounts">{t('app.accounts.back')}</AppLink></p>
    </Page>
  );
}
