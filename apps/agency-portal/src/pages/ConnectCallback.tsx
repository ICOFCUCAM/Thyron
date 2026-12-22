import { Card, useI18n } from '@thyron/ui';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Loading, Notice, SectionProblem } from '../app/components.js';
import { useSession } from '../app/Session.js';
import { Page } from '../app/Shell.js';

const KEY = 'thyron.agency.connect';

interface PendingConnection { accountId: string; workspaceId: string; state: string; created: number }

/** Keeps which account is being connected across the platform's consent page (no token: the platform's code goes to the API). */
export function rememberConnection(p: Omit<PendingConnection, 'created'>) {
  sessionStorage.setItem(KEY, JSON.stringify({ ...p, created: Date.now() }));
}

function takeConnection(): PendingConnection | null {
  const raw = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as PendingConnection;
    return Date.now() - p.created < 15 * 60_000 ? p : null;
  } catch { return null; }
}

/** The platform's consent returns here (the redirect_uri sent to POST /accounts/{id}/connect); the API completes the connection. */
export function ConnectCallbackPage() {
  const { t } = useI18n();
  const s = useSession();
  const [params, setParams] = useSearchParams();
  const [outcome, setOutcome] = useState<{ ok: boolean; error?: unknown; accountId?: string; workspaceId?: string } | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const code = params.get('code');
    const state = params.get('state');
    const denied = params.get('error');
    setParams({}, { replace: true });   // the code leaves the address bar
    const pending = takeConnection();
    if (!pending || !state || state !== pending.state || (!code && !denied)) { setOutcome({ ok: false }); return; }
    if (denied || !code) { setOutcome({ ok: false, accountId: pending.accountId, workspaceId: pending.workspaceId }); return; }
    s.api.post('/accounts/{accountId}/connect/complete', { path: { accountId: pending.accountId }, workspaceId: pending.workspaceId, body: { state, code } })
      .then(() => setOutcome({ ok: true, accountId: pending.accountId, workspaceId: pending.workspaceId }),
        (error: unknown) => setOutcome({ ok: false, error, accountId: pending.accountId, workspaceId: pending.workspaceId }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Page title={t('app.connect.title')}>
      <Card>
        {!outcome ? <Loading label={t('app.connect.working')} /> : outcome.ok ? <p role="status">{t('app.connect.done')}</p> : (
          outcome.error ? <SectionProblem error={outcome.error} /> : <Notice tone="warning">{t('app.connect.failed')}</Notice>
        )}
        {outcome?.accountId && <p><Link className="thy-link" to={`/accounts/${outcome.workspaceId}/${outcome.accountId}`}>{t('app.connect.back')}</Link></p>}
      </Card>
    </Page>
  );
}
