/**
 * Renders the whole site to static files. Used by scripts/build.mjs (through
 * the SSR bundle) and directly by the tests.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import type { SiteSettings } from './config';
import { Document, Head, type Assets, type PageContext } from './components/Layout';
import { PageBody } from './components/Page';
import { CATALOGUES, messagesFor } from './i18n';
import { LOCALES, PAGE_IDS, PAGE_PATHS, REFERENCE_LOCALE, pageHref, type PageId } from './site';
import { organization, pageStructuredData, website } from './structured-data';

export type { Assets } from './components/Layout';
export { readSettings, SettingsError } from './config';
export { LOCALES, PAGE_IDS, PAGE_PATHS, REFERENCE_LOCALE } from './site';

export interface OutputFile { file: string; body: string }

const html = (node: React.ReactElement) => `<!doctype html>\n${renderToStaticMarkup(node)}\n`;

function alternatesFor(page: PageId) {
  return [
    ...LOCALES.map((l) => ({ hreflang: l.code, path: `/${l.code}/${PAGE_PATHS[page]}` })),
    { hreflang: 'x-default', path: page === 'home' ? '/' : `/${LOCALES[0]!.code}/${PAGE_PATHS[page]}` },
  ];
}

export function renderPage(settings: SiteSettings, assets: Assets, localeCode: string, page: PageId): string {
  const locale = LOCALES.find((l) => l.code === localeCode);
  if (!locale) throw new Error(`unknown locale ${localeCode}`);
  const messages = messagesFor(locale.code);
  const ctx: PageContext = { locale, messages, settings, assets };
  const m = messages.pages[page];
  const title = page === 'home' ? m.meta.title : `${m.meta.title} — THYRON`;
  return html(
    <Document
      lang={locale.code}
      dir={locale.dir}
      head={<Head ctx={ctx} title={title} description={m.meta.description} path={`/${locale.code}/${PAGE_PATHS[page]}`}
        alternates={alternatesFor(page)} preload={locale.dir === 'rtl' ? 'arabic' : 'latin'}
        structuredData={pageStructuredData(settings, messages, locale.code, page)} />}
    >
      <PageBody ctx={ctx} page={page} />
    </Document>,
  );
}

/** Pages suggested on the 404 page, in each language. */
const NOT_FOUND_LINKS: readonly PageId[] = ['platform', 'capabilities', 'trust-centre', 'contact'];

/**
 * Pages in every language at once:
 * - the root (/), a static fallback for hosts that do not run the site's own
 *   server. That server answers / with a redirect to the home page in the
 *   visitor's preferred language (nginx/nginx.conf). This page sends the
 *   browser at once to the reference language's home page, with a link to each
 *   language for browsers that do not follow the refresh; it is never indexed.
 * - the 404 page, answered with status 404 for every unknown address.
 */
function multilingual(settings: SiteSettings, assets: Assets, kind: 'root' | 'notFound'): string {
  const ctx = { settings, assets };
  const blocks = LOCALES.map((l) => ({ l, c: CATALOGUES[l.code]!.common }));
  const reference = CATALOGUES[REFERENCE_LOCALE]!;
  const title = kind === 'root'
    ? `THYRON — ${blocks[0]!.c.tagline}`
    : blocks.map(({ c }) => c.notFound.title).join(' · ');
  const description = blocks.map(({ c }) => (kind === 'root' ? c.chooser.description : c.notFound.body)).join(' ');
  return html(
    <Document
      lang="mul"
      dir="ltr"
      head={<Head ctx={ctx} title={title} description={description} path="/" preload="both" index={false}
        alternates={kind === 'root' ? alternatesFor('home') : undefined}
        extra={kind === 'root' ? <meta httpEquiv="refresh" content={`0; url=/${REFERENCE_LOCALE}/`} /> : undefined}
        structuredData={kind === 'root' ? [organization(settings, reference), website(settings, reference)] : undefined} />}
    >
      <main id="main" className={`chooser chooser-${kind}`}>
        <div className="container">
          <h1 className="chooser-mark" translate="no">THYRON</h1>
          <p className="chooser-tagline" lang="en">{blocks[0]!.c.tagline}</p>
          <ul className="chooser-list">
            {blocks.map(({ l, c }) => (
              <li key={l.code} lang={l.code} dir={l.dir} className="chooser-item">
                {kind === 'root' ? (
                  <>
                    <h2 className="chooser-heading">{c.chooser.heading}</h2>
                    <p>{c.chooser.lead}</p>
                    <p><a className="button button-gold" href={`/${l.code}/`} hrefLang={l.code}>{c.chooser.enter}</a></p>
                  </>
                ) : (
                  <>
                    <h2 className="chooser-heading">{c.notFound.heading}</h2>
                    <p>{c.notFound.body}</p>
                    <p><a className="button button-gold" href={`/${l.code}/`} hrefLang={l.code}>{c.notFound.homeLink}</a></p>
                    <p className="chooser-suggest">{c.notFound.suggestions}</p>
                    <ul className="chooser-links">
                      {NOT_FOUND_LINKS.map((p) => (
                        <li key={p}><a href={pageHref(l.code, p)} hrefLang={l.code}>{c.nav[p]}</a></li>
                      ))}
                    </ul>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      </main>
    </Document>,
  );
}

/** The URL path of every page in every language, plus the root. */
export function sitePaths(): string[] {
  return ['/', ...LOCALES.flatMap((l) => PAGE_IDS.map((p) => `/${l.code}/${PAGE_PATHS[p]}`))];
}

export function robotsTxt(settings: SiteSettings): string {
  if (!settings.indexing) return 'User-agent: *\nDisallow: /\n';
  return `User-agent: *\nAllow: /\n\nSitemap: ${settings.siteUrl}/sitemap.xml\n`;
}

export function sitemapXml(settings: SiteSettings): string | undefined {
  if (!settings.siteUrl) return undefined;
  const base = settings.siteUrl;
  // The root (/) is not listed: it redirects. It remains every home page's x-default alternate.
  const entries = PAGE_IDS.flatMap((p) => LOCALES.map((l) => {
    const alts = alternatesFor(p).map((a) => `    <xhtml:link rel="alternate" hreflang="${a.hreflang}" href="${base}${a.path}"/>`).join('\n');
    return `  <url>\n    <loc>${base}/${l.code}/${PAGE_PATHS[p]}</loc>\n${alts}\n  </url>`;
  }));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${entries.join('\n')}\n</urlset>\n`;
}

/** RFC 9116. Published only when a security contact is configured; expires one year after the build. */
export function securityTxt(settings: SiteSettings): string | undefined {
  if (!settings.securityContact) return undefined;
  const [y, m, d] = settings.buildDate.split('-').map(Number);
  const expires = new Date(Date.UTC(y! + 1, m! - 1, d!)).toISOString();
  const lines = [`Contact: ${settings.securityContact}`, `Expires: ${expires}`, `Preferred-Languages: ${LOCALES.map((l) => l.code).join(', ')}`];
  if (settings.siteUrl) {
    lines.push(`Policy: ${settings.siteUrl}${pageHref(REFERENCE_LOCALE, 'vulnerability-disclosure')}`);
    lines.push(`Canonical: ${settings.siteUrl}/.well-known/security.txt`);
  }
  return `${lines.join('\n')}\n`;
}

export function renderSite(settings: SiteSettings, assets: Assets): OutputFile[] {
  const files: OutputFile[] = [
    { file: 'index.html', body: multilingual(settings, assets, 'root') },
    { file: '404.html', body: multilingual(settings, assets, 'notFound') },
    { file: 'robots.txt', body: robotsTxt(settings) },
  ];
  for (const l of LOCALES) {
    for (const p of PAGE_IDS) {
      files.push({ file: `${l.code}/${PAGE_PATHS[p]}index.html`, body: renderPage(settings, assets, l.code, p) });
    }
  }
  const sitemap = sitemapXml(settings);
  if (sitemap) files.push({ file: 'sitemap.xml', body: sitemap });
  const security = securityTxt(settings);
  if (security) files.push({ file: '.well-known/security.txt', body: security });
  return files;
}
