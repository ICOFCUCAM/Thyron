import { lazyScreen, prefetchFor, useRoutePrefetch, type PrefetchTable } from '@thyron/ui';

// Route-level code splitting (M22): each screen's code is its own chunk, loaded on first use and
// fetched ahead when a link to it is hovered or focused (useScreenPrefetch), and at start-up for the
// address the application opens on (preloadCurrentScreen), in parallel with signing in.

export const AiControlsScreen = lazyScreen(() => import('../screens/AiControls.js'), 'AiControlsScreen');
export const AccountConnectCallback = lazyScreen(() => import('../screens/Accounts.js'), 'AccountConnectCallback');
export const AccountsScreen = lazyScreen(() => import('../screens/Accounts.js'), 'AccountsScreen');
export const InvitationScreen = lazyScreen(() => import('../screens/Invitation.js'), 'InvitationScreen');
export const AnalyticsScreen = lazyScreen(() => import('../screens/Analytics.js'), 'AnalyticsScreen');
export const ComplianceScreen = lazyScreen(() => import('../screens/Compliance.js'), 'ComplianceScreen');
export const ContentCreateScreen = lazyScreen(() => import('../screens/ContentCreate.js'), 'ContentCreateScreen');
export const ContentDetailScreen = lazyScreen(() => import('../screens/ContentDetail.js'), 'ContentDetailScreen');
export const ContentListScreen = lazyScreen(() => import('../screens/ContentList.js'), 'ContentListScreen');
export const DashboardScreen = lazyScreen(() => import('../screens/Dashboard.js'), 'DashboardScreen');
export const WallboardScreen = lazyScreen(() => import('../screens/Dashboard.js'), 'WallboardScreen');
export const IncidentDetailScreen = lazyScreen(() => import('../screens/Incidents.js'), 'IncidentDetailScreen');
export const IncidentsScreen = lazyScreen(() => import('../screens/Incidents.js'), 'IncidentsScreen');
export const AlertsScreen = lazyScreen(() => import('../screens/intelligence/Alerts.js'), 'AlertsScreen');
export const AuthorisationsScreen = lazyScreen(() => import('../screens/intelligence/Authorisations.js'), 'AuthorisationsScreen');
export const CaseDetailScreen = lazyScreen(() => import('../screens/intelligence/Cases.js'), 'CaseDetailScreen');
export const CasesScreen = lazyScreen(() => import('../screens/intelligence/Cases.js'), 'CasesScreen');
export const CollectionTasksScreen = lazyScreen(() => import('../screens/intelligence/CollectionTasks.js'), 'CollectionTasksScreen');
export const IntelligenceHomeScreen = lazyScreen(() => import('../screens/intelligence/Home.js'), 'IntelligenceHomeScreen');
export const ObservationsScreen = lazyScreen(() => import('../screens/intelligence/Observations.js'), 'ObservationsScreen');
export const OversightScreen = lazyScreen(() => import('../screens/intelligence/Oversight.js'), 'OversightScreen');
export const SourcesScreen = lazyScreen(() => import('../screens/intelligence/Sources.js'), 'SourcesScreen');
export const IndicatorDetailScreen = lazyScreen(() => import('../screens/intelligence/Threats.js'), 'IndicatorDetailScreen');
export const ThreatBoardScreen = lazyScreen(() => import('../screens/intelligence/Threats.js'), 'ThreatBoardScreen');
export const FeaturesScreen = lazyScreen(() => import('../screens/intelligence/Features.js'), 'FeaturesScreen');
export const NarrativeDetailScreen = lazyScreen(() => import('../screens/intelligence/Narratives.js'), 'NarrativeDetailScreen');
export const NarrativesScreen = lazyScreen(() => import('../screens/intelligence/Narratives.js'), 'NarrativesScreen');
export const OnCallScreen = lazyScreen(() => import('../screens/intelligence/OnCall.js'), 'OnCallScreen');
export const WatchlistsScreen = lazyScreen(() => import('../screens/intelligence/Watchlists.js'), 'WatchlistsScreen');
export const SearchScreen = lazyScreen(() => import('../screens/Search.js'), 'SearchScreen');
export const PublishingScreen = lazyScreen(() => import('../screens/Publishing.js'), 'PublishingScreen');
export const ApprovalsScreen = lazyScreen(() => import('../screens/Approvals.js'), 'ApprovalsScreen');
export const CampaignDetailScreen = lazyScreen(() => import('../screens/Campaigns.js'), 'CampaignDetailScreen');
export const CampaignsScreen = lazyScreen(() => import('../screens/Campaigns.js'), 'CampaignsScreen');
export const InboxScreen = lazyScreen(() => import('../screens/Inbox.js'), 'InboxScreen');
export const MediaLibraryScreen = lazyScreen(() => import('../screens/MediaLibrary.js'), 'MediaLibraryScreen');
export const TemplatesScreen = lazyScreen(() => import('../screens/Templates.js'), 'TemplatesScreen');
export const SettingsScreen = lazyScreen(() => import('../screens/Settings.js'), 'SettingsScreen');
export const GuestCaseScreen = lazyScreen(() => import('../screens/integrations/Guest.js'), 'GuestCaseScreen');
export const GuestCasesScreen = lazyScreen(() => import('../screens/integrations/Guest.js'), 'GuestCasesScreen');
export const IntegrationsScreen = lazyScreen(() => import('../screens/integrations/Integrations.js'), 'IntegrationsScreen');
export const PersonalAlertsScreen = lazyScreen(() => import('../screens/integrations/Personal.js'), 'PersonalAlertsScreen');
export const SharedBriefingPage = lazyScreen(() => import('../screens/integrations/SharedBriefing.js'), 'SharedBriefingPage');
export const TrustCentreScreen = lazyScreen(() => import('../screens/trust/TrustCentre.js'), 'TrustCentreScreen');
export const SupportScreen = lazyScreen(() => import('../screens/Support.js'), 'SupportScreen');
export const SupportTicketScreen = lazyScreen(() => import('../screens/Support.js'), 'SupportTicketScreen');
export const AcademyScreen = lazyScreen(() => import('../screens/success/Academy.js'), 'AcademyScreen');
export const CourseScreen = lazyScreen(() => import('../screens/success/Academy.js'), 'CourseScreen');
export const VerifyCertificatePage = lazyScreen(() => import('../screens/success/Academy.js'), 'VerifyCertificatePage');
export const CommercialScreen = lazyScreen(() => import('../screens/success/Commercial.js'), 'CommercialScreen');
export const OnboardingScreen = lazyScreen(() => import('../screens/success/Onboarding.js'), 'OnboardingScreen');
export const SandboxScreen = lazyScreen(() => import('../screens/success/Sandbox.js'), 'SandboxScreen');

/** The screen of each route, for prefetching (the same paths as the routes of App.tsx). */
export const SCREEN_PREFETCH: PrefetchTable = [
  ['/', DashboardScreen.preload],
  ['/wallboard', WallboardScreen.preload],
  ['/content', ContentListScreen.preload],
  ['/content/new', ContentCreateScreen.preload],
  ['/content/:contentId', ContentDetailScreen.preload],
  ['/publishing', PublishingScreen.preload],
  ['/publishing/campaigns', CampaignsScreen.preload],
  ['/publishing/campaigns/:campaignId', CampaignDetailScreen.preload],
  ['/approvals', ApprovalsScreen.preload],
  ['/templates', TemplatesScreen.preload],
  ['/media', MediaLibraryScreen.preload],
  ['/inbox', InboxScreen.preload],
  ['/accounts', AccountsScreen.preload],
  ['/accounts/connect/callback', AccountConnectCallback.preload],
  ['/analytics', AnalyticsScreen.preload],
  ['/ai', AiControlsScreen.preload],
  ['/incidents', IncidentsScreen.preload],
  ['/incidents/:incidentId', IncidentDetailScreen.preload],
  ['/intelligence', IntelligenceHomeScreen.preload],
  ['/intelligence/alerts', AlertsScreen.preload],
  ['/intelligence/threats', ThreatBoardScreen.preload],
  ['/intelligence/threats/:indicatorId', IndicatorDetailScreen.preload],
  ['/intelligence/observations', ObservationsScreen.preload],
  ['/intelligence/cases', CasesScreen.preload],
  ['/intelligence/cases/:caseId', CaseDetailScreen.preload],
  ['/intelligence/tasks', CollectionTasksScreen.preload],
  ['/intelligence/sources', SourcesScreen.preload],
  ['/intelligence/authorisations', AuthorisationsScreen.preload],
  ['/intelligence/oversight', OversightScreen.preload],
  ['/intelligence/narratives', NarrativesScreen.preload],
  ['/intelligence/narratives/:clusterId', NarrativeDetailScreen.preload],
  ['/intelligence/watchlists', WatchlistsScreen.preload],
  ['/intelligence/on-call', OnCallScreen.preload],
  ['/intelligence/settings', FeaturesScreen.preload],
  ['/search', SearchScreen.preload],
  ['/compliance', ComplianceScreen.preload],
  ['/settings', SettingsScreen.preload],
  ['/settings/alerts', PersonalAlertsScreen.preload],
  ['/settings/integrations', IntegrationsScreen.preload],
  ['/guest', GuestCasesScreen.preload],
  ['/guest/cases/:caseId', GuestCaseScreen.preload],
  ['/invitation', InvitationScreen.preload],
  ['/shared/:token', SharedBriefingPage.preload],
];

/** Prefetches the screen of a link when it is hovered or focused. */
export function useScreenPrefetch() { useRoutePrefetch(SCREEN_PREFETCH); }

/** Starts loading the screen of the address the application opened on. */
export function preloadCurrentScreen(location: Pick<Location, 'pathname' | 'origin'> = window.location): void {
  prefetchFor(SCREEN_PREFETCH, location.pathname, location.origin)?.().catch(() => undefined);
}
