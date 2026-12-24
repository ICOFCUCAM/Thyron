/**
 * Structured data for search engines (schema.org, as JSON-LD): the
 * organisation and the website on every page, and the page's breadcrumb
 * trail. Only facts the site already states: no address, no logo file, no
 * ratings, no FAQ (the site has no FAQ page). Addresses are absolute when the
 * site URL is configured, otherwise paths.
 */
import type { SiteSettings } from './config';
import type { Messages } from './i18n';
import { LOCALES, pageHref, trail, type PageId } from './site';

const url = (settings: SiteSettings, path: string) => (settings.siteUrl ? `${settings.siteUrl}${path}` : path);

export function organization(settings: SiteSettings, messages: Messages) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': url(settings, '/#organization'),
    name: 'THYRON',
    url: url(settings, '/'),
    slogan: messages.common.tagline,
    description: messages.common.positioning,
  };
}

export function website(settings: SiteSettings, messages: Messages) {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': url(settings, '/#website'),
    name: 'THYRON',
    url: url(settings, '/'),
    description: messages.pages.home.meta.description,
    inLanguage: LOCALES.map((l) => l.code),
    publisher: { '@id': url(settings, '/#organization') },
  };
}

export function breadcrumbList(settings: SiteSettings, messages: Messages, locale: string, page: PageId) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: trail(page).map((p, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: messages.common.nav[p],
      item: url(settings, pageHref(locale, p)),
    })),
  };
}

export function pageStructuredData(settings: SiteSettings, messages: Messages, locale: string, page: PageId): unknown[] {
  const data: unknown[] = [organization(settings, messages), website(settings, messages)];
  if (page !== 'home') data.push(breadcrumbList(settings, messages, locale, page));
  return data;
}
