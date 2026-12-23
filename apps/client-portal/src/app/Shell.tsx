import { AppShell, Select, SignOutButton, TableReflowProvider, useI18n, type NavItem } from '@thyron/ui';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { OperationId } from '../generated/operation-rules.js';
import { NavigationCount } from './components.js';
import { useLocaleControl } from './LocaleRoot.js';
import { INTEL_OPS } from '../screens/intelligence/common.js';
import { useSession } from './session.js';

interface Section { href: string; key: string; op: OperationId | readonly OperationId[]; match: (path: string) => boolean }

/** The main sections, each shown when the member may read what it shows (the API still decides on each call). */
export const SECTIONS: readonly Section[] = [
  { href: '/', key: 'app.nav.dashboard', op: 'getMe', match: (p) => p === '/' },
  { href: '/content', key: 'app.nav.editorial', op: 'listContent', match: (p) => p.startsWith('/content') },
  { href: '/publishing', key: 'app.nav.publishing', op: 'listPublishingJobs', match: (p) => p.startsWith('/publishing') },
  { href: '/accounts', key: 'app.nav.accounts', op: 'listAccounts', match: (p) => p.startsWith('/accounts') },
  { href: '/analytics', key: 'app.nav.analytics', op: 'getAnalyticsOverview', match: (p) => p.startsWith('/analytics') },
  { href: '/incidents', key: 'app.nav.incidents', op: 'listIncidents', match: (p) => p.startsWith('/incidents') },
  { href: '/intelligence', key: 'app.nav.intelligence', op: INTEL_OPS, match: (p) => p.startsWith('/intelligence') },
  { href: '/compliance', key: 'app.nav.compliance', op: 'listComplianceCases', match: (p) => p.startsWith('/compliance') },
  { href: '/settings', key: 'app.nav.settings', op: 'getMe', match: (p) => p.startsWith('/settings') },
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

function WorkspaceSwitcher() {
  const { t } = useI18n();
  const { workspaces, workspaceId, switchWorkspace } = useSession();
  if (workspaces.length < 2) return null;
  return (
    <Select
      className="cp-switcher"
      label={t('app.shell.workspace')}
      value={workspaceId ?? ''}
      onChange={(e) => switchWorkspace(e.target.value)}
      options={workspaces.map((w) => ({ value: w.id, label: w.name, disabled: w.status !== 'active' }))}
    />
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const { me, can, workspace } = useSession();
  const location = useLocation();
  const onClick = useInternalLinks();
  const [navigations, setNavigations] = useState(0);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    setNavigations((n) => n + 1);
  }, [location.pathname]);

  const nav: NavItem[] = SECTIONS.filter((s) => (typeof s.op === 'string' ? can(s.op) : s.op.some((op) => can(op)))).map((s) => ({ href: s.href, label: t(s.key), current: s.match(location.pathname) }));
  return (
    <div className="cp-root" onClick={onClick}>
      <AppShell
        navigation={nav}
        navigationLabel={t('app.shell.navigation')}
        actions={
          <div className="cp-shell-actions">
            <WorkspaceSwitcher />
            <LanguageSwitcher />
            <span className="cp-user">
              <span className="cp-user__name">{me.user.display_name}</span>
              {workspace && <span className="cp-user__workspace">{workspace.name}</span>}
            </span>
            <SignOutButton size="small" />
          </div>
        }
      >
        {/* On a phone, tables become cards (mobile access). */}
        <TableReflowProvider value="cards">
          <NavigationCount.Provider value={navigations}>{children}</NavigationCount.Provider>
        </TableReflowProvider>
      </AppShell>
    </div>
  );
}
