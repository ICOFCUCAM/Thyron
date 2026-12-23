import { useI18n } from '@thyron/ui';
import { useNavigate } from 'react-router';
import { Page } from '../app/components.js';
import { useSession } from '../app/session.js';
import { AcceptInvitation } from './AcceptInvitation.js';

/** A member accepting an invitation to another role or workspace: joins, then works in the workspace of the new role. */
export function InvitationScreen() {
  const { t } = useI18n();
  const { api, switchWorkspace, workspaceId, reload } = useSession();
  const navigate = useNavigate();
  return (
    <Page title={t('app.invitation.title')}>
      <AcceptInvitation api={api} onJoined={(m) => {
        void navigate('/');
        if (m.workspace_id && m.workspace_id !== workspaceId) switchWorkspace(m.workspace_id); else reload();
      }} />
    </Page>
  );
}
