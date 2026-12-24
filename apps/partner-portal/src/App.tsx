import {
  AuthProvider, Badge, Button, ErrorBoundary, PageHeader, ProblemReference, SignInButton, SignOutButton, Spinner, StatusTag, Table, ThyronProvider, useAuth, useI18n,
  useProblemMessage, Wordmark, type Column,
} from '@thyron/ui';
import { directionOf, FALLBACK_LANGUAGE, resolveLocale, type ApiClient, type Auth, type LanguagePack, type LocaleContext } from '@thyron/web-core';
import { useEffect, useMemo, useState } from 'react';
import { PartnerAcademy } from './Academy.js';
import { appCatalogues, appCatalogueStatus, appLanguages, languageName } from './messages/index.js';

/**
 * The partner portal (M21): a certified partner's engineers read their own
 * organisation's certifications, the countries it serves and the
 * deployments it supports. Partners sign in through their own sign-in
 * service (not the customers' and not THYRON staff's); the API reads
 * through a narrow, read-only database role. Nothing else here writes, and no
 * commercial terms are shown. The academy's partner track (M22) is the one
 * place an engineer records something: their own lessons and quiz answers.
 */
export interface Overview {
  engineer: { id: string; display_name: string };
  partner: { id?: string; code?: string; legal_name?: string; status?: string; headquarters_country?: string; contact_reference?: string | null };
  countries?: { iso_code: string; name: string; status: string }[];
  certifications: { id: string; engineer: string | null; own: boolean; scope: string; level: string; support_tiers: string[]; valid_from: string; expires_on: string; status: string; issuer: string }[];
  support: { id: string; environment: string; country: string; customer: string; deployment: { id: string; status: string } | null; scopes: string[]; support_tier: string | null; starts_on: string; ends_on: string | null; status: string }[];
}

const PACKS: LanguagePack[] = appLanguages.map((code) => ({ code, name: languageName(code), direction: directionOf(code), completeness: appCatalogueStatus[code] === 'beta' ? 50 : 100,
  status: appCatalogueStatus[code] === 'beta' ? 'beta' : 'available' }));

function partnerLocale(userLanguage: string | null, browserLanguages: readonly string[]): LocaleContext {
  const codes = PACKS.map((p) => p.code);
  const defaultLanguage = codes.find((c) => c === FALLBACK_LANGUAGE) ?? codes[0]!;
  const timeZone = new Intl.DateTimeFormat(FALLBACK_LANGUAGE).resolvedOptions().timeZone;
  return resolveLocale({ environment: { defaultLanguage, additionalLanguages: codes.filter((c) => c !== defaultLanguage), timeZones: [timeZone], currency: null },
    languagePacks: PACKS, userLanguage, userTimeZone: timeZone, browserLanguages });
}

export function App({ auth, api, languages = navigator.languages }: { auth: Auth; api: ApiClient; languages?: readonly string[] }) {
  const [userLanguage, setUserLanguage] = useState<string | null>(null);
  const locale = useMemo(() => partnerLocale(userLanguage, languages), [userLanguage, languages]);
  return (
    <ThyronProvider locale={locale} catalogues={appCatalogues}>
      <AuthProvider auth={auth}>
        <ErrorBoundary>
          <Root api={api} onLanguage={setUserLanguage} />
        </ErrorBoundary>
      </AuthProvider>
    </ThyronProvider>
  );
}

function LanguagePicker({ onLanguage }: { onLanguage: (code: string) => void }) {
  const { t, locale } = useI18n();
  return (
    <div className="pp-language">
      <label htmlFor="pp-language">{t('pp.language')}</label>
      <select id="pp-language" className="thy-input thy-select" value={locale.languages.find((l) => l.code === locale.language.split('-')[0])?.code ?? locale.language}
        onChange={(e) => onLanguage(e.target.value)}>
        {locale.languages.map((l) => <option key={l.code} value={l.code} lang={l.code}>{l.name}</option>)}
      </select>
    </div>
  );
}

function Root({ api, onLanguage }: { api: ApiClient; onLanguage: (code: string) => void }) {
  const { t } = useI18n();
  const { state } = useAuth();
  const signedIn = state.status === 'signed_in' || state.status === 'renewing';
  useEffect(() => { document.title = t('pp.documentTitle'); }, [t]);
  return (
    <div className="pp-app">
      <header className="pp-header">
        <Wordmark />
        <span className="pp-header__product">{t('pp.product')}</span>
        <LanguagePicker onLanguage={onLanguage} />
        {signedIn && <SignOutButton />}
      </header>
      <main id="pp-main" className="pp-main" tabIndex={-1}>
        {state.status === 'initial' || state.status === 'completing' || state.status === 'redirecting' ? <Spinner label={t('pp.loading')} />
          : signedIn ? <OverviewPage api={api} /> : <SignIn />}
      </main>
    </div>
  );
}

function SignIn() {
  const { t } = useI18n();
  return (
    <section className="pp-panel" aria-labelledby="pp-signin">
      <h1 id="pp-signin">{t('pp.signIn.title')}</h1>
      <p>{t('pp.signIn.intro')}</p>
      <SignInButton />
    </section>
  );
}

type Load = { kind: 'loading' } | { kind: 'failed'; error: unknown } | { kind: 'ready'; data: Overview };

export function OverviewPage({ api }: { api: ApiClient }) {
  const { t, fmt } = useI18n();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    setLoad({ kind: 'loading' });
    api.get('/partner-portal/overview', { signal: ctl.signal }).then((d) => setLoad({ kind: 'ready', data: d as unknown as Overview }),
      (error: unknown) => { if (!ctl.signal.aborted) setLoad({ kind: 'failed', error }); });
    return () => ctl.abort();
  }, [api, nonce]);
  if (load.kind === 'loading') return <Spinner label={t('pp.loading')} />;
  if (load.kind === 'failed') return <Failed error={load.error} retry={() => setNonce((n) => n + 1)} />;
  const d = load.data;
  const date = (v: string | null) => (v ? fmt.calendarDate(v) : t('pp.open'));
  const certs: Column<Overview['certifications'][number]>[] = [
    { key: 'who', header: t('pp.cert.holder'), rowHeader: true, cell: (c) => (c.engineer ? <>{c.engineer}{c.own ? <> <Badge>{t('pp.cert.you')}</Badge></> : null}</> : t('pp.cert.organisation')) },
    { key: 'scope', header: t('pp.cert.scope'), cell: (c) => t(`pp.scope.${c.scope}`) },
    { key: 'level', header: t('pp.cert.level'), cell: (c) => t(`pp.level.${c.level}`) },
    { key: 'valid', header: t('pp.cert.valid'), cell: (c) => t('pp.range', { from: date(c.valid_from), to: date(c.expires_on) }) },
    { key: 'status', header: t('pp.status'), cell: (c) => <StatusTag status={c.status} /> },
  ];
  const support: Column<Overview['support'][number]>[] = [
    { key: 'customer', header: t('pp.support.customer'), rowHeader: true, cell: (s) => s.customer },
    { key: 'where', header: t('pp.support.country'), cell: (s) => <>{s.environment} <span dir="ltr">({s.country})</span></> },
    { key: 'scopes', header: t('pp.support.scopes'), cell: (s) => fmt.list(s.scopes.map((x) => t(`pp.scope.${x}`))) },
    { key: 'tier', header: t('pp.support.tier'), cell: (s) => (s.support_tier ? t(`pp.tier.${s.support_tier}`) : '') },
    { key: 'period', header: t('pp.support.period'), cell: (s) => t('pp.range', { from: date(s.starts_on), to: date(s.ends_on) }) },
    { key: 'deployment', header: t('pp.support.deployment'), cell: (s) => (s.deployment ? <StatusTag status={s.deployment.status} /> : t('pp.support.none')) },
    { key: 'status', header: t('pp.status'), cell: (s) => <StatusTag status={s.status} /> },
  ];
  return (
    <div className="pp-page">
      <PageHeader title={d.partner.legal_name ?? t('pp.product')} description={t('pp.overview.intro', { name: d.engineer.display_name })} />
      <section className="pp-panel" aria-labelledby="pp-countries">
        <h2 id="pp-countries">{t('pp.countries')}</h2>
        {(d.countries ?? []).length === 0 ? <p>{t('pp.countries.none')}</p>
          : <ul className="pp-list">{(d.countries ?? []).map((c) => <li key={c.iso_code}>{c.name} <span dir="ltr">({c.iso_code})</span> <StatusTag status={c.status} /></li>)}</ul>}
      </section>
      <section className="pp-panel" aria-labelledby="pp-certs">
        <h2 id="pp-certs">{t('pp.certifications')}</h2>
        <Table caption={t('pp.certifications')} columns={certs} rows={d.certifications} rowKey={(c) => c.id} empty={t('pp.certifications.none')} />
      </section>
      <section className="pp-panel" aria-labelledby="pp-support">
        <h2 id="pp-support">{t('pp.support')}</h2>
        <p className="pp-muted">{t('pp.support.intro')}</p>
        <Table caption={t('pp.support')} columns={support} rows={d.support} rowKey={(s) => s.id} empty={t('pp.support.empty')} />
      </section>
      <PartnerAcademy api={api} />
    </div>
  );
}

function Failed({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useI18n();
  const message = useProblemMessage();
  const code = typeof error === 'object' && error && 'code' in error ? String((error as { code: unknown }).code) : '';
  return (
    <section className="pp-panel" aria-labelledby="pp-failed">
      <h1 id="pp-failed">{t(code === 'partners.portal_access_required' ? 'pp.noAccess.title' : 'pp.failed.title')}</h1>
      <p>{code === 'partners.portal_access_required' ? t('pp.noAccess.intro') : message(error)}</p>
      <ProblemReference error={error} />
      <Button onClick={retry}>{t('pp.retry')}</Button>
    </section>
  );
}
