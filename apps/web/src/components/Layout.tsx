import type { ReactNode } from 'react';
import palette from '../../../../docs/brand/palette.json';
import type { SiteSettings } from '../config';
import { format, type Messages } from '../i18n';
import { FOOTER_NAV, HEADER_CTA, LOCALES, MAIN_NAV, PAGE_PATHS, PARENT, pageHref, type Locale, type PageId } from '../site';
import { Icon } from './icons';
import { SiteBrand } from './SiteBrand';

export interface Assets {
  css: string;
  favicon: string;
  ogImage: string;
  /** Font files worth preloading per writing system. */
  fonts: { latin: string; arabic: string };
}

export interface PageContext {
  locale: Locale;
  messages: Messages;
  settings: SiteSettings;
  assets: Assets;
}

export function absolute(settings: SiteSettings, path: string): string | undefined {
  return settings.siteUrl ? `${settings.siteUrl}${path}` : undefined;
}

/**
 * Structured data (JSON-LD). A data block, not a script: browsers never run it,
 * so the site's script-src 'none' policy is unchanged. "<" is escaped so the
 * text can never close the element.
 */
function JsonLd({ data }: { data: unknown[] }) {
  const json = JSON.stringify(data.length === 1 ? data[0] : { '@context': 'https://schema.org', '@graph': data })
    .replace(/</g, '\\u003c');
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}

/** The document head shared by every page. `path` is the page's own path; `alternates` maps hreflang to path. */
export function Head(props: {
  ctx: Pick<PageContext, 'settings' | 'assets'>;
  title: string;
  description: string;
  path: string;
  alternates?: { hreflang: string; path: string }[];
  preload: 'latin' | 'arabic' | 'both';
  index?: boolean;
  structuredData?: unknown[];
  /** Extra head elements (the static root's redirect). */
  extra?: ReactNode;
}) {
  const { settings, assets } = props.ctx;
  const canonical = absolute(settings, props.path);
  const ogImage = absolute(settings, assets.ogImage);
  const indexable = settings.indexing && props.index !== false;
  const fonts = props.preload === 'both' ? [assets.fonts.latin, assets.fonts.arabic] : [assets.fonts[props.preload]];
  return (
    <head>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      {props.extra}
      <title>{props.title}</title>
      <meta name="description" content={props.description} />
      <meta name="robots" content={indexable ? 'index, follow' : 'noindex, nofollow'} />
      <meta name="color-scheme" content="light" />
      <meta name="theme-color" content={palette.palette.ink['950']} />
      {canonical && <link rel="canonical" href={canonical} />}
      {props.alternates?.map((a) => (
        <link key={a.hreflang} rel="alternate" hrefLang={a.hreflang} href={absolute(settings, a.path) ?? a.path} />
      ))}
      <meta property="og:type" content="website" />
      <meta property="og:site_name" content="THYRON" />
      <meta property="og:title" content={props.title} />
      <meta property="og:description" content={props.description} />
      {canonical && <meta property="og:url" content={canonical} />}
      {ogImage && <meta property="og:image" content={ogImage} />}
      {ogImage && <meta property="og:image:width" content="1200" />}
      {ogImage && <meta property="og:image:height" content="630" />}
      {ogImage && <meta property="og:image:alt" content="THYRON — Intelligence Before Impact" />}
      <meta name="twitter:card" content={ogImage ? 'summary_large_image' : 'summary'} />
      <meta name="twitter:title" content={props.title} />
      <meta name="twitter:description" content={props.description} />
      {fonts.map((f) => <link key={f} rel="preload" href={f} as="font" type="font/woff2" crossOrigin="anonymous" />)}
      <link rel="stylesheet" href={assets.css} />
      <link rel="icon" href={assets.favicon} type="image/svg+xml" />
      {props.structuredData && props.structuredData.length > 0 && <JsonLd data={props.structuredData} />}
    </head>
  );
}

/** The tagline stays in English in every language; it is marked as English for screen readers. */
export function taglineLang(ctx: PageContext): string | undefined {
  return ctx.locale.code === 'en' ? undefined : 'en';
}

/** Main navigation. The current page is marked "page"; the section a sub-page belongs to is marked "true". */
function NavLinks({ ctx, current }: { ctx: PageContext; current: PageId }) {
  const c = ctx.messages.common;
  const section = PARENT[current];
  return (
    <ul>
      {MAIN_NAV.map((p) => (
        <li key={p}>
          <a href={pageHref(ctx.locale.code, p)} aria-current={p === current ? 'page' : p === section ? 'true' : undefined}>{c.nav[p]}</a>
        </li>
      ))}
    </ul>
  );
}

function LanguageChooser({ ctx, current }: { ctx: PageContext; current: PageId }) {
  return (
    <nav className="languages" aria-label={ctx.messages.common.languageLabel}>
      <Icon name="Globe" size={16} />
      <ul>
        {LOCALES.map((l) => (
          <li key={l.code}>
            <a
              href={`/${l.code}/${PAGE_PATHS[current]}`}
              lang={l.code}
              hrefLang={l.code}
              aria-current={l.code === ctx.locale.code ? 'true' : undefined}
            >
              {l.name}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function HeaderCta({ ctx }: { ctx: PageContext }) {
  return (
    <a className="button button-gold header-cta" href={`${pageHref(ctx.locale.code, HEADER_CTA.page)}#${HEADER_CTA.hash}`}>
      {ctx.messages.common.cta}
    </a>
  );
}

export function SiteHeader({ ctx, current }: { ctx: PageContext; current: PageId }) {
  const c = ctx.messages.common;
  return (
    <header className="site-header">
      <div className="utility-bar">
        <div className="container utility-row">
          <span className="utility-positioning">{c.positioning}</span>
          <LanguageChooser ctx={ctx} current={current} />
        </div>
      </div>
      <div className="container header-row">
        <SiteBrand href={pageHref(ctx.locale.code, 'home')} tagline={c.tagline} taglineLang={taglineLang(ctx)} />
        <nav className="nav-wide" aria-label={c.mainNavLabel}>
          <NavLinks ctx={ctx} current={current} />
        </nav>
        <HeaderCta ctx={ctx} />
        <details className="nav-narrow">
          <summary>{c.menu}</summary>
          <nav aria-label={c.mainNavLabel}>
            <NavLinks ctx={ctx} current={current} />
            <p className="nav-cta"><HeaderCta ctx={ctx} /></p>
          </nav>
        </details>
      </div>
    </header>
  );
}

/** The development-status line: discreet, always visible, and the same truthful text everywhere. */
export function StatusLine({ ctx, tone }: { ctx: PageContext; tone: 'dark' | 'light' }) {
  const c = ctx.messages.common;
  return (
    <p className={`status-line status-line-${tone}`} role="note">
      <span className="status-line-label"><span className="status-dot" aria-hidden="true" />{c.statusLabel}</span>
      <span className="status-line-text">{c.developmentNotice}</span>
    </p>
  );
}

export function SiteFooter({ ctx }: { ctx: PageContext }) {
  const c = ctx.messages.common;
  const year = ctx.settings.buildDate.slice(0, 4);
  return (
    <footer className="site-footer">
      <div className="container">
        <div className="footer-top">
          <div className="footer-brand">
            <SiteBrand variant="footer" tagline={c.tagline} taglineLang={taglineLang(ctx)} />
            <p className="footer-positioning">{c.positioning}</p>
            <p className="footer-cta"><HeaderCta ctx={ctx} /></p>
          </div>
          <nav className="footer-nav" aria-label={c.footerNavLabel}>
            {FOOTER_NAV.map((g) => (
              <div key={g.group} className="footer-group">
                <h2 className="footer-heading">{c.footerGroups[g.group]}</h2>
                <ul>
                  {g.pages.map((p) => (
                    <li key={p}><a href={pageHref(ctx.locale.code, p)}>{c.nav[p]}</a></li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <div className="footer-notes">
          <StatusLine ctx={ctx} tone="dark" />
          <p>{c.translationNote}</p>
          <p>{format(c.copyright, { year })} {c.proprietaryNote}</p>
        </div>
      </div>
    </footer>
  );
}

export function Document(props: { lang: string; dir: 'ltr' | 'rtl'; head: ReactNode; children: ReactNode }) {
  return (
    <html lang={props.lang} dir={props.dir}>
      {props.head}
      <body>{props.children}</body>
    </html>
  );
}
