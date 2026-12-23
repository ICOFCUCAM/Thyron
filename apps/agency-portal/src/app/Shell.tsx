import { AppShell, Badge, NotificationCenter, SignOutButton, TableReflowProvider, useAuth, useI18n, type NavItem, type Notice } from '@thyron/ui';
import { createContext, useContext, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { allows } from '../lib/roles.js';
import { LanguagePicker } from './App.js';
import { useSession } from './Session.js';

interface RouteAnnouncer {
  /** A page calls this with its title: sets the document title and announces it after a navigation. */
  announce: (title: string) => void;
  /** Whether the current page was reached by navigating inside the application (focus moves to its heading). */
  navigated: boolean;
}
const RouteContext = createContext<RouteAnnouncer>({ announce: () => undefined, navigated: false });
export const useRouteAnnouncer = () => useContext(RouteContext);

export interface NavEntry { path: string; labelKey: string; visible: boolean }

/** The navigation, by role and module. The API stays the authority: a screen shows its refusals too. */
export function useNavigation(): NavEntry[] {
  const s = useSession();
  const comms = s.moduleAvailable('comms_ops');
  return [
    { path: '/', labelKey: 'app.nav.dashboard', visible: true },
    { path: '/structure', labelKey: 'app.nav.structure', visible: s.can('listOrganisations') },
    { path: '/people', labelKey: 'app.nav.people', visible: s.can('listMemberships') || s.can('listInvitations') },
    { path: '/accounts', labelKey: 'app.nav.accounts', visible: s.can('listAccounts') },
    { path: '/calendar', labelKey: 'app.nav.calendar', visible: comms && s.can('listPublishingJobs') },
    { path: '/analytics', labelKey: 'app.nav.analytics', visible: s.moduleAvailable('analytics') && s.can('getAnalyticsOverview') },
    // Licence and usage is the organisation's, so only its organisation-wide roles count.
    { path: '/licence', labelKey: 'app.nav.licence', visible: allows('getCapacity', s.tenantRoles) },
    { path: '/notifications', labelKey: 'app.nav.notifications', visible: true },
  ];
}

/** Where a notice leads in this portal: its workspace's job or account, else nowhere (the notice says enough). */
export function noticeHref(n: Notice & { workspace_id?: string | null }): string | null {
  if (n.subject_type === 'publishing_job' && n.workspace_id && n.subject_id) return `/calendar/jobs/${n.workspace_id}/${n.subject_id}`;
  if (n.subject_type === 'tenant') return '/';
  return null;
}

/** The notification centre: the member's notices for the workspace shown, and organisation-wide ones. */
function Notifications() {
  const s = useSession();
  const navigate = useNavigate();
  const ws = s.workspaceId;
  return (
    <NotificationCenter
      key={ws ?? ''}
      source={{
        list: async (unread, signal) => (await s.api.page('/notifications', { query: { limit: 30, ...(unread ? { unread: true } : {}) }, workspaceId: ws, ...(signal ? { signal } : {}) })).items,
        summary: (signal) => s.api.get('/notifications/summary', { workspaceId: ws, ...(signal ? { signal } : {}) }),
        markRead: (id) => s.api.post('/notifications/{notificationId}/read', { path: { notificationId: id }, workspaceId: ws }),
        markAllRead: () => s.api.post('/notifications/read-all', { workspaceId: ws }),
      }}
      hrefFor={noticeHref} onNavigate={(href) => { void navigate(href); }} />
  );
}

function isCurrent(path: string, pathname: string) {
  return path === '/' ? pathname === '/' : pathname === path || pathname.startsWith(`${path}/`);
}

export function Shell({ children }: { children: ReactNode }) {
  const { t, locale } = useI18n();
  const s = useSession();
  const { state } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const nav = useNavigation();
  const [announcement, setAnnouncement] = useState('');
  const firstKey = useRef(location.key);
  const navigated = location.key !== firstKey.current;

  const items: NavItem[] = nav.filter((n) => n.visible).map((n) => ({ href: n.path, label: t(n.labelKey), current: isCurrent(n.path, location.pathname) }));

  // The design system's shell renders plain links; inside the application they navigate without a reload,
  // so the session (held in memory only) survives.
  function intercept(e: MouseEvent<HTMLDivElement>) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as HTMLElement).closest('a');
    if (!a || a.target || a.hasAttribute('download') || !a.href) return;
    const url = new URL(a.href);
    if (url.origin !== window.location.origin || a.getAttribute('href')?.startsWith('#')) return;
    e.preventDefault();
    void navigate(url.pathname + url.search + url.hash);
  }

  const announcer: RouteAnnouncer = {
    navigated,
    announce: (title) => {
      document.title = t('app.documentTitle', { page: title });
      if (navigated) setAnnouncement(t('app.route.announce', { page: title }));
    },
  };

  const workspaceOptions = s.workspaces.filter((w) => w.status !== 'archived');

  return (
    <div onClick={intercept} className="app-root">
      <AppShell
        navigation={items}
        navigationLabel={t('app.nav.label')}
        actions={
          <>
            <div className="app-context">
              <label className="app-context__label" htmlFor="app-workspace">{t('app.context.workspace')}</label>
              <select id="app-workspace" className="thy-input thy-select app-context__select" value={s.workspaceId ?? ''} onChange={(e) => s.setWorkspaceId(e.target.value || null)}>
                <option value="">{t('app.context.allWorkspaces', { count: workspaceOptions.length })}</option>
                {workspaceOptions.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            </div>
            <Notifications />
            <LanguagePicker />
            <span className="app-user">
              <span className="app-user__name">{state.user?.name ?? s.me.user.display_name}</span>
              <Badge tone="neutral">{t(`app.tenantType.${s.me.tenant_type}`)}</Badge>
            </span>
            <SignOutButton size="small" />
          </>
        }
        footer={<p className="app-footer">{t('app.footer.timeZone', { zone: locale.timeZone })}</p>}
      >
        {/* On a phone, tables become cards (mobile access). */}
        <TableReflowProvider value="cards">
          <RouteContext.Provider value={announcer}>{children}</RouteContext.Provider>
        </TableReflowProvider>
        <div className="thy-visually-hidden" aria-live="polite" aria-atomic="true">{announcement}</div>
      </AppShell>
    </div>
  );
}

/** The frame of each screen: its heading (focused after a navigation), description and actions. */
export function Page({ title, description, actions, children, synthetic }: { title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode; synthetic?: string }) {
  const { announce, navigated } = useRouteAnnouncer();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { announce(title); }, [title]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (navigated) heading.current?.focus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="app-page" data-synthetic={synthetic}>
      <div className="app-page__header">
        <div>
          <h1 ref={heading} tabIndex={-1} className="app-page__title">{title}</h1>
          {description && <p className="app-page__description">{description}</p>}
        </div>
        {actions && <div className="app-page__actions">{actions}</div>}
      </div>
      {children}
    </div>
  );
}
