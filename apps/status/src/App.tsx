import { Badge, Button, Checkbox, ErrorBoundary, Form, PageHeader, Spinner, StatusTag, TextField, ThyronProvider, useI18n, Wordmark, type Tone } from '@thyron/ui';
import { directionOf, FALLBACK_LANGUAGE, matchLanguage, resolveLocale, type LanguagePack, type LocaleContext } from '@thyron/web-core';
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import {
  cancelSubscription, confirmSubscription, loadConfig, loadFeed, NotConfigured, overall, pick, subscribe, tokenFromHash,
  type Feed, type FeedIncident, type StatusConfig, type SubscriptionOutcome,
} from './feed.js';
import { appCatalogues, appLanguages, languageName } from './messages/index.js';

/**
 * THYRON's public status page (M22): component health measured by the
 * synthetic journeys, incidents and maintenance published by THYRON staff
 * (in en, fr and ar) with 90 days of history, and e-mail subscriptions
 * (double opt-in, through the e-mail adapter). It reads only the published
 * feed: nothing appears until THYRON configures where the page is hosted.
 */
const PACKS: LanguagePack[] = appLanguages.map((code) => ({ code, name: languageName(code), direction: directionOf(code), completeness: 100, status: 'available' }));

export type Route = { lang: string; view: 'home' } | { lang: string; view: 'incident'; id: string } | { lang: string; view: 'confirm' | 'cancel' };

/** The page's route from the address: /<language>/, /<language>/incidents/<id>, /<language>/subscription/confirm|cancel. */
export function parseRoute(pathname: string, browserLanguages: readonly string[]): { route: Route; canonical: boolean } {
  const [first, ...rest] = pathname.split('/').filter(Boolean);
  const known = first && appLanguages.includes(first);
  const wanted = browserLanguages.map((b) => matchLanguage(b, appLanguages)).find((x): x is string => !!x);
  const lang = known ? first! : (wanted ?? (appLanguages.includes(FALLBACK_LANGUAGE) ? FALLBACK_LANGUAGE : appLanguages[0]!));
  const parts = known ? rest : [];
  let route: Route = { lang, view: 'home' };
  if (parts[0] === 'incidents' && parts[1] && /^[0-9a-f-]{36}$/i.test(parts[1])) route = { lang, view: 'incident', id: parts[1] };
  else if (parts[0] === 'subscription' && (parts[1] === 'confirm' || parts[1] === 'cancel')) route = { lang, view: parts[1] };
  return { route, canonical: !!known };
}

export function hrefOf(r: Route): string {
  if (r.view === 'incident') return `/${r.lang}/incidents/${r.id}`;
  if (r.view === 'confirm' || r.view === 'cancel') return `/${r.lang}/subscription/${r.view}`;
  return `/${r.lang}/`;
}

function pageLocale(language: string): LocaleContext {
  const timeZone = new Intl.DateTimeFormat(FALLBACK_LANGUAGE).resolvedOptions().timeZone;
  return resolveLocale({ environment: { defaultLanguage: language, additionalLanguages: appLanguages.filter((c) => c !== language), timeZones: [timeZone], currency: null },
    languagePacks: PACKS, userLanguage: language, userTimeZone: timeZone, browserLanguages: [] });
}

export interface AppProps { fetchFn?: typeof fetch; languages?: readonly string[] }

export function App({ fetchFn = (...a) => fetch(...a), languages = navigator.languages }: AppProps) {
  const [path, setPath] = useState(() => location.pathname);
  const { route, canonical } = parseRoute(path, languages);
  useEffect(() => {
    if (!canonical) history.replaceState(null, '', hrefOf(route) + location.hash);
    const onPop = () => setPath(location.pathname);
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, [canonical, route]);
  const go = useCallback((r: Route, keepHash = false) => {
    history.pushState(null, '', hrefOf(r) + (keepHash ? location.hash : ''));
    setPath(location.pathname);
    scrollTo?.(0, 0);
  }, []);
  const locale = useMemo(() => pageLocale(route.lang), [route.lang]);
  return (
    <ThyronProvider locale={locale} catalogues={appCatalogues}>
      <ErrorBoundary>
        <Page route={route} go={go} fetchFn={fetchFn} />
      </ErrorBoundary>
    </ThyronProvider>
  );
}

type Load = { kind: 'loading' } | { kind: 'not_configured' } | { kind: 'failed' } | { kind: 'ready'; config: StatusConfig; feed: Feed };

function Page({ route, go, fetchFn }: { route: Route; go: (r: Route, keepHash?: boolean) => void; fetchFn: typeof fetch }) {
  const { t, locale } = useI18n();
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [config, setConfig] = useState<StatusConfig | null>(null);
  const [nonce, setNonce] = useState(0);
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  useEffect(() => { document.title = t('st.documentTitle'); }, [t]);
  useEffect(() => {
    let live = true;
    setLoad({ kind: 'loading' });
    (async () => {
      const c = await loadConfig(fetchFn);
      if (live) setConfig(c);
      const feed = await loadFeed(c, fetchFn);
      if (live) setLoad({ kind: 'ready', config: c, feed });
    })().catch((e: unknown) => { if (live) setLoad(e instanceof NotConfigured ? { kind: 'not_configured' } : { kind: 'failed' }); });
    return () => { live = false; };
  }, [fetchFn, nonce]);
  // After moving to another view, focus goes to the main region so keyboard and screen-reader users start there.
  useEffect(() => { if (first.current) { first.current = false; return; } main.current?.focus(); }, [route.view, route.view === 'incident' ? route.id : '']);
  const link = (r: Route) => ({ href: hrefOf(r), onClick: (e: MouseEvent) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); go(r); } });

  let body: ReactNode;
  if (route.view === 'confirm' || route.view === 'cancel') body = <LinkAction view={route.view} config={config} configLoading={load.kind === 'loading'} fetchFn={fetchFn} home={link({ lang: route.lang, view: 'home' })} />;
  else if (load.kind === 'loading') body = <Spinner label={t('st.loading')} />;
  else if (load.kind === 'not_configured') body = <section className="st-panel" aria-labelledby="st-nc"><h1 id="st-nc">{t('st.notConfigured.title')}</h1><p>{t('st.notConfigured.body')}</p></section>;
  else if (load.kind === 'failed') body = (
    <section className="st-panel" aria-labelledby="st-failed" role="alert"><h1 id="st-failed">{t('st.failed.title')}</h1><p>{t('st.failed.body')}</p>
      <div><Button onClick={() => setNonce((n) => n + 1)}>{t('st.retry')}</Button></div></section>
  );
  else if (route.view === 'incident') body = <IncidentView feed={load.feed} id={route.id} back={link({ lang: route.lang, view: 'home' })} />;
  else body = <Home feed={load.feed} config={load.config} fetchFn={fetchFn} linkTo={(id) => link({ lang: route.lang, view: 'incident', id })} />;

  return (
    <div className="st-app">
      <a className="st-skip" href="#st-main">{t('st.skip')}</a>
      <header className="st-header">
        <Wordmark />
        <span className="st-header__product">{t('st.product')}</span>
        <nav aria-label={t('st.language')} className="st-languages">
          <ul>
            {appLanguages.map((l) => (
              <li key={l}>
                <a href={hrefOf({ ...route, lang: l }) } lang={l} hrefLang={l} aria-current={l === route.lang ? 'true' : undefined}
                  onClick={(e) => { e.preventDefault(); go({ ...route, lang: l }, true); }}>{languageName(l)}</a>
              </li>
            ))}
          </ul>
        </nav>
      </header>
      <main id="st-main" ref={main} className="st-main" tabIndex={-1}>{body}</main>
      <footer className="st-footer"><p>{t('st.footer', { zone: locale.timeZone })}</p></footer>
    </div>
  );
}

const OVERALL_TONE: Record<string, Tone> = { operational: 'success', degraded: 'warning', outage: 'danger', maintenance: 'warning', unknown: 'neutral' };
const IMPACT_TONE: Record<string, Tone> = { none: 'neutral', minor: 'warning', major: 'danger', critical: 'danger', maintenance: 'info' };
const ENDED = new Set(['resolved', 'completed']);

function useText() {
  const { locale } = useI18n();
  const lang = locale.language.split('-')[0]!;
  return (text: FeedIncident['title'] | undefined) => {
    const value = pick(text, lang, appLanguages);
    const written = text?.[lang] ? lang : appLanguages.find((l) => text?.[l]) ?? lang;
    return { value, lang: written, dir: directionOf(written), other: written !== lang };
  };
}

function Localised({ text, as = 'span' }: { text: FeedIncident['title'] | undefined; as?: 'span' | 'p' }) {
  const { t } = useI18n();
  const x = useText()(text);
  const Tag = as;
  return <Tag className={as === 'p' ? 'st-prewrap' : undefined}><span lang={x.lang} dir={x.dir}>{x.value}</span>{x.other && <span className="st-muted"> {t('st.otherLanguage')}</span>}</Tag>;
}

function IncidentSummary({ i, href }: { i: FeedIncident; href: { href: string; onClick: (e: MouseEvent) => void } }) {
  const { t, fmt } = useI18n();
  return (
    <li className="st-incident">
      <h3 className="st-incident__title">
        <a {...href} aria-label={t('st.details', { ref: i.reference })}><Localised text={i.title} /></a>
      </h3>
      <p className="st-meta">
        <Badge tone={IMPACT_TONE[i.impact] ?? 'neutral'}>{t(`st.impact.${i.impact}`)}</Badge> <StatusTag status={i.status} />{' '}
        <span dir="ltr" className="st-ref">{i.reference}</span>
      </p>
      <p className="st-muted">
        {t('st.affects', { list: fmt.list(i.components.map((c) => t(`st.comp.${c}`))) })} · {t('st.started', { when: fmt.dateTime(i.started_at, 'medium', 'short') })}
        {i.resolved_at && <> · {t('st.ended', { when: fmt.dateTime(i.resolved_at, 'medium', 'short') })}</>}
      </p>
      {i.updates[0] && <Localised text={i.updates[0].message} as="p" />}
    </li>
  );
}

function Home({ feed, config, fetchFn, linkTo }: { feed: Feed; config: StatusConfig; fetchFn: typeof fetch; linkTo: (id: string) => { href: string; onClick: (e: MouseEvent) => void } }) {
  const { t, fmt } = useI18n();
  const state = overall(feed.components);
  const open = feed.incidents.filter((i) => !ENDED.has(i.status) && i.impact !== 'maintenance');
  const maintenance = feed.incidents.filter((i) => !ENDED.has(i.status) && i.impact === 'maintenance');
  const past = feed.incidents.filter((i) => ENDED.has(i.status));
  return (
    <div className="st-page">
      <PageHeader title={t('st.title')} description={t('st.updatedAt', { when: fmt.dateTime(feed.generated_at, 'medium', 'short') })} />
      <p className={`st-overall st-overall--${OVERALL_TONE[state]}`} role="status"><StatusTag status={state} tone={OVERALL_TONE[state]} /> {t(`st.overall.${state}`)}</p>
      <section className="st-panel" aria-labelledby="st-components">
        <h2 id="st-components">{t('st.components')}</h2>
        <ul className="st-components">
          {feed.components.map((c) => (
            <li key={c.code}><span>{t(`st.comp.${c.code}`)}</span> <StatusTag status={c.status} /></li>
          ))}
        </ul>
      </section>
      <section className="st-panel" aria-labelledby="st-current">
        <h2 id="st-current">{t('st.current')}</h2>
        {open.length ? <ul className="st-incidents">{open.map((i) => <IncidentSummary key={i.id} i={i} href={linkTo(i.id)} />)}</ul> : <p>{t('st.noCurrent')}</p>}
      </section>
      {maintenance.length > 0 && (
        <section className="st-panel" aria-labelledby="st-maint">
          <h2 id="st-maint">{t('st.maintenance')}</h2>
          <ul className="st-incidents">{maintenance.map((i) => <IncidentSummary key={i.id} i={i} href={linkTo(i.id)} />)}</ul>
        </section>
      )}
      <Subscribe config={config} components={feed.components.map((c) => c.code)} fetchFn={fetchFn} />
      <section className="st-panel" aria-labelledby="st-history">
        <h2 id="st-history">{t('st.history')}</h2>
        {past.length ? <ul className="st-incidents">{past.map((i) => <IncidentSummary key={i.id} i={i} href={linkTo(i.id)} />)}</ul> : <p>{t('st.noHistory')}</p>}
      </section>
    </div>
  );
}

function IncidentView({ feed, id, back }: { feed: Feed; id: string; back: { href: string; onClick: (e: MouseEvent) => void } }) {
  const { t, fmt } = useI18n();
  const text = useText();
  const i = feed.incidents.find((x) => x.id === id);
  const crumbs = [{ label: t('st.back'), href: back.href }];
  if (!i) return <div className="st-page"><PageHeader title={t('st.title')} crumbs={crumbs} /><p role="alert">{t('st.notFound')}</p><p><a {...back}>{t('st.back')}</a></p></div>;
  const title = text(i.title);
  return (
    <div className="st-page">
      <PageHeader title={<span lang={title.lang} dir={title.dir}>{title.value}</span>} crumbs={crumbs}
        description={<><Badge tone={IMPACT_TONE[i.impact] ?? 'neutral'}>{t(`st.impact.${i.impact}`)}</Badge> <StatusTag status={i.status} /> <span dir="ltr" className="st-ref">{i.reference}</span></>} />
      <p className="st-muted">
        {t('st.affects', { list: fmt.list(i.components.map((c) => t(`st.comp.${c}`))) })} · {t('st.started', { when: fmt.dateTime(i.started_at, 'medium', 'short') })}
        {i.resolved_at && <> · {t('st.ended', { when: fmt.dateTime(i.resolved_at, 'medium', 'short') })}</>}
      </p>
      <section className="st-panel" aria-labelledby="st-updates">
        <h2 id="st-updates">{t('st.updates')}</h2>
        <ol className="st-timeline">
          {i.updates.map((u, n) => (
            <li key={n}>
              <p className="st-meta"><StatusTag status={u.status} /> <time dateTime={u.at}>{fmt.dateTime(u.at, 'medium', 'short')}</time></p>
              <Localised text={u.message} as="p" />
            </li>
          ))}
        </ol>
      </section>
      <p><a {...back}>{t('st.back')}</a></p>
    </div>
  );
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function Subscribe({ config, components, fetchFn }: { config: StatusConfig; components: string[]; fetchFn: typeof fetch }) {
  const { t, locale } = useI18n();
  const [email, setEmail] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [outcome, setOutcome] = useState<SubscriptionOutcome | null>(null);
  if (!config.apiBaseUrl) return <section className="st-panel" aria-labelledby="st-sub"><h2 id="st-sub">{t('st.subscribe.title')}</h2><p>{t('st.subscribe.unavailable')}</p></section>;
  async function submit() {
    const ok = EMAIL.test(email.trim());
    setInvalid(!ok);
    if (!ok) return;
    setBusy(true);
    setOutcome(await subscribe(config, email.trim(), locale.language.split('-')[0]!, chosen.length ? chosen : null, fetchFn));
    setBusy(false);
  }
  const done = outcome === 'confirmation_sent';
  return (
    <section className="st-panel" aria-labelledby="st-sub">
      <h2 id="st-sub">{t('st.subscribe.title')}</h2>
      <p>{t('st.subscribe.intro')}</p>
      {outcome && <p role={done ? 'status' : 'alert'} className={done ? 'st-ok' : 'st-error'}>{t(`st.outcome.${outcome}`)}</p>}
      {!done && (
        <Form onSubmit={() => void submit()} aria-labelledby="st-sub" className="st-form">
          <TextField id="st-email" type="email" autoComplete="email" inputMode="email" dir="ltr" label={t('st.subscribe.email')} hint={t('st.subscribe.languageHint')} required
            value={email} onChange={(e) => setEmail(e.target.value)} error={invalid ? t('st.subscribe.emailInvalid') : undefined} />
          <fieldset className="st-fieldset">
            <legend>{t('st.subscribe.which')}</legend>
            {components.map((c) => (
              <Checkbox key={c} label={t(`st.comp.${c}`)} checked={chosen.includes(c)} onChange={(e) => setChosen((cur) => (e.target.checked ? [...cur, c] : cur.filter((x) => x !== c)))} />
            ))}
          </fieldset>
          <div><Button type="submit" variant="primary" loading={busy}>{t('st.subscribe.submit')}</Button></div>
        </Form>
      )}
    </section>
  );
}

/** The e-mailed links: the secret is in the address's fragment; nothing happens until the person presses the button. */
function LinkAction({ view, config, configLoading, fetchFn, home }: { view: 'confirm' | 'cancel'; config: StatusConfig | null; configLoading: boolean; fetchFn: typeof fetch; home: { href: string; onClick: (e: MouseEvent) => void } }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<SubscriptionOutcome | null>(null);
  const token = tokenFromHash(location.hash);
  const title = t(view === 'confirm' ? 'st.confirm.title' : 'st.cancel.title');
  async function act() {
    if (!config || !token) return;
    setBusy(true);
    setOutcome(await (view === 'confirm' ? confirmSubscription : cancelSubscription)(config, token, fetchFn));
    setBusy(false);
    // The secret is not needed any more: remove it from the address bar and history.
    history.replaceState(null, '', location.pathname);
  }
  const done = outcome === 'confirmed' || outcome === 'unsubscribed';
  return (
    <div className="st-page">
      <PageHeader title={title} crumbs={[{ label: t('st.back'), href: home.href }]} />
      <section className="st-panel" aria-labelledby="st-link">
        <h2 id="st-link" className="st-visually-hidden">{title}</h2>
        {view === 'cancel' && !outcome && <p>{t('st.cancel.intro')}</p>}
        {configLoading ? <Spinner label={t('st.loading')} />
          : !config?.apiBaseUrl ? <p role="alert">{t('st.outcome.not_enabled')}</p>
            : !token && !outcome ? <p role="alert">{t('st.outcome.link_invalid')}</p>
              : outcome ? <p role={done ? 'status' : 'alert'} className={done ? 'st-ok' : 'st-error'}>{t(`st.outcome.${outcome}`)}</p>
                : <div><Button variant={view === 'cancel' ? 'danger' : 'primary'} loading={busy} onClick={() => void act()}>{t(view === 'confirm' ? 'st.confirm.button' : 'st.cancel.button')}</Button></div>}
        <p><a {...home}>{t('st.back')}</a></p>
      </section>
    </div>
  );
}
