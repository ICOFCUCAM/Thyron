import { Button, Form, TextField, useAuth, useFormErrors, useI18n, useToast, Wordmark } from '@thyron/ui';
import type { ApiClient } from '@thyron/web-core';
import { useEffect, useState } from 'react';

/** The one-time token's shape in the contract (InvitationAccept). */
const INVITATION_TOKEN = /^[A-Za-z0-9_-]{43}$/;

function fromLocation(): string {
  const v = new URLSearchParams(globalThis.location?.search ?? '').get('invitation')?.trim() ?? '';
  return INVITATION_TOKEN.test(v) ? v : '';
}

/**
 * A signed-in person who is not a member yet (identity.not_provisioned)
 * joins with the one-time code the person who invited them handed over
 * (POST /invitations/accept), then the session loads again.
 */
export function JoinPage({ api, onJoined }: { api: ApiClient; onJoined: () => void }) {
  const { t } = useI18n();
  const { auth } = useAuth();
  const toast = useToast();
  const [token, setToken] = useState(fromLocation);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [shape, setShape] = useState(false);
  const errors = useFormErrors(error, { token: 'app-join-token' }, { token: shape ? t('app.join.tokenShape') : undefined });
  useEffect(() => { document.title = t('app.join.title'); }, [t]);
  async function accept() {
    const v = token.trim();
    if (!INVITATION_TOKEN.test(v)) { setShape(true); return; }
    setShape(false); setBusy(true); setError(null);
    try {
      await api.post('/invitations/accept', { body: { token: v } });
      toast.show({ message: t('app.join.joined'), tone: 'success' });
      if (fromLocation()) globalThis.history?.replaceState(null, '', globalThis.location.pathname);
      setBusy(false);
      onJoined();
    } catch (e) { setError(e); setBusy(false); }
  }
  return (
    <div className="app-signin">
      <main className="app-signin__panel" id="thy-main" tabIndex={-1}>
        <p className="app-signin__brand"><Wordmark /></p>
        <h1 className="app-signin__title">{t('app.join.title')}</h1>
        <p>{t('app.join.intro')}</p>
        <Form onSubmit={() => void accept()} errors={errors} aria-label={t('app.join.title')}>
          <TextField id="app-join-token" label={t('app.join.token')} hint={t('app.join.tokenHint')} dir="ltr" autoComplete="off" spellCheck={false}
            value={token} error={errors.fieldError('token')} onChange={(e) => setToken(e.target.value)} />
          <div className="app-actions">
            <Button variant="primary" type="submit" loading={busy}>{t('app.join.accept')}</Button>
            <Button onClick={() => void auth.signOut()}>{t('ui.auth.signOut')}</Button>
          </div>
        </Form>
      </main>
    </div>
  );
}
