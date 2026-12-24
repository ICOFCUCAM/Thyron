import {
  AppShell, NotificationCenter, type PaletteRecords, Select, TableReflowProvider, useAuth, useI18n, WorkspaceSwitcher, type NavItem, type NavSection, type Notice, type PaletteCommand, type ShellIconName,
} from '@thyron/ui';
import { createPreferenceStore } from '@thyron/web-core';
import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { OperationId } from '../generated/operation-rules.js';
import { NavigationCount } from './components.js';
import { hitHref } from '../screens/Search.js';
import { SandboxBanner } from '../screens/success/Sandbox.js';
import { useLocaleControl } from './LocaleRoot.js';
import { INTEL_OPS, INTEL_PARTS, oversightRole } from '../screens/intelligence/common.js';
import { useSession } from './session.js';

interface Section { href: string; key: string; op: OperationId | readonly OperationId[]; match: (path: string) => boolean; icon: ShellIconName; shortcut: string; group: string }

/** The main sections, each shown when the member may read what it shows (the API still decides on each call). */
export const SECTIONS: readonly Section[] = [
  { href: '/', key: 'app.nav.dashboard', op: 'getMe', match: (p) => p === '/', icon: 'dashboard', shortcut: 'd', group: 'home' },
  { href: '/search', key: 'app.nav.search', op: 'search', match: (p) => p.startsWith('/search'), icon: 'search', shortcut: 'f', group: 'home' },
  { href: '/content', key: 'app.nav.editorial', op: 'listContent', match: (p) => p.startsWith('/content'), icon: 'content', shortcut: 'e', group: 'communications' },
  { href: '/approvals', key: 'app.nav.approvals', op: 'listPendingApprovals', match: (p) => p.startsWith('/approvals'), icon: 'approvals', shortcut: 'v', group: 'communications' },
  { href: '/templates', key: 'app.nav.templates', op: 'listContentTemplates', match: (p) => p.startsWith('/templates'), icon: 'templates', shortcut: 'l', group: 'communications' },
  { href: '/media', key: 'app.nav.media', op: 'listMedia', match: (p) => p.startsWith('/media'), icon: 'media', shortcut: 'm', group: 'communications' },
  { href: '/publishing', key: 'app.nav.publishing', op: 'listPublishingJobs', match: (p) => p.startsWith('/publishing'), icon: 'publishing', shortcut: 'p', group: 'communications' },
  { href: '/accounts', key: 'app.nav.accounts', op: 'listAccounts', match: (p) => p.startsWith('/accounts'), icon: 'accounts', shortcut: 'a', group: 'communications' },
  { href: '/inbox', key: 'app.nav.inbox', op: 'listInbox', match: (p) => p.startsWith('/inbox'), icon: 'inbox', shortcut: 'x', group: 'communications' },
  { href: '/analytics', key: 'app.nav.analytics', op: 'getAnalyticsOverview', match: (p) => p.startsWith('/analytics'), icon: 'analytics', shortcut: 'n', group: 'communications' },
  { href: '/incidents', key: 'app.nav.incidents', op: 'listIncidents', match: (p) => p.startsWith('/incidents'), icon: 'incidents', shortcut: 'i', group: 'protection' },
  { href: '/intelligence', key: 'app.nav.intelligence', op: INTEL_OPS, match: (p) => p.startsWith('/intelligence'), icon: 'intelligence', shortcut: 't', group: 'protection' },
  { href: '/compliance', key: 'app.nav.compliance', op: 'listComplianceCases', match: (p) => p.startsWith('/compliance'), icon: 'compliance', shortcut: 'c', group: 'protection' },
  { href: '/ai', key: 'app.nav.ai', op: 'getAiStatus', match: (p) => p === '/ai', icon: 'ai', shortcut: 'g', group: 'account' },
  { href: '/guest', key: 'app.nav.guest', op: 'listGuestCases', match: (p) => p.startsWith('/guest'), icon: 'compliance', shortcut: 'u', group: 'protection' },
  { href: '/trust', key: 'app.nav.trust', op: 'getSecurityOverview', match: (p) => p.startsWith('/trust'), icon: 'controls', shortcut: 'r', group: 'account' },
  { href: '/support', key: 'app.nav.support', op: 'listSupportTickets', match: (p) => p.startsWith('/support'), icon: 'people', shortcut: 'h', group: 'account' },
  { href: '/onboarding', key: 'app.nav.onboarding', op: 'getOnboarding', match: (p) => p.startsWith('/onboarding'), icon: 'registrations', shortcut: 'o', group: 'account' },
  { href: '/commercial', key: 'app.nav.commercial', op: ['listMyPilots', 'getBusinessReview', 'listBillingInvoices'], match: (p) => p.startsWith('/commercial'), icon: 'finance', shortcut: 'b', group: 'account' },
  { href: '/academy', key: 'app.nav.academy', op: 'listAcademyCourses', match: (p) => p.startsWith('/academy'), icon: 'licence', shortcut: 'y', group: 'account' },
  { href: '/sandbox', key: 'app.nav.sandbox', op: 'getSandbox', match: (p) => p.startsWith('/sandbox'), icon: 'structure', shortcut: 'k', group: 'account' },
  { href: '/settings', key: 'app.nav.settings', op: 'getMe', match: (p) => p.startsWith('/settings'), icon: 'settings', shortcut: 's', group: 'account' },
];

/** The groups of the side navigation, in order; a group without a label key has no heading. */
const GROUPS: readonly { id: string; labelKey?: string }[] = [
  { id: 'home' }, { id: 'communications', labelKey: 'app.nav.group.communications' }, { id: 'protection', labelKey: 'app.nav.group.protection' }, { id: 'account', labelKey: 'app.nav.group.account' },
];

/** Same-origin links of the shell (the design system renders plain anchors) go through the router: a reload would end the in-memory session. */
function useInternalLinks() {
  const navigate = useNavigate();
  return (e: MouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element).closest?.('a');
    if (!a || a.target || a.hasAttribute('download')) return;
    const href = a.getAttribute('href');
    if (!href || !href.startsWith('/') || href.startsWith('//')) return;
    e.preventDefault();
    navigate(href);
  };
}

export function LanguageSwitcher() {
  const { t } = useI18n();
  const { locale, setLanguage } = useLocaleControl();
  if (locale.languages.length < 2) return null;
  return (
    <Select
      className="cp-switcher"
      label={t('app.shell.language')}
      value={locale.language}
      onChange={(e) => setLanguage(e.target.value)}
      options={locale.languages.map((l) => ({ value: l.code, label: l.beta ? t('app.shell.languageBeta', { name: l.name }) : l.name }))}
    />
  );
}

/** Where a notice leads in this application (the API names the subject; links stay inside the portal). */
export function noticeHref(n: Notice): string | null {
  const p = (n.params ?? {}) as Record<string, unknown>;
  switch (n.subject_type) {
    case 'publishing_job': return '/publishing';
    case 'content_asset': return `/content/${typeof p.asset_id === 'string' ? p.asset_id : n.subject_id}`;
    case 'incident': return n.subject_id ? `/incidents/${n.subject_id}` : '/incidents';
    case 'staff_access_grant': return '/compliance?tab=staff-access';
    case 'tenant': return '/settings';
    default: return null;
  }
}

function Notifications() {
  const { api } = useSession();
  const navigate = useNavigate();
  return (
    <NotificationCenter
      source={{
        list: async (unread, signal) => (await api.page('/notifications', { query: { limit: 30, ...(unread ? { unread: true } : {}) }, ...(signal ? { signal } : {}) })).items,
        summary: (signal) => api.get('/notifications/summary', signal ? { signal } : {}),
        markRead: (id) => api.post('/notifications/{notificationId}/read', { path: { notificationId: id } }),
        markAllRead: () => api.post('/notifications/read-all'),
      }}
      hrefFor={noticeHref} onNavigate={(href) => { void navigate(href); }} />
  );
}

function Workspaces() {
  const { t } = useI18n();
  const { workspaces, workspaceId, switchWorkspace, me } = useSession();
  if (workspaces.length < 2) return null;
  return (
    <WorkspaceSwitcher
      label={t('app.shell.workspace')}
      value={workspaceId ?? ''}
      onChange={switchWorkspace}
      description={t(`app.tenantType.${me.tenant_type}`)}
      options={workspaces.map((w) => ({ value: w.id, label: w.name, disabled: w.status !== 'active' }))}
    />
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { t, translator } = useI18n();
  const { me, can, workspace } = useSession();
  const { state } = useAuth();
  const { locale, setLanguage } = useLocaleControl();
  const location = useLocation();
  const navigate = useNavigate();
  const onClick = useInternalLinks();
  const [navigations, setNavigations] = useState(0);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    setNavigations((n) => n + 1);
  }, [location.pathname]);

  const subject = state.user?.subject ?? null;
  const preferences = useMemo(() => createPreferenceStore({ app: 'client-portal', subject }), [subject]);
  const allowed = SECTIONS.filter((s) => (typeof s.op === 'string' ? can(s.op) : s.op.some((op) => can(op))));
  const item = (s: Section): NavItem => ({ href: s.href, label: t(s.key), current: s.match(location.pathname), icon: s.icon, shortcut: s.shortcut });
  const sections: NavSection[] = GROUPS.map((g) => ({ id: g.id, ...(g.labelKey ? { label: t(g.labelKey) } : {}), items: allowed.filter((s) => s.group === g.id).map(item) }))
    .filter((g) => g.items.length > 0);
  // The palette also reaches the intelligence workspace's parts and the new-draft page, each only where the member may open it.
  const intelligence = t('app.nav.intelligence');
  const commands: PaletteCommand[] = [
    ...INTEL_PARTS.filter((p) => can(p.op) && (p.href !== '/intelligence/oversight' || oversightRole(me.roles)))
      .map((p): PaletteCommand => ({ id: p.href, group: 'page', label: t(p.key), href: p.href, hint: intelligence, icon: 'intelligence' })),
    ...(can('listCampaigns') ? [{ id: 'campaigns', group: 'page' as const, label: t('app.campaigns.title'), href: '/publishing/campaigns', hint: t('app.nav.publishing'), icon: 'publishing' as const }] : []),
    ...(can('createContent') ? [{ id: 'new-draft', group: 'action' as const, label: t('app.editorial.createDraft'), href: '/content/new', icon: 'content' as const }] : []),
  ];
  // Records in the palette (M21): the API's search, only for members who may search, only what they may read.
  const { api } = useSession();
  const records = useMemo<PaletteRecords | undefined>(() => (can('search') ? async (query, signal) => {
    const hits = await api.get('/search', { query: { q: query, limit: 8 }, signal });
    return hits.map((h) => ({ id: `record:${h.kind}:${h.id}`, group: 'record' as const, label: h.title, href: hitHref(h), hint: t(`app.search.kinds.${h.kind}`) }));
  } : undefined), [api, can, t]);
  const role = me.roles.map((r) => (translator.has(`app.role.${r}`) ? t(`app.role.${r}`) : r))[0];
  const languages = locale.languages.length < 2 ? undefined : {
    value: locale.language, label: t('app.shell.language'), onChange: setLanguage,
    options: locale.languages.map((l) => ({ value: l.code, lang: l.code, dir: l.direction, label: l.beta ? t('app.shell.languageBeta', { name: l.name }) : l.name })),
  };

  return (
    <div className="cp-root" onClick={onClick}>
      <AppShell
        sections={sections}
        navigationLabel={t('app.shell.navigation')}
        workspace={<Workspaces />}
        notifications={<Notifications />}
        user={{ name: me.user.display_name, ...(role ? { role } : {}), ...(workspace ? { detail: workspace.name } : {}) }}
        languages={languages}
        preferences={preferences}
        commands={commands}
        {...(records ? { records } : {})}
        onNavigate={(href) => { void navigate(href); }}
      >
        {/* On a phone, tables become cards (mobile access). */}
        <TableReflowProvider value="cards">
          <NavigationCount.Provider value={navigations}><SandboxBanner />{children}</NavigationCount.Provider>
        </TableReflowProvider>
      </AppShell>
    </div>
  );
}
