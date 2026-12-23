import { AppShell, Badge, NotificationCenter, Select, SignOutButton, Wordmark, useAuth, useI18n, type NavItem, type Notice } from '@thyron/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { autonym } from '../i18n/locale.js';
import type { StaffRole } from './access.js';
import { useSession } from './session.js';

export interface NavEntry { href: string; labelKey: string; match: RegExp }

/** Navigation by staff role: each role sees the screens its operations allow (x-thyron-roles of the contract). */
export function navigationFor(role: StaffRole): NavEntry[] {
  const overview = { href: '/', labelKey: 'ga.nav.overview', match: /^\/$/ };
  const countries = { href: '/countries', labelKey: 'ga.nav.countries', match: /^\/(countries|environments)/ };
  const registries = { href: '/registries', labelKey: 'ga.nav.registries', match: /^\/registries/ };
  const tenants = { href: '/tenants', labelKey: 'ga.nav.tenants', match: /^\/tenants/ };
  const registrations = { href: '/registrations', labelKey: 'ga.nav.registrations', match: /^\/registrations/ };
  const partners = { href: '/partners', labelKey: 'ga.nav.partners', match: /^\/(partners|support-arrangements)/ };
  const finance = { href: '/finance', labelKey: 'ga.nav.finance', match: /^\/finance/ };
  const catalogue = { href: '/price-catalogue', labelKey: 'ga.nav.priceCatalogue', match: /^\/price-catalogue/ };
  const renewals = { href: '/renewals', labelKey: 'ga.nav.renewals', match: /^\/renewals/ };
  const approvers = { href: '/approvers', labelKey: 'ga.nav.approvers', match: /^\/approvers/ };
  const operations = { href: '/operations', labelKey: 'ga.nav.operations', match: /^\/operations/ };
  const controls = { href: '/controls', labelKey: 'ga.nav.controls', match: /^\/controls/ };
  switch (role) {
    case 'platform_super_admin': return [overview, countries, registries, tenants, partners, approvers, operations, controls];
    case 'platform_operator': return [overview, countries, registries, tenants, partners, operations, controls];
    case 'national_admin': return [overview, countries, partners];
    case 'commercial_admin': return [overview, tenants, finance, catalogue, registrations, renewals, approvers, partners];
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

export function Shell({ role, language, onLanguage, children }: ShellProps) {
  const { t, locale } = useI18n();
  const { state } = useAuth();
  const location = useLocation();
  const [announcement, setAnnouncement] = useState('');
  useRouteFocus(setAnnouncement);

  const nav: NavItem[] = navigationFor(role).map((n) => ({ href: n.href, label: t(n.labelKey), current: n.match.test(location.pathname) }));
  const languageOptions = locale.languages.map((l) => ({ value: l.code, label: l.beta ? t('ga.language.beta', { name: autonym(l.code, l.name) }) : autonym(l.code, l.name) }));

  return (
    <AppShell
      brand={<span className="ga-brand"><Wordmark /> <span className="ga-brand__product">{t('ga.brand.console')}</span></span>}
      navigation={nav}
      navigationLabel={t('ga.nav.label')}
      actions={
        <div className="ga-header-actions">
          <StaffNotifications />
          <Select id="ga-language" label={t('ga.language.label')} value={language} options={languageOptions} onChange={(e) => onLanguage(e.target.value)} />
          <span className="ga-user">
            <span className="ga-user__name">{state.user?.name ?? state.user?.subject}</span>
            <Badge tone="info">{t(`ga.role.${role}`)}</Badge>
          </span>
          <SignOutButton />
        </div>
      }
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
