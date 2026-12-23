/**
 * The site map: languages and pages. Every page exists in every language,
 * under /<language>/<path>. No language is the default: the root page (/)
 * lets the visitor choose, and is the x-default alternate for search engines.
 * Languages are listed without a region, so no country is implied.
 */

export interface Locale {
  /** BCP 47 language tag, without a region. */
  code: string;
  /** Writing direction. */
  dir: 'ltr' | 'rtl';
  /** The language's own name, shown in the language chooser. */
  name: string;
  /**
   * The locale used to format dates. English uses en-001 (English for the
   * world, no country) so that no country's conventions are the default.
   */
  intl: string;
}

export const LOCALES: readonly Locale[] = [
  { code: 'en', dir: 'ltr', name: 'English', intl: 'en-001' },
  { code: 'fr', dir: 'ltr', name: 'Français', intl: 'fr' },
  { code: 'ar', dir: 'rtl', name: 'العربية', intl: 'ar' },
];

export const PAGE_IDS = [
  'home',
  'platform',
  'capabilities',
  'editions',
  'deployment',
  'trust',
  'responsible-use',
  'governance',
  'partners',
  'procurement',
  'about',
  'contact',
  'privacy',
  'terms',
  'accessibility',
  'cookies',
] as const;

export type PageId = (typeof PAGE_IDS)[number];

/** The path of each page below its language prefix ('' is the language's home page). */
export const PAGE_PATHS: Record<PageId, string> = {
  home: '',
  platform: 'platform/',
  capabilities: 'capabilities/',
  editions: 'editions/',
  deployment: 'deployment/',
  trust: 'trust/',
  'responsible-use': 'responsible-use/',
  governance: 'governance/',
  partners: 'partners/',
  procurement: 'procurement/',
  about: 'about/',
  contact: 'contact/',
  privacy: 'legal/privacy/',
  terms: 'legal/terms/',
  accessibility: 'legal/accessibility/',
  cookies: 'legal/cookies/',
};

/** Pages whose text is a draft awaiting legal review: they carry a visible draft banner. */
export const DRAFT_PAGES: ReadonlySet<PageId> = new Set<PageId>(['privacy', 'terms', 'accessibility', 'cookies']);

/** Main navigation, in order. */
export const MAIN_NAV: readonly PageId[] = ['platform', 'capabilities', 'editions', 'deployment', 'trust', 'procurement', 'contact'];

/** Footer navigation groups (group label key in common.footerGroups). */
export const FOOTER_NAV: readonly { group: 'platform' | 'trust' | 'company' | 'legal'; pages: readonly PageId[] }[] = [
  { group: 'platform', pages: ['platform', 'capabilities', 'editions', 'deployment'] },
  { group: 'trust', pages: ['trust', 'responsible-use', 'governance'] },
  { group: 'company', pages: ['about', 'partners', 'procurement', 'contact'] },
  { group: 'legal', pages: ['privacy', 'terms', 'accessibility', 'cookies'] },
];

/** The date of the current text of the draft legal pages (a calendar date, ISO 8601). */
export const LEGAL_DRAFT_DATE = '2026-12-23';

export function pageHref(locale: string, page: PageId): string {
  return `/${locale}/${PAGE_PATHS[page]}`;
}

export function isPageId(value: string): value is PageId {
  return (PAGE_IDS as readonly string[]).includes(value);
}
