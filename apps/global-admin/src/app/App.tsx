import { AuthProvider, Button, ErrorBoundary, SignInButton, Spinner, ThyronProvider, ToastProvider, useAuth, useI18n, Wordmark, ProblemReference } from '@thyron/ui';
import type { ApiClient, Auth, LanguagePack } from '@thyron/web-core';
import { useCallback, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { BrowserRouter, Route, Routes, useNavigate } from 'react-router';
import { useShownLocale } from '../i18n/catalogues.js';
import { staffLocale } from '../i18n/locale.js';
import { all } from '../lib/load.js';
import { NotFound } from '../pages/NotFound.js';
import { AiControls, Approvers, Assurance, ContractPage, Controls, Countries, EnvironmentPage, Finance, IdentityProviders, Insights, Invoicing, Operations, Overview, PartnerPage, Partners, PriceCatalogue, PriceCatalogueVersionPage, RegistrationPage, Registrations, Registries, Reliability, Renewals, Security, StatusIncidentPage, StatusPageAdmin, Support, SupportArrangementPage, SupportArrangements, SupportTicketPage, TenantPage, TenantSuccessPage, Tenants, preloadCurrentScreen, useScreenPrefetch } from './screens.js';
import { detectAccess, type Access } from './access.js';
import { SessionProvider } from './session.js';
import { Shell } from './Shell.js';

export interface AppProps {
  auth: Auth;
  api: ApiClient;
  timeZone: string;
  /** A router for tests; the browser's by default. */
  router?: (children: ReactNode) => ReactNode;
}

/**
 * Same-origin links (the shell's navigation, breadcrumbs, table links) are
 * followed by the router, so the page is not reloaded and the in-memory
 * sign-in is kept.
 */
function useInAppLinks() {
  const navigate = useNavigate();
  return useCallback((e: MouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element).closest?.('a');
    if (!a || a.target || a.hasAttribute('download')) return;
    const href = a.getAttribute('href');
    if (!href || href.startsWith('#')) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin) return;
    e.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  }, [navigate]);
}

function CenteredCard({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <main id="thy-main" className="ga-centered" tabIndex={-1}>
      <section className="thy-card ga-centered__card" aria-labelledby="ga-centered-title">
        <h1 id="ga-centered-title" className="ga-centered__title" tabIndex={-1} data-page-title=""><Wordmark /> {title}</h1>
        {children}
      </section>
    </main>
  );
}

function SignInPage() {
  const { t } = useI18n();
  const { state } = useAuth();
  return (
    <CenteredCard title={t('ga.signIn.title')}>
      <p>{t('ga.signIn.body')}</p>
      <p>{t('ga.signIn.mfa')}</p>
      {state.endedBecause && <p role="status">{t(`ga.signIn.ended.${state.endedBecause}`)}</p>}
      {state.error && <p role="alert">{t('ga.signIn.failed')} <code dir="ltr">{state.error.code}</code></p>}
      <SignInButton />
    </CenteredCard>
  );
}

function MfaRequired() {
  const { t } = useI18n();
  return (
    <CenteredCard title={t('ga.mfa.title')}>
      <p role="alert">{t('ga.mfa.body')}</p>
      <p className="ga-muted">{t('ui.problem.code')} <code dir="ltr">auth.mfa_required</code></p>
      <div className="ga-actions"><SignInButton stepUp /><SignOutButtonLocal /></div>
    </CenteredCard>
  );
}

function SignOutButtonLocal() {
  const { auth } = useAuth();
  const { t } = useI18n();
  return <Button variant="ghost" onClick={() => void auth.signOut()}>{t('ui.auth.signOut')}</Button>;
}

function NotStaff({ error }: { error: unknown }) {
  const { t } = useI18n();
  return (
    <CenteredCard title={t('ga.notStaff.title')}>
      <p role="alert">{t('ga.notStaff.body')}</p>
      <ProblemReference error={error} />
      <SignOutButtonLocal />
    </CenteredCard>
  );
}

function AccessError({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useI18n();
  return (
    <CenteredCard title={t('ui.error.title')}>
      <p role="alert">{t('ga.access.failed')}</p>
      <ProblemReference error={error} />
      <div className="ga-actions"><Button onClick={retry}>{t('ui.error.retry')}</Button><SignOutButtonLocal /></div>
    </CenteredCard>
  );
}

function SignedIn({ api, language, onLanguage, onPacks }: { api: ApiClient; language: string; onLanguage: (c: string) => void; onPacks: (p: LanguagePack[]) => void }) {
  const { t } = useI18n();
  const { state } = useAuth();
  const [access, setAccess] = useState<Access | null>(null);
  const [nonce, setNonce] = useState(0);
  const onClick = useInAppLinks();
  useScreenPrefetch();
  // Signed in: the opening screen's code loads while the session does (M22).
  useEffect(() => { preloadCurrentScreen(); }, []);

  useEffect(() => {
    if (!state.user?.mfa) return;
    let live = true;
    setAccess(null);
    detectAccess(api).then((a) => { if (live) setAccess(a); });
    // The platform's language packs, for the language picker (any staff role may read them).
    all(api.paginate('/global/language-packs')).then((p) => { if (live) onPacks(p); }, () => undefined);
    return () => { live = false; };
  }, [api, state.user?.mfa, nonce, onPacks]);

  // Staff always sign in with a second factor (ADR-0025): say so before the API has to.
  if (state.user && !state.user.mfa) return <MfaRequired />;
  if (!access) return <main id="thy-main" className="ga-centered" tabIndex={-1}><Spinner label={t('ga.access.checking')} /></main>;
  if (access.status === 'mfa_required') return <MfaRequired />;
  if (access.status === 'not_staff') return <NotStaff error={access.error} />;
  if (access.status === 'error') return <AccessError error={access.error} retry={() => setNonce((n) => n + 1)} />;

  return (
    <SessionProvider api={api} role={access.role}>
      <div className="ga-root" onClick={onClick}>
        <Shell role={access.role} language={language} onLanguage={onLanguage}>
          <ErrorBoundary>
            <Routes>
              <Route path="/" element={<Overview />} />
              <Route path="/countries" element={<Countries />} />
              <Route path="/environments/:environmentId" element={<EnvironmentPage />} />
              <Route path="/registries" element={<Registries />} />
              <Route path="/tenants" element={<Tenants />} />
              <Route path="/tenants/:tenantId" element={<TenantPage />} />
              <Route path="/tenants/:tenantId/contracts/:contractId" element={<ContractPage />} />
              <Route path="/tenants/:tenantId/success" element={<TenantSuccessPage />} />
              <Route path="/renewals" element={<Renewals />} />
              <Route path="/approvers" element={<Approvers />} />
              <Route path="/identity-providers" element={<IdentityProviders />} />
              <Route path="/registrations" element={<Registrations />} />
              <Route path="/registrations/:registrationId" element={<RegistrationPage />} />
              <Route path="/partners" element={<Partners />} />
              <Route path="/partners/:partnerId" element={<PartnerPage />} />
              <Route path="/support-arrangements" element={<SupportArrangements />} />
              <Route path="/support-arrangements/:arrangementId" element={<SupportArrangementPage />} />
              <Route path="/finance" element={<Finance />} />
              <Route path="/price-catalogue" element={<PriceCatalogue />} />
              <Route path="/price-catalogue/:versionId" element={<PriceCatalogueVersionPage />} />
              <Route path="/operations" element={<Operations />} />
              <Route path="/controls" element={<Controls />} />
              <Route path="/ai" element={<AiControls />} />
              <Route path="/assurance" element={<Assurance />} />
              <Route path="/security" element={<Security />} />
              <Route path="/reliability" element={<Reliability />} />
              <Route path="/support" element={<Support />} />
              <Route path="/support/:ticketId" element={<SupportTicketPage />} />
              <Route path="/status-page" element={<StatusPageAdmin />} />
              <Route path="/status-page/:incidentId" element={<StatusIncidentPage />} />
              <Route path="/success" element={<Insights />} />
              <Route path="/invoicing" element={<Invoicing />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </ErrorBoundary>
        </Shell>
      </div>
    </SessionProvider>
  );
}

function CataloguePending() {
  return <main id="thy-main" className="ga-centered" tabIndex={-1}><Spinner /></main>;
}

function Gate(props: { api: ApiClient; language: string; onLanguage: (c: string) => void; onPacks: (p: LanguagePack[]) => void }) {
  const { state } = useAuth();
  const { t } = useI18n();
  if (state.status === 'signed_in' || state.status === 'renewing') return <SignedIn {...props} />;
  if (state.status === 'completing' || state.status === 'redirecting') {
    return <main id="thy-main" className="ga-centered" tabIndex={-1}><Spinner label={t('ga.signIn.working')} /></main>;
  }
  return <SignInPage />;
}

/** The staff console: locale, sign-in, the staff member's access, then the screens their role allows. */
export function App({ auth, api, timeZone, router }: AppProps) {
  const [language, setLanguage] = useState<string | null>(null);
  const [packs, setPacks] = useState<LanguagePack[]>([]);
  const locale = useMemo(() => staffLocale(packs, language, timeZone), [packs, language, timeZone]);
  const onPacks = useCallback((p: LanguagePack[]) => setPacks(p), []);
  const wrap = router ?? ((c: ReactNode) => <BrowserRouter>{c}</BrowserRouter>);
  // French and Arabic load on first use: until the first language can be shown, a spinner (in that language's
  // direction, with the design system's messages); after that, the language on screen stays until the next has loaded.
  const shown = useShownLocale(locale);
  if (!shown) return <ThyronProvider locale={locale}><CataloguePending /></ThyronProvider>;
  return (
    <ThyronProvider locale={shown.locale} catalogues={shown.catalogues}>
      <ToastProvider>
        <AuthProvider auth={auth}>
          {wrap(<Gate api={api} language={shown.locale.language} onLanguage={setLanguage} onPacks={onPacks} />)}
        </AuthProvider>
      </ToastProvider>
    </ThyronProvider>
  );
}
