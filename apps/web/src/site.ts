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
  'trust-centre',
  'sectors',
  'sector-government',
  'sector-regulators',
  'sector-enterprise',
  'sector-agencies',
  'use-cases',
  'use-case-disinformation',
  'use-case-crisis-communications',
  'use-case-staff-threats',
  'use-case-public-safety',
  'use-case-evidence',
  'glossary',
  'vulnerability-disclosure',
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
  'trust-centre': 'trust-centre/',
  sectors: 'sectors/',
  'sector-government': 'sectors/government/',
  'sector-regulators': 'sectors/regulators/',
  'sector-enterprise': 'sectors/enterprise/',
  'sector-agencies': 'sectors/agencies/',
  'use-cases': 'use-cases/',
  'use-case-disinformation': 'use-cases/disinformation-response/',
  'use-case-crisis-communications': 'use-cases/crisis-communications/',
  'use-case-staff-threats': 'use-cases/threats-to-staff/',
  'use-case-public-safety': 'use-cases/public-safety-information/',
  'use-case-evidence': 'use-cases/evidence-for-proceedings/',
  glossary: 'glossary/',
  'vulnerability-disclosure': 'trust-centre/vulnerability-disclosure/',
};

/** The language used when none of the visitor's preferred languages is a site language: the reference version. */
export const REFERENCE_LOCALE = 'en';

/**
 * Breadcrumb parents. A page not listed here sits directly below the home
 * page. The trail is Home › parent › page.
 */
export const PARENT: Partial<Record<PageId, PageId>> = {
  trust: 'trust-centre',
  'responsible-use': 'trust-centre',
  governance: 'trust-centre',
  'vulnerability-disclosure': 'trust-centre',
  'sector-government': 'sectors',
  'sector-regulators': 'sectors',
  'sector-enterprise': 'sectors',
  'sector-agencies': 'sectors',
  'use-case-disinformation': 'use-cases',
  'use-case-crisis-communications': 'use-cases',
  'use-case-staff-threats': 'use-cases',
  'use-case-public-safety': 'use-cases',
  'use-case-evidence': 'use-cases',
};

/** The breadcrumb trail of a page, from the home page to the page itself. */
export function trail(page: PageId): PageId[] {
  if (page === 'home') return ['home'];
  const parent = PARENT[page];
  return parent ? ['home', parent, page] : ['home', page];
}

/** Related-content blocks at the end of each page (pages that exist, never the page itself). */
export const RELATED: Record<PageId, readonly PageId[]> = {
  home: [],
  platform: ['deployment', 'capabilities', 'trust-centre'],
  capabilities: ['use-cases', 'editions', 'responsible-use'],
  editions: ['capabilities', 'deployment', 'procurement'],
  deployment: ['platform', 'governance', 'editions'],
  trust: ['governance', 'responsible-use', 'deployment'],
  'responsible-use': ['trust', 'governance', 'capabilities'],
  governance: ['trust', 'deployment', 'responsible-use'],
  partners: ['procurement', 'deployment', 'contact'],
  procurement: ['editions', 'contact', 'partners'],
  about: ['platform', 'responsible-use', 'contact'],
  contact: ['procurement', 'editions', 'trust-centre'],
  privacy: ['cookies', 'terms', 'contact'],
  terms: ['privacy', 'accessibility', 'cookies'],
  accessibility: ['privacy', 'terms', 'contact'],
  cookies: ['privacy', 'terms', 'trust'],
  'trust-centre': ['deployment', 'procurement', 'contact'],
  sectors: ['use-cases', 'editions', 'procurement'],
  'sector-government': ['editions', 'deployment', 'use-case-public-safety'],
  'sector-regulators': ['responsible-use', 'use-case-evidence', 'editions'],
  'sector-enterprise': ['use-case-staff-threats', 'deployment', 'editions'],
  'sector-agencies': ['partners', 'editions', 'governance'],
  'use-cases': ['sectors', 'capabilities', 'responsible-use'],
  'use-case-disinformation': ['use-case-crisis-communications', 'capabilities', 'responsible-use'],
  'use-case-crisis-communications': ['use-case-disinformation', 'use-case-public-safety', 'capabilities'],
  'use-case-staff-threats': ['use-case-evidence', 'trust', 'capabilities'],
  'use-case-public-safety': ['use-case-crisis-communications', 'sector-government', 'capabilities'],
  'use-case-evidence': ['governance', 'sector-regulators', 'trust'],
  glossary: ['platform', 'deployment', 'responsible-use'],
  'vulnerability-disclosure': ['trust', 'trust-centre', 'contact'],
};

/** Pages whose text is a draft awaiting legal review: they carry a visible draft banner. */
export const DRAFT_PAGES: ReadonlySet<PageId> = new Set<PageId>(['privacy', 'terms', 'accessibility', 'cookies', 'vulnerability-disclosure']);

/** Main navigation, in order. */
export const MAIN_NAV: readonly PageId[] = ['platform', 'capabilities', 'sectors', 'use-cases', 'editions', 'deployment', 'trust-centre', 'procurement'];

/** The header's call to action: the contact page's demonstration section. */
export const HEADER_CTA = { page: 'contact', hash: 'demonstration' } as const satisfies { page: PageId; hash: string };

/** Footer navigation groups (group label key in common.footerGroups). */
export type FooterGroup = 'platform' | 'sectors' | 'useCases' | 'trust' | 'company' | 'legal';
export const FOOTER_NAV: readonly { group: FooterGroup; pages: readonly PageId[] }[] = [
  { group: 'platform', pages: ['platform', 'capabilities', 'editions', 'deployment', 'glossary'] },
  { group: 'sectors', pages: ['sectors', 'sector-government', 'sector-regulators', 'sector-enterprise', 'sector-agencies'] },
  { group: 'useCases', pages: ['use-cases', 'use-case-disinformation', 'use-case-crisis-communications', 'use-case-staff-threats', 'use-case-public-safety', 'use-case-evidence'] },
  { group: 'trust', pages: ['trust-centre', 'trust', 'responsible-use', 'governance', 'vulnerability-disclosure'] },
  { group: 'company', pages: ['about', 'partners', 'procurement', 'contact'] },
  { group: 'legal', pages: ['privacy', 'terms', 'accessibility', 'cookies'] },
];

/** The date of the current text of the draft legal pages (a calendar date, ISO 8601). */
export const LEGAL_DRAFT_DATE = '2026-12-23';

/** Draft pages whose text is dated otherwise (M22: the vulnerability disclosure policy). */
export const DRAFT_DATES: Partial<Record<PageId, string>> = { 'vulnerability-disclosure': '2026-12-24' };

export function pageHref(locale: string, page: PageId): string {
  return `/${locale}/${PAGE_PATHS[page]}`;
}

export function isPageId(value: string): value is PageId {
  return (PAGE_IDS as readonly string[]).includes(value);
}

/** Pages whose hero carries the development-status line (the footer carries it on every page). */
export const STATUS_LINE_PAGES: ReadonlySet<PageId> = new Set<PageId>([
  'home', 'platform', 'capabilities', 'editions', 'deployment', 'trust', 'trust-centre', 'sectors', 'use-cases',
  'sector-government', 'sector-regulators', 'sector-enterprise', 'sector-agencies',
  'use-case-disinformation', 'use-case-crisis-communications', 'use-case-staff-threats', 'use-case-public-safety', 'use-case-evidence',
]);
