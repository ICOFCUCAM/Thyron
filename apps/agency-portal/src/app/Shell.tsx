import {
  AppShell, NotificationCenter, PageHeader, TableReflowProvider, useAuth, useI18n, WorkspaceSwitcher, type Crumb, type NavItem, type NavSection, type Notice, type ShellIconName,
} from '@thyron/ui';
import { createPreferenceStore } from '@thyron/web-core';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { allows } from '../lib/roles.js';
import { useLanguageControl } from './App.js';
import { offeredCode } from '../lib/locale.js';
import { useSession } from './Session.js';

interface RouteAnnouncer {
  /** A page calls this with its title: sets the document title and announces it after a navigation. */
  announce: (title: string) => void;
  /** Whether the current page was reached by navigating inside the application (focus moves to its heading). */
  navigated: boolean;
}
const RouteContext = createContext<RouteAnnouncer>({ announce: () => undefined, navigated: false });
export const useRouteAnnouncer = () => useContext(RouteContext);

export interface NavEntry { path: string; labelKey: string; visible: boolean; icon: ShellIconName; shortcut: string; group: 'organisation' | 'communications' | 'account' }

/** The navigation, by role and module. The API stays the authority: a screen shows its refusals too. */
export function useNavigation(): NavEntry[] {
  const s = useSession();
  const comms = s.moduleAvailable('comms_ops');
  return [
    { path: '/', labelKey: 'app.nav.dashboard', visible: true, icon: 'dashboard', shortcut: 'd', group: 'organisation' },
    { path: '/structure', labelKey: 'app.nav.structure', visible: s.can('listOrganisations'), icon: 'structure', shortcut: 'o', group: 'organisation' },
    { path: '/people', labelKey: 'app.nav.people', visible: s.can('listMemberships') || s.can('listInvitations'), icon: 'people', shortcut: 'p', group: 'organisation' },
    { path: '/accounts', labelKey: 'app.nav.accounts', visible: s.can('listAccounts'), icon: 'accounts', shortcut: 'a', group: 'communications' },
    { path: '/calendar', labelKey: 'app.nav.calendar', visible: comms && s.can('listPublishingJobs'), icon: 'calendar', shortcut: 'c', group: 'communications' },
    { path: '/analytics', labelKey: 'app.nav.analytics', visible: s.moduleAvailable('analytics') && s.can('getAnalyticsOverview'), icon: 'analytics', shortcut: 'n', group: 'communications' },
    // Licence and usage is the organisation's, so only its organisation-wide roles count.
    { path: '/licence', labelKey: 'app.nav.licence', visible: allows('getCapacity', s.tenantRoles), icon: 'licence', shortcut: 'l', group: 'account' },
    { path: '/notifications', labelKey: 'app.nav.notifications', visible: true, icon: 'notifications', shortcut: 'm', group: 'account' },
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

const GROUP_LABEL: Record<NavEntry['group'], string> = { organisation: 'app.nav.group.organisation', communications: 'app.nav.group.communications', account: 'app.nav.group.account' };

export function Shell({ children }: { children: ReactNode }) {
  const { t, translator, locale } = useI18n();
  const s = useSession();
  const { state } = useAuth();
  const { setLanguage } = useLanguageControl();
  const location = useLocation();
  const navigate = useNavigate();
  const nav = useNavigation();
  const [announcement, setAnnouncement] = useState('');
  const firstKey = useRef(location.key);
  const navigated = location.key !== firstKey.current;
  const subject = state.user?.subject ?? null;
  const preferences = useMemo(() => createPreferenceStore({ app: 'agency-portal', subject }), [subject]);

  const visible = nav.filter((n) => n.visible);
  const item = (n: NavEntry): NavItem => ({ href: n.path, label: t(n.labelKey), current: isCurrent(n.path, location.pathname), icon: n.icon, shortcut: n.shortcut });
  const sections: NavSection[] = (['organisation', 'communications', 'account'] as const)
    .map((g) => ({ id: g, label: t(GROUP_LABEL[g]), items: visible.filter((n) => n.group === g).map(item) }))
    .filter((g) => g.items.length > 0);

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
  const current = workspaceOptions.find((w) => w.id === s.workspaceId);
  const role = s.me.roles.map((r) => (translator.has(`app.role.${r}`) ? t(`app.role.${r}`) : r))[0];
  const languages = locale.languages.length < 2 ? undefined : {
    value: offeredCode(locale), label: t('app.language.label'), onChange: setLanguage,
    options: locale.languages.map((l) => ({ value: l.code, lang: l.code, dir: l.direction, label: l.beta ? t('app.language.beta', { name: l.name }) : l.name })),
  };

  return (
    <div onClick={intercept} className="app-root">
      <AppShell
        sections={sections}
        navigationLabel={t('app.nav.label')}
        workspace={
          <WorkspaceSwitcher
            id="app-workspace"
            label={t('app.context.workspace')}
            value={s.workspaceId ?? ''}
            onChange={(v) => s.setWorkspaceId(v || null)}
            description={current ? s.organisationName(current.organisation_id) || t(`app.tenantType.${s.me.tenant_type}`) : t(`app.tenantType.${s.me.tenant_type}`)}
            options={[{ value: '', label: t('app.context.allWorkspaces', { count: workspaceOptions.length }) }, ...workspaceOptions.map((w) => ({ value: w.id, label: w.name }))]}
          />
        }
        notifications={<Notifications />}
        user={{ name: state.user?.name ?? s.me.user.display_name, ...(role ? { role } : {}), detail: t(`app.tenantType.${s.me.tenant_type}`) }}
        languages={languages}
        preferences={preferences}
        onNavigate={(href) => { void navigate(href); }}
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

/** The frame of each screen: the shared page header (breadcrumbs, heading focused after a navigation, description, actions). */
export function Page({ title, description, actions, crumbs, children, synthetic }: { title: string; description?: ReactNode; actions?: ReactNode; crumbs?: readonly Crumb[]; children: ReactNode; synthetic?: string }) {
  const { announce, navigated } = useRouteAnnouncer();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { announce(title); }, [title]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (navigated) heading.current?.focus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="app-page" data-synthetic={synthetic}>
      <PageHeader title={title} description={description} actions={actions} crumbs={crumbs} titleRef={heading} titleProps={{ className: 'app-page__title' }} className="app-page__header" />
      {children}
    </div>
  );
}
