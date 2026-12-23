import { NotificationPreferences, useI18n } from '@thyron/ui';
import { useSession } from '../app/Session.js';
import { Page } from '../app/Shell.js';

/** The member's notification choices (M18): in the application and, where the deployment sends e-mail, by e-mail. */
export function NotificationsPage() {
  const { t } = useI18n();
  const s = useSession();
  return (
    <Page title={t('app.notifications.title')} description={t('app.notifications.description')}>
      <NotificationPreferences load={() => s.api.get('/notifications/preferences', { workspaceId: null })}
        save={(kind, choice) => s.api.put('/notifications/preferences/{kind}', { path: { kind }, body: choice, workspaceId: null })} />
    </Page>
  );
}
