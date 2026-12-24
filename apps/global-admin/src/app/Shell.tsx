import { AppShell, NotificationCenter, useAuth, useI18n, type NavItem, type NavSection, type Notice, type ShellIconName } from '@thyron/ui';
import { createPreferenceStore } from '@thyron/web-core';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { autonym } from '../i18n/locale.js';
import type { StaffRole } from './access.js';
import { useSession } from './session.js';

export type NavGroup = 'platform' | 'customers' | 'commercial' | 'operations';
export interface NavEntry { href: string; labelKey: string; match: RegExp; icon: ShellIconName; shortcut: string; group: NavGroup }

/** Navigation by staff role: each role sees the screens its operations allow (x-thyron-roles of the contract). */
export function navigationFor(role: StaffRole): NavEntry[] {
  const overview: NavEntry = { href: '/', labelKey: 'ga.nav.overview', match: /^\/$/, icon: 'dashboard', shortcut: 'o', group: 'platform' };
  const countries: NavEntry = { href: '/countries', labelKey: 'ga.nav.countries', match: /^\/(countries|environments)/, icon: 'countries', shortcut: 'c', group: 'platform' };
  const registries: NavEntry = { href: '/registries', labelKey: 'ga.nav.registries', match: /^\/registries/, icon: 'registries', shortcut: 'r', group: 'platform' };
  const tenants: NavEntry = { href: '/tenants', labelKey: 'ga.nav.tenants', match: /^\/tenants/, icon: 'tenants', shortcut: 't', group: 'customers' };
  const registrations: NavEntry = { href: '/registrations', labelKey: 'ga.nav.registrations', match: /^\/registrations/, icon: 'registrations', shortcut: 'e', group: 'commercial' };
  const partners: NavEntry = { href: '/partners', labelKey: 'ga.nav.partners', match: /^\/(partners|support-arrangements)/, icon: 'partners', shortcut: 'p', group: 'customers' };
  const finance: NavEntry = { href: '/finance', labelKey: 'ga.nav.finance', match: /^\/finance/, icon: 'finance', shortcut: 'f', group: 'commercial' };
  const catalogue: NavEntry = { href: '/price-catalogue', labelKey: 'ga.nav.priceCatalogue', match: /^\/price-catalogue/, icon: 'priceCatalogue', shortcut: 'l', group: 'commercial' };
  const renewals: NavEntry = { href: '/renewals', labelKey: 'ga.nav.renewals', match: /^\/renewals/, icon: 'renewals', shortcut: 'w', group: 'commercial' };
  const approvers: NavEntry = { href: '/approvers', labelKey: 'ga.nav.approvers', match: /^\/approvers/, icon: 'approvers', shortcut: 'a', group: 'customers' };
  const identityProviders: NavEntry = { href: '/identity-providers', labelKey: 'ga.nav.identityProviders', match: /^\/identity-providers/, icon: 'approvers', shortcut: 'i', group: 'customers' };
  const operations: NavEntry = { href: '/operations', labelKey: 'ga.nav.operations', match: /^\/operations/, icon: 'operations', shortcut: 'h', group: 'operations' };
  const controls: NavEntry = { href: '/controls', labelKey: 'ga.nav.controls', match: /^\/controls/, icon: 'controls', shortcut: 'k', group: 'operations' };
  const success: NavEntry = { href: '/success', labelKey: 'ga.nav.success', match: /^\/success/, icon: 'analytics', shortcut: 's', group: 'commercial' };
  const invoicing: NavEntry = { href: '/invoicing', labelKey: 'ga.nav.invoicing', match: /^\/invoicing/, icon: 'countries', shortcut: 'n', group: 'commercial' };
  const ai: NavEntry = { href: '/ai', labelKey: 'ga.nav.ai', match: /^\/ai(\/|$)/, icon: 'ai', shortcut: 'i', group: 'operations' };
  // M22: control evidence (ISO/IEC 27001, SOC 2) and vulnerability disclosure.
  const assurance: NavEntry = { href: '/assurance', labelKey: 'ga.nav.assurance', match: /^\/assurance/, icon: 'compliance', shortcut: 'v', group: 'operations' };
  const security: NavEntry = { href: '/security', labelKey: 'ga.nav.security', match: /^\/security/, icon: 'incidents', shortcut: 'y', group: 'operations' };
  // M22: reliability, support tickets and the status page.
  const reliability: NavEntry = { href: '/reliability', labelKey: 'ga.nav.reliability', match: /^\/reliability/, icon: 'analytics', shortcut: 'j', group: 'operations' };
  const support: NavEntry = { href: '/support', labelKey: 'ga.nav.supportTickets', match: /^\/support(\/|$)/, icon: 'inbox', shortcut: 'u', group: 'operations' };
  const statusPage: NavEntry = { href: '/status-page', labelKey: 'ga.nav.statusPage', match: /^\/status-page/, icon: 'incidents', shortcut: 'b', group: 'operations' };
  switch (role) {
    case 'platform_super_admin': return [overview, countries, registries, tenants, partners, approvers, identityProviders, operations, controls, ai, assurance, security, reliability, support, statusPage];
    case 'platform_operator': return [overview, countries, registries, tenants, partners, identityProviders, operations, controls, ai, assurance, security, reliability, support, statusPage];
    case 'national_admin': return [overview, countries, partners];
    case 'commercial_admin': return [overview, tenants, finance, catalogue, registrations, renewals, success, invoicing, approvers, partners];
  }
}

/**
 * Moves focus to the new page's heading after a route change and announces
 * it, so keyboard and screen-reader users know the page changed.
 */
function useRouteFocus(announce: (text: string) => void) {
  const location = useLocation();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    let tries = 0;
    const tick = () => {
      const h = document.querySelector<HTMLElement>('[data-page-title]');
      if (h) { h.focus(); announce(h.textContent ?? ''); return; }
      if (tries++ < 20) setTimeout(tick, 50);
    };
    tick();
  }, [location.pathname, announce]);
}

/** Where a staff notice leads: dead letters and access grants are on the operations screen. */
export function staffNoticeHref(n: Notice): string | null {
  if (n.subject_type === 'dead_letter' || n.subject_type === 'staff_access_grant') return '/operations';
  return null;
}

function StaffNotifications() {
  const { api } = useSession();
  const navigate = useNavigate();
  return (
    <NotificationCenter
      source={{
        list: async (unread, signal) => (await api.page('/global/notifications', { query: { limit: 30, ...(unread ? { unread: true } : {}) }, ...(signal ? { signal } : {}) })).items,
        summary: (signal) => api.get('/global/notifications/summary', signal ? { signal } : {}),
        markRead: (id) => api.post('/global/notifications/{notificationId}/read', { path: { notificationId: id } }),
        markAllRead: () => api.post('/global/notifications/read-all'),
      }}
      hrefFor={staffNoticeHref} onNavigate={(href) => { void navigate(href); }} />
  );
}

export interface ShellProps {
  role: StaffRole;
  language: string;
  onLanguage: (code: string) => void;
  children: ReactNode;
}

const GROUPS: readonly NavGroup[] = ['platform', 'customers', 'commercial', 'operations'];

/** The role's navigation in the side navigation's groups (platform, customers, commercial, operations). */
export function sectionsFor(role: StaffRole, t: (key: string) => string, pathname: string): NavSection[] {
  const entries = navigationFor(role);
  return GROUPS.map((g) => ({
    id: g, label: t(`ga.nav.group.${g}`),
    items: entries.filter((n) => n.group === g).map((n): NavItem => ({ href: n.href, label: t(n.labelKey), current: n.match.test(pathname), icon: n.icon, shortcut: n.shortcut })),
  })).filter((g) => g.items.length > 0);
}

export function Shell({ role, language, onLanguage, children }: ShellProps) {
  const { t, locale } = useI18n();
  const { state } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [announcement, setAnnouncement] = useState('');
  useRouteFocus(setAnnouncement);
  const subject = state.user?.subject ?? null;
  const preferences = useMemo(() => createPreferenceStore({ app: 'global-admin', subject }), [subject]);

  const sections = sectionsFor(role, t, location.pathname);
  const languages = locale.languages.length < 2 ? undefined : {
    value: language, label: t('ga.language.label'), onChange: onLanguage,
    options: locale.languages.map((l) => ({ value: l.code, lang: l.code, dir: l.direction, label: l.beta ? t('ga.language.beta', { name: autonym(l.code, l.name) }) : autonym(l.code, l.name) })),
  };

  return (
    <AppShell
      product={t('ga.brand.console')}
      sections={sections}
      navigationLabel={t('ga.nav.label')}
      notifications={<StaffNotifications />}
      user={{ name: state.user?.name ?? state.user?.subject ?? '', role: t(`ga.role.${role}`) }}
      languages={languages}
      preferences={preferences}
      onNavigate={(href) => { void navigate(href); }}
      footer={<p className="ga-footer">{t('ga.footer.timeZone', { zone: locale.timeZone })} · {t('ga.footer.internal')}</p>}
    >
      <div className="ga-staff-banner" role="note" aria-label={t('ga.banner.label')}>
        <strong>{t('ga.banner.title')}</strong> {t('ga.banner.body')}
      </div>
      <div className="ga-live" role="status" aria-live="polite">{announcement ? t('ga.route.announce', { title: announcement }) : ''}</div>
      {children}
    </AppShell>
  );
}
