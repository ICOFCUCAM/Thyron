import { lazyScreen, prefetchFor, useRoutePrefetch, type PrefetchTable } from '@thyron/ui';

// Route-level code splitting (M22): each screen's code is its own chunk, loaded on first use and
// fetched ahead when a link to it is hovered or focused (useScreenPrefetch), and at start-up for the
// address the application opens on (preloadCurrentScreen), in parallel with signing in.

export const AiControls = lazyScreen(() => import('../pages/AiControls.js'), 'AiControls');
export const Approvers = lazyScreen(() => import('../pages/Approvers.js'), 'Approvers');
export const Controls = lazyScreen(() => import('../pages/Controls.js'), 'Controls');
export const Countries = lazyScreen(() => import('../pages/Countries.js'), 'Countries');
export const EnvironmentPage = lazyScreen(() => import('../pages/Environment.js'), 'EnvironmentPage');
export const Operations = lazyScreen(() => import('../pages/Operations.js'), 'Operations');
export const Overview = lazyScreen(() => import('../pages/Overview.js'), 'Overview');
export const Finance = lazyScreen(() => import('../pages/Finance.js'), 'Finance');
export const IdentityProviders = lazyScreen(() => import('../pages/IdentityProviders.js'), 'IdentityProviders');
export const PriceCatalogue = lazyScreen(() => import('../pages/PriceCatalogue.js'), 'PriceCatalogue');
export const PriceCatalogueVersionPage = lazyScreen(() => import('../pages/PriceCatalogue.js'), 'PriceCatalogueVersionPage');
export const PartnerPage = lazyScreen(() => import('../pages/Partners.js'), 'PartnerPage');
export const Partners = lazyScreen(() => import('../pages/Partners.js'), 'Partners');
export const RegistrationPage = lazyScreen(() => import('../pages/Registrations.js'), 'RegistrationPage');
export const Registrations = lazyScreen(() => import('../pages/Registrations.js'), 'Registrations');
export const Renewals = lazyScreen(() => import('../pages/Renewals.js'), 'Renewals');
export const SupportArrangementPage = lazyScreen(() => import('../pages/SupportArrangements.js'), 'SupportArrangementPage');
export const SupportArrangements = lazyScreen(() => import('../pages/SupportArrangements.js'), 'SupportArrangements');
export const Registries = lazyScreen(() => import('../pages/Registries.js'), 'Registries');
export const ContractPage = lazyScreen(() => import('../pages/tenant/ContractLifecycle.js'), 'ContractPage');
export const TenantPage = lazyScreen(() => import('../pages/Tenants.js'), 'TenantPage');
export const Tenants = lazyScreen(() => import('../pages/Tenants.js'), 'Tenants');
export const Assurance = lazyScreen(() => import('../pages/Assurance.js'), 'Assurance');
export const Security = lazyScreen(() => import('../pages/Security.js'), 'Security');
export const Reliability = lazyScreen(() => import('../pages/Reliability.js'), 'Reliability');
export const StatusIncidentPage = lazyScreen(() => import('../pages/StatusPage.js'), 'StatusIncidentPage');
export const StatusPageAdmin = lazyScreen(() => import('../pages/StatusPage.js'), 'StatusPageAdmin');
export const Support = lazyScreen(() => import('../pages/Support.js'), 'Support');
export const SupportTicketPage = lazyScreen(() => import('../pages/Support.js'), 'SupportTicketPage');
export const Insights = lazyScreen(() => import('../pages/success/Insights.js'), 'Insights');
export const Invoicing = lazyScreen(() => import('../pages/success/Invoicing.js'), 'Invoicing');
export const TenantSuccessPage = lazyScreen(() => import('../pages/success/TenantSuccess.js'), 'TenantSuccessPage');

/** The screen of each route, for prefetching (the same paths as the routes of App.tsx). */
export const SCREEN_PREFETCH: PrefetchTable = [
  ['/', Overview.preload],
  ['/countries', Countries.preload],
  ['/environments/:environmentId', EnvironmentPage.preload],
  ['/registries', Registries.preload],
  ['/tenants', Tenants.preload],
  ['/tenants/:tenantId', TenantPage.preload],
  ['/tenants/:tenantId/contracts/:contractId', ContractPage.preload],
  ['/renewals', Renewals.preload],
  ['/approvers', Approvers.preload],
  ['/identity-providers', IdentityProviders.preload],
  ['/registrations', Registrations.preload],
  ['/registrations/:registrationId', RegistrationPage.preload],
  ['/partners', Partners.preload],
  ['/partners/:partnerId', PartnerPage.preload],
  ['/support-arrangements', SupportArrangements.preload],
  ['/support-arrangements/:arrangementId', SupportArrangementPage.preload],
  ['/finance', Finance.preload],
  ['/price-catalogue', PriceCatalogue.preload],
  ['/price-catalogue/:versionId', PriceCatalogueVersionPage.preload],
  ['/operations', Operations.preload],
  ['/controls', Controls.preload],
  ['/ai', AiControls.preload],
];

/** Prefetches the screen of a link when it is hovered or focused. */
export function useScreenPrefetch() { useRoutePrefetch(SCREEN_PREFETCH); }

/** Starts loading the screen of the address the application opened on. */
export function preloadCurrentScreen(location: Pick<Location, 'pathname' | 'origin'> = window.location): void {
  prefetchFor(SCREEN_PREFETCH, location.pathname, location.origin)?.().catch(() => undefined);
}
