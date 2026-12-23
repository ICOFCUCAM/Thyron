import { Button, Form, TextField, useFormErrors, useI18n, useToast } from '@thyron/ui';
import type { ApiClient } from '@thyron/web-core';
import { useState } from 'react';
import { useLabel } from '../app/components.js';
import type { Membership } from '../lib/types.js';

/** The one-time token's shape in the contract (InvitationAccept). */
export const INVITATION_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The token a link may carry (`?invitation=`), so the invited person need not type it. */
export function invitationFromLocation(search: string = globalThis.location?.search ?? ''): string {
  const v = new URLSearchParams(search).get('invitation')?.trim() ?? '';
  return INVITATION_TOKEN.test(v) ? v : '';
}

/**
 * Joining an organisation with an invitation (POST /invitations/accept):
 * the invited person, signed in with a second factor and the e-mail
 * address the invitation names, enters the one-time token the inviter gave
 * them. Used where a signed-in person is not a member yet, and by a member
 * accepting another role. `onJoined` reloads the session.
 */
export function AcceptInvitation({ api, onJoined, headingLevel = 2 }: { api: ApiClient; onJoined: (membership: Membership) => void; headingLevel?: 1 | 2 }) {
  const { t } = useI18n();
  const label = useLabel();
  const toast = useToast();
  const [token, setToken] = useState(() => invitationFromLocation());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [shape, setShape] = useState(false);
  const errors = useFormErrors(error, { token: 'cp-invitation-token' }, { token: shape ? t('app.invitation.tokenShape') : undefined });
  const Heading = headingLevel === 1 ? 'h1' : 'h2';

  async function accept() {
    const v = token.trim();
    if (!INVITATION_TOKEN.test(v)) { setShape(true); return; }
    setShape(false); setBusy(true); setError(null);
    try {
      const m = await api.post('/invitations/accept', { body: { token: v } });
      toast.show({ message: t('app.invitation.joined', { role: label('role', m.role_code) }), tone: 'success' });
      if (globalThis.history && invitationFromLocation()) globalThis.history.replaceState(null, '', globalThis.location.pathname);
      setBusy(false);
      onJoined(m);
    } catch (e) { setError(e); setBusy(false); }
  }

  return (
    <Form onSubmit={() => void accept()} errors={errors} aria-labelledby="cp-invitation" className="cp-panel">
      <Heading id="cp-invitation">{t('app.invitation.title')}</Heading>
      <p>{t('app.invitation.intro')}</p>
      <TextField id="cp-invitation-token" label={t('app.invitation.token')} hint={t('app.invitation.tokenHint')} dir="ltr" autoComplete="off"
        spellCheck={false} value={token} error={errors.fieldError('token')} onChange={(e) => setToken(e.target.value)} />
      <Button type="submit" loading={busy}>{t('app.invitation.accept')}</Button>
    </Form>
  );
}
