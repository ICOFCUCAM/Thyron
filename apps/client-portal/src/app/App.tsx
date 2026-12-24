import { AuthProvider, Button, ErrorBoundary, SignInButton, ToastProvider, useAuth, useI18n, Wordmark } from '@thyron/ui';
import { isApiError } from '@thyron/web-core';
import type { ReactNode } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router';
import { AcceptInvitation } from '../screens/AcceptInvitation.js';
import { AiControlsScreen } from '../screens/AiControls.js';
import { AccountConnectCallback, AccountsScreen } from '../screens/Accounts.js';
import { InvitationScreen } from '../screens/Invitation.js';
import { AnalyticsScreen } from '../screens/Analytics.js';
import { ComplianceScreen } from '../screens/Compliance.js';
import { ContentCreateScreen } from '../screens/ContentCreate.js';
import { ContentDetailScreen } from '../screens/ContentDetail.js';
import { ContentListScreen } from '../screens/ContentList.js';
import { DashboardScreen, WallboardScreen } from '../screens/Dashboard.js';
import { IncidentDetailScreen, IncidentsScreen } from '../screens/Incidents.js';
import { AlertsScreen } from '../screens/intelligence/Alerts.js';
import { AuthorisationsScreen } from '../screens/intelligence/Authorisations.js';
import { CaseDetailScreen, CasesScreen } from '../screens/intelligence/Cases.js';
import { CollectionTasksScreen } from '../screens/intelligence/CollectionTasks.js';
import { IntelligenceHomeScreen } from '../screens/intelligence/Home.js';
import { ObservationsScreen } from '../screens/intelligence/Observations.js';
import { OversightScreen } from '../screens/intelligence/Oversight.js';
import { SourcesScreen } from '../screens/intelligence/Sources.js';
import { IndicatorDetailScreen, ThreatBoardScreen } from '../screens/intelligence/Threats.js';
import { FeaturesScreen } from '../screens/intelligence/Features.js';
import { NarrativeDetailScreen, NarrativesScreen } from '../screens/intelligence/Narratives.js';
import { OnCallScreen } from '../screens/intelligence/OnCall.js';
import { WatchlistsScreen } from '../screens/intelligence/Watchlists.js';
import { SearchScreen } from '../screens/Search.js';
import { NotFoundScreen } from '../screens/NotFound.js';
import { PublishingScreen } from '../screens/Publishing.js';
import { ApprovalsScreen } from '../screens/Approvals.js';
import { CampaignDetailScreen, CampaignsScreen } from '../screens/Campaigns.js';
import { InboxScreen } from '../screens/Inbox.js';
import { MediaLibraryScreen } from '../screens/MediaLibrary.js';
import { TemplatesScreen } from '../screens/Templates.js';
import { SettingsScreen } from '../screens/Settings.js';
import { GuestCaseScreen, GuestCasesScreen } from '../screens/integrations/Guest.js';
import { IntegrationsScreen } from '../screens/integrations/Integrations.js';
import { PersonalAlertsScreen } from '../screens/integrations/Personal.js';
import { SharedBriefingPage } from '../screens/integrations/SharedBriefing.js';
import { AcademyScreen, CourseScreen, VerifyCertificatePage } from '../screens/success/Academy.js';
import { CommercialScreen } from '../screens/success/Commercial.js';
import { OnboardingScreen } from '../screens/success/Onboarding.js';
import { SandboxScreen } from '../screens/success/Sandbox.js';
import { Loading, ProblemNotice } from './components.js';
import { RuntimeContext, useRuntime, useStore } from './context.js';
import { LocaleRoot } from './LocaleRoot.js';
import type { Runtime } from './runtime.js';
import { SessionProvider } from './session.js';
import { LanguageSwitcher, Shell } from './Shell.js';

/** A page outside the signed-in shell (sign-in, step-up, a failure before the session exists). */
function Standalone({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="cp-standalone">
      <header className="cp-standalone__header"><Wordmark /><LanguageSwitcher /></header>
      <main id="thy-main" className="cp-standalone__main" tabIndex={-1}>
        <h1 className="cp-page__title" ref={(el) => { if (el) document.title = t('app.documentTitle', { page: title }); }}>{title}</h1>
        {children}
      </main>
    </div>
  );
}

function SignInPage() {
  const { t } = useI18n();
  const { state } = useAuth();
  const reason = state.endedBecause === 'expired' ? 'app.signIn.expired'
    : state.endedBecause === 'renewal_failed' ? 'app.signIn.renewalFailed'
      : state.error ? 'app.signIn.failed' : null;
  return (
    <Standalone title={t('app.signIn.title')}>
      {reason && <p className="cp-notice" role="status">{t(reason)}</p>}
      {state.error && <p className="thy-problem-ref"><span>{t('ui.problem.code')} <code dir="ltr">{state.error.code}</code></span></p>}
      <p>{t('app.signIn.intro')}</p>
      <SignInButton data-synthetic="sign-in" />
    </Standalone>
  );
}

function StepUpPage() {
  const { t } = useI18n();
  return (
    <Standalone title={t('app.stepUp.title')}>
      <p>{t('app.stepUp.intro')}</p>
      <SignInButton stepUp data-synthetic="sign-in" />
    </Standalone>
  );
}

function SessionFailed({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useI18n();
  const { api } = useRuntime();
  const notMember = isApiError(error) && error.code === 'identity.not_provisioned';
  return (
    <Standalone title={t(notMember ? 'app.session.notMemberTitle' : 'app.session.failedTitle')}>
      {notMember ? <p>{t('app.invitation.notMemberIntro')}</p> : <ProblemNotice error={error} />}
      {notMember && <AcceptInvitation api={api} onJoined={() => retry()} />}
      <div className="cp-row">
        {!notMember && <Button onClick={retry}>{t('app.common.retry')}</Button>}
        <SignInButton variant="secondary" />
      </div>
    </Standalone>
  );
}

function SignedInRoutes() {
  return (
    <Routes>
      <Route path="/" element={<DashboardScreen />} />
      <Route path="/wallboard" element={<WallboardScreen />} />
      <Route path="/content" element={<ContentListScreen />} />
      <Route path="/content/new" element={<ContentCreateScreen />} />
      <Route path="/content/:contentId" element={<ContentDetailScreen />} />
      <Route path="/publishing" element={<PublishingScreen />} />
      <Route path="/publishing/campaigns" element={<CampaignsScreen />} />
      <Route path="/publishing/campaigns/:campaignId" element={<CampaignDetailScreen />} />
      <Route path="/approvals" element={<ApprovalsScreen />} />
      <Route path="/templates" element={<TemplatesScreen />} />
      <Route path="/media" element={<MediaLibraryScreen />} />
      <Route path="/inbox" element={<InboxScreen />} />
      <Route path="/accounts" element={<AccountsScreen />} />
      <Route path="/accounts/connect/callback" element={<AccountConnectCallback />} />
      <Route path="/analytics" element={<AnalyticsScreen />} />
      <Route path="/ai" element={<AiControlsScreen />} />
      <Route path="/incidents" element={<IncidentsScreen />} />
      <Route path="/incidents/:incidentId" element={<IncidentDetailScreen />} />
      <Route path="/intelligence" element={<IntelligenceHomeScreen />} />
      <Route path="/intelligence/alerts" element={<AlertsScreen />} />
      <Route path="/intelligence/threats" element={<ThreatBoardScreen />} />
      <Route path="/intelligence/threats/:indicatorId" element={<IndicatorDetailScreen />} />
      <Route path="/intelligence/observations" element={<ObservationsScreen />} />
      <Route path="/intelligence/cases" element={<CasesScreen />} />
      <Route path="/intelligence/cases/:caseId" element={<CaseDetailScreen />} />
      <Route path="/intelligence/tasks" element={<CollectionTasksScreen />} />
      <Route path="/intelligence/sources" element={<SourcesScreen />} />
      <Route path="/intelligence/authorisations" element={<AuthorisationsScreen />} />
      <Route path="/intelligence/oversight" element={<OversightScreen />} />
      <Route path="/intelligence/narratives" element={<NarrativesScreen />} />
      <Route path="/intelligence/narratives/:clusterId" element={<NarrativeDetailScreen />} />
      <Route path="/intelligence/watchlists" element={<WatchlistsScreen />} />
      <Route path="/intelligence/on-call" element={<OnCallScreen />} />
      <Route path="/intelligence/settings" element={<FeaturesScreen />} />
      <Route path="/search" element={<SearchScreen />} />
      <Route path="/compliance" element={<ComplianceScreen />} />
      <Route path="/settings" element={<SettingsScreen />} />
      <Route path="/settings/alerts" element={<PersonalAlertsScreen />} />
      <Route path="/settings/integrations" element={<IntegrationsScreen />} />
      <Route path="/guest" element={<GuestCasesScreen />} />
      <Route path="/guest/cases/:caseId" element={<GuestCaseScreen />} />
      <Route path="/invitation" element={<InvitationScreen />} />
      <Route path="/onboarding" element={<OnboardingScreen />} />
      <Route path="/academy" element={<AcademyScreen />} />
      <Route path="/academy/:versionId" element={<CourseScreen />} />
      <Route path="/sandbox" element={<SandboxScreen />} />
      <Route path="/commercial" element={<CommercialScreen />} />
      <Route path="*" element={<NotFoundScreen />} />
    </Routes>
  );
}

function Root() {
  // A briefing shared by link (M21) is read without signing in: the secret in its address is the credential.
  if (useLocation().pathname.startsWith('/shared/')) return <Routes><Route path="/shared/:token" element={<SharedBriefingPage />} /></Routes>;
  // A certificate is verified by its code (M22) without signing in: the code is the credential.
  if (useLocation().pathname.startsWith('/verify-certificate')) {
    return <Routes><Route path="/verify-certificate" element={<VerifyCertificatePage />} /><Route path="/verify-certificate/:code" element={<VerifyCertificatePage />} /></Routes>;
  }
  return <SignedInRoot />;
}

function SignedInRoot() {
  const { stepUp, workspace } = useRuntime();
  const { state } = useAuth();
  const needsStepUp = useStore(stepUp);
  const workspaceId = useStore(workspace);
  if (needsStepUp) return <StepUpPage />;
  if (state.status === 'initial' || state.status === 'completing' || state.status === 'redirecting') return <Loading />;
  if (state.status !== 'signed_in' && state.status !== 'renewing') return <SignInPage />;
  return (
    <SessionProvider loading={<Loading />} failed={(e, retry) => <SessionFailed error={e} retry={retry} />}>
      <Shell>
        <ErrorBoundary key={workspaceId ?? ''}>
          <SignedInRoutes />
        </ErrorBoundary>
      </Shell>
    </SessionProvider>
  );
}

/** The client portal: providers, then the screen for the sign-in state. */
export function App({ runtime }: { runtime: Runtime }) {
  return (
    <RuntimeContext.Provider value={runtime}>
      <AuthProvider auth={runtime.auth}>
        <LocaleRoot>
          <ToastProvider>
            <BrowserRouter>
              <Root />
            </BrowserRouter>
          </ToastProvider>
        </LocaleRoot>
      </AuthProvider>
    </RuntimeContext.Provider>
  );
}
