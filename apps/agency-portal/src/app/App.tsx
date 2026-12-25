import { AuthProvider, Button, ErrorBoundary, ProblemReference, SignInButton, Spinner, ThyronProvider, ToastProvider, useAuth, useI18n, useProblemMessage, Wordmark } from '@thyron/ui';
import { isApiError, isMfaRequired, type ApiClient, type ApiError, type Auth } from '@thyron/web-core';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import { useAsync } from '../lib/useAsync.js';
import { deviceTimeZone, offeredCode, sessionLocale, type EnvironmentLocale } from '../lib/locale.js';
import { appCatalogues } from '../messages/index.js';
import { JoinPage } from '../pages/Join.js';
import { NotFoundPage } from '../pages/NotFound.js';
import { AccountDetailPage, AccountsPage, AnalyticsPage, CalendarPage, ConnectCallbackPage, DashboardPage, JobDetailPage, LicencePage, NotificationsPage, PeoplePage, StructurePage, preloadCurrentScreen, useScreenPrefetch } from './screens.js';
import { loadSession, SessionProvider } from './Session.js';
import { Shell } from './Shell.js';
import { useSignal, type Signal } from './signal.js';
import type { LanguagePack } from './types.js';

interface LanguageControl {
  setLanguage: (code: string) => void;
  setPacks: (packs: LanguagePack[]) => void;
  setEnvironment: (environment: EnvironmentLocale | null) => void;
}
const LanguageControlContext = createContext<LanguageControl | null>(null);

export function useLanguageControl(): LanguageControl {
  const c = useContext(LanguageControlContext);
  if (!c) throw new Error('useLanguageControl needs <LocaleRoot>');
  return c;
}

/** The locale of the session, and the controls that change it (language picker, language packs once signed in). */
export function LocaleRoot({ children, timeZone, browserLanguages }: { children: ReactNode; timeZone?: string; browserLanguages?: readonly string[] }) {
  const [userLanguage, setLanguage] = useState<string | null>(null);
  const [packs, setPacks] = useState<LanguagePack[] | null>(null);
  const [environment, setEnvironment] = useState<EnvironmentLocale | null>(null);
  // The national environment's main time zone once signed in (gap G-1, closed); before that, the device's.
  const zone = useMemo(() => timeZone ?? environment?.time_zones[0] ?? deviceTimeZone(), [timeZone, environment]);
  const languages = browserLanguages ?? (typeof navigator === 'undefined' ? [] : navigator.languages);
  const locale = useMemo(() => sessionLocale({ packs, userLanguage, browserLanguages: languages, timeZone: zone, environment }), [packs, userLanguage, languages, zone, environment]);
  const control = useMemo(() => ({ setLanguage, setPacks, setEnvironment }), []);
  return (
    <ThyronProvider locale={locale} catalogues={appCatalogues}>
      <LanguageControlContext.Provider value={control}>
        <ToastProvider>{children}</ToastProvider>
      </LanguageControlContext.Provider>
    </ThyronProvider>
  );
}

export interface AppProps {
  auth: Auth;
  api: ApiClient;
  mfaRequired: Signal<ApiError | null>;
  returnTo: string | null;
  callbackError: unknown;
  /** The session's time zone and browser languages; the device's when omitted (tests set them). */
  timeZone?: string;
  browserLanguages?: readonly string[];
}

export function App(props: AppProps) {
  return (
    <LocaleRoot timeZone={props.timeZone} browserLanguages={props.browserLanguages}>
      <AuthProvider auth={props.auth}>
        <BrowserRouter>
          <Root {...props} />
        </BrowserRouter>
      </AuthProvider>
    </LocaleRoot>
  );
}

/** Where the application starts: completes the redirect, then signs in, steps up or loads the session. */
export function Root({ api, auth, mfaRequired, returnTo, callbackError }: AppProps) {
  const { state } = useAuth();
  const mfa = useSignal(mfaRequired);
  const navigate = useNavigate();
  const [returned, setReturned] = useState(false);
  useEffect(() => {
    if (returnTo && !returned) { setReturned(true); void navigate(returnTo, { replace: true }); }
  }, [returnTo, returned, navigate]);

  if (mfa) return <StepUpPage error={mfa} />;
  if (state.status !== 'signed_in' && state.status !== 'renewing') return <SignInPage error={callbackError ?? state.error} endedBecause={state.endedBecause} />;
  return <SignedIn api={api} auth={auth} onMfa={(e) => mfaRequired.set(e)} />;
}

function SignedIn({ api, auth, onMfa }: { api: ApiClient; auth: Auth; onMfa: (e: ApiError) => void }) {
  const { setPacks, setEnvironment } = useLanguageControl();
  const session = useAsync(() => loadSession(api), [api]);
  useEffect(() => { if (session.data) { setPacks(session.data.languagePacks); setEnvironment(session.data.environment); } }, [session.data, setPacks, setEnvironment]);
  useEffect(() => { if (isApiError(session.error) && isMfaRequired(session.error)) onMfa(session.error); }, [session.error, onMfa]);
  const { t } = useI18n();
  useScreenPrefetch();
  // Signed in: the opening screen's code loads while the session does (M22).
  useEffect(() => { preloadCurrentScreen(); }, []);
  if (session.loading && !session.data) return <Centered><Spinner label={t('app.session.loading')} /></Centered>;
  if (!session.data && isApiError(session.error) && session.error.code === 'identity.not_provisioned') return <JoinPage api={api} onJoined={session.reload} />;
  if (!session.data) return <ErrorPage error={session.error} onRetry={session.reload} />;
  return (
    <SessionProvider api={api} auth={auth} data={session.data} reload={session.reload}>
      <Shell>
        <ErrorBoundary>
          <Routes>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/dashboard" element={<Navigate to="/" replace />} />
            <Route path="/structure" element={<StructurePage />} />
            <Route path="/people" element={<PeoplePage />} />
            <Route path="/accounts" element={<AccountsPage />} />
            <Route path="/accounts/connect/callback" element={<ConnectCallbackPage />} />
            <Route path="/accounts/:workspaceId/:accountId" element={<AccountDetailPage />} />
            <Route path="/calendar" element={<CalendarPage />} />
            <Route path="/calendar/jobs/:workspaceId/:jobId" element={<JobDetailPage />} />
            <Route path="/analytics" element={<AnalyticsPage />} />
            <Route path="/licence" element={<LicencePage />} />
            <Route path="/notifications" element={<NotificationsPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </ErrorBoundary>
      </Shell>
    </SessionProvider>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="app-centered">{children}</div>;
}

/** The page before sign-in, and after a session ended. */
export function SignInPage({ error, endedBecause }: { error?: unknown; endedBecause?: 'expired' | 'renewal_failed' | null }) {
  const { t } = useI18n();
  const location = useLocation();
  useEffect(() => { document.title = t('app.signIn.documentTitle'); }, [t]);
  const failed = error && typeof error === 'object' && 'code' in error ? (error as { code: string }).code : null;
  return (
    <div className="app-signin">
      <main className="app-signin__panel" id="thy-main" tabIndex={-1}>
        <p className="app-signin__brand"><Wordmark /></p>
        <h1 className="app-signin__title">{t('app.signIn.title')}</h1>
        <p>{t('app.signIn.description')}</p>
        {endedBecause && <p role="status">{t(endedBecause === 'expired' ? 'app.signIn.expired' : 'app.signIn.renewalFailed')}</p>}
        {failed && (
          <div role="alert" className="app-notice app-notice--danger">
            <p>{t('app.signIn.failed')}</p>
            <ProblemReference error={error} />
          </div>
        )}
        {location.pathname.startsWith('/accounts/connect/callback') && <p>{t('app.signIn.connectContinues')}</p>}
        <SignInButton data-synthetic="sign-in" />
        <LanguagePicker />
      </main>
    </div>
  );
}

/** The API asked for a second factor (auth.mfa_required): sign in again with it. */
export function StepUpPage({ error }: { error: ApiError }) {
  const { t } = useI18n();
  useEffect(() => { document.title = t('app.stepUp.title'); }, [t]);
  return (
    <div className="app-signin">
      <main className="app-signin__panel" id="thy-main" tabIndex={-1}>
        <p className="app-signin__brand"><Wordmark /></p>
        <h1 className="app-signin__title">{t('app.stepUp.title')}</h1>
        <p>{t('app.stepUp.description')}</p>
        <ProblemReference error={error} />
        <SignInButton stepUp />
      </main>
    </div>
  );
}

/** A failure that stops the whole application: the problem's message, code and request id. */
export function ErrorPage({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useI18n();
  const message = useProblemMessage();
  const { auth } = useAuth();
  useEffect(() => { document.title = t('app.error.title'); }, [t]);
  return (
    <div className="app-signin">
      <main className="app-signin__panel" id="thy-main" tabIndex={-1}>
        <p className="app-signin__brand"><Wordmark /></p>
        <h1 className="app-signin__title">{t('app.error.title')}</h1>
        <div role="alert">
          <p>{message(error)}</p>
          <ProblemReference error={error} />
        </div>
        <div className="app-actions">
          {onRetry && <Button variant="primary" onClick={onRetry}>{t('app.error.retry')}</Button>}
          <Button onClick={() => void auth.signOut()}>{t('ui.auth.signOut')}</Button>
        </div>
      </main>
    </div>
  );
}

/** The runtime configuration could not be read: nothing else can work. */
export function BootFailure({ error }: { error: unknown }) {
  return (
    <LocaleRoot>
      <BootFailureMessage error={error} />
    </LocaleRoot>
  );
}

function BootFailureMessage({ error }: { error: unknown }) {
  const { t } = useI18n();
  useEffect(() => { document.title = t('app.boot.title'); }, [t]);
  return (
    <div className="app-signin">
      <main className="app-signin__panel" id="thy-main" tabIndex={-1}>
        <h1 className="app-signin__title">{t('app.boot.title')}</h1>
        <p role="alert">{t('app.boot.description')}</p>
        <ProblemReference error={error} />
      </main>
    </div>
  );
}

/** The languages the session may use (those of the platform's language packs this application has catalogues for). */
export function LanguagePicker() {
  const { t, locale } = useI18n();
  const { setLanguage } = useLanguageControl();
  if (locale.languages.length < 2) return null;
  return (
    <div className="app-language">
      <label className="app-language__label" htmlFor="app-language">{t('app.language.label')}</label>
      <select id="app-language" className="thy-input thy-select app-language__select" value={offeredCode(locale)} onChange={(e) => setLanguage(e.target.value)}>
        {locale.languages.map((l) => (
          <option key={l.code} value={l.code} lang={l.code} dir={l.direction}>
            {l.beta ? t('app.language.beta', { name: l.name }) : l.name}
          </option>
        ))}
      </select>
    </div>
  );
}
