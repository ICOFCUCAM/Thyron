import { lazyScreen, prefetchFor, useRoutePrefetch, type PrefetchTable } from '@thyron/ui';

// Route-level code splitting (M22): each screen's code is its own chunk, loaded on first use and
// fetched ahead when a link to it is hovered or focused (useScreenPrefetch), and at start-up for the
// address the application opens on (preloadCurrentScreen), in parallel with signing in.

export const AccountDetailPage = lazyScreen(() => import('../pages/AccountDetail.js'), 'AccountDetailPage');
export const AccountsPage = lazyScreen(() => import('../pages/Accounts.js'), 'AccountsPage');
export const AnalyticsPage = lazyScreen(() => import('../pages/Analytics.js'), 'AnalyticsPage');
export const CalendarPage = lazyScreen(() => import('../pages/Calendar.js'), 'CalendarPage');
export const ConnectCallbackPage = lazyScreen(() => import('../pages/ConnectCallback.js'), 'ConnectCallbackPage');
export const DashboardPage = lazyScreen(() => import('../pages/Dashboard.js'), 'DashboardPage');
export const JobDetailPage = lazyScreen(() => import('../pages/JobDetail.js'), 'JobDetailPage');
export const LicencePage = lazyScreen(() => import('../pages/Licence.js'), 'LicencePage');
export const NotificationsPage = lazyScreen(() => import('../pages/Notifications.js'), 'NotificationsPage');
export const PeoplePage = lazyScreen(() => import('../pages/People.js'), 'PeoplePage');
export const StructurePage = lazyScreen(() => import('../pages/Structure.js'), 'StructurePage');

/** The screen of each route, for prefetching (the same paths as the routes of App.tsx). */
export const SCREEN_PREFETCH: PrefetchTable = [
  ['/', DashboardPage.preload],
  ['/structure', StructurePage.preload],
  ['/people', PeoplePage.preload],
  ['/accounts', AccountsPage.preload],
  ['/accounts/connect/callback', ConnectCallbackPage.preload],
  ['/accounts/:workspaceId/:accountId', AccountDetailPage.preload],
  ['/calendar', CalendarPage.preload],
  ['/calendar/jobs/:workspaceId/:jobId', JobDetailPage.preload],
  ['/analytics', AnalyticsPage.preload],
  ['/licence', LicencePage.preload],
  ['/notifications', NotificationsPage.preload],
];

/** Prefetches the screen of a link when it is hovered or focused. */
export function useScreenPrefetch() { useRoutePrefetch(SCREEN_PREFETCH); }

/** Starts loading the screen of the address the application opened on. */
export function preloadCurrentScreen(location: Pick<Location, 'pathname' | 'origin'> = window.location): void {
  prefetchFor(SCREEN_PREFETCH, location.pathname, location.origin)?.().catch(() => undefined);
}
