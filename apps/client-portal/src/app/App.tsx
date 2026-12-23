import { AuthProvider, Button, ErrorBoundary, SignInButton, ToastProvider, useAuth, useI18n, Wordmark } from '@thyron/ui';
import { isApiError } from '@thyron/web-core';
import type { ReactNode } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router';
import { AccountConnectCallback, AccountsScreen } from '../screens/Accounts.js';
import { AnalyticsScreen } from '../screens/Analytics.js';
import { ComplianceScreen } from '../screens/Compliance.js';
import { ContentCreateScreen } from '../screens/ContentCreate.js';
import { ContentDetailScreen } from '../screens/ContentDetail.js';
import { ContentListScreen } from '../screens/ContentList.js';
import { DashboardScreen } from '../screens/Dashboard.js';
import { IncidentDetailScreen, IncidentsScreen } from '../screens/Incidents.js';
import { NotFoundScreen } from '../screens/NotFound.js';
import { PublishingScreen } from '../screens/Publishing.js';
import { SettingsScreen } from '../screens/Settings.js';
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
  const notMember = isApiError(error) && error.code === 'identity.not_provisioned';
  return (
    <Standalone title={t(notMember ? 'app.session.notMemberTitle' : 'app.session.failedTitle')}>
      <ProblemNotice error={error} />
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
      <Route path="/content" element={<ContentListScreen />} />
      <Route path="/content/new" element={<ContentCreateScreen />} />
      <Route path="/content/:contentId" element={<ContentDetailScreen />} />
      <Route path="/publishing" element={<PublishingScreen />} />
      <Route path="/accounts" element={<AccountsScreen />} />
      <Route path="/accounts/connect/callback" element={<AccountConnectCallback />} />
      <Route path="/analytics" element={<AnalyticsScreen />} />
      <Route path="/incidents" element={<IncidentsScreen />} />
      <Route path="/incidents/:incidentId" element={<IncidentDetailScreen />} />
      <Route path="/compliance" element={<ComplianceScreen />} />
      <Route path="/settings" element={<SettingsScreen />} />
      <Route path="*" element={<NotFoundScreen />} />
    </Routes>
  );
}

function Root() {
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
