/**
 * Message catalogues: one JSON file per language in src/messages, all with the
 * same structure (test/i18n.test.ts checks every key in every language). A
 * translator works on the JSON files only. Text may hold {placeholders}; the
 * renderer fills them in.
 */
import ar from './messages/ar.json';
import en from './messages/en.json';
import fr from './messages/fr.json';
import type { FooterGroup, PageId } from './site';

/** Badges for capabilities that are not complete. Values are codes, the same in every language. */
export type Status = 'in_development' | 'planned';

/** A link to a page of the site, optionally to one of its sections (`hash`, a section id of that page). */
export interface Link { page: PageId; label: string; hash?: string }
export interface Card { title: string; body: string; status?: Status; items?: string[] }
export interface ListBlock { heading: string; items: string[] }
/**
 * A table. When its section also lists `capabilities`, the table gets one row
 * per capability after `rows`, under the group heading `moduleHeading`: the
 * capability's name and status (from the capabilities page) and its `body` in
 * every column.
 */
export interface Table { caption: string; head: string[]; rows: string[][]; moduleHeading?: string }
/**
 * A capability shown outside the capabilities page. `id` is the section id of
 * that capability on the capabilities page: its name and status are taken from
 * there (one place), and `body` says what it does in this context.
 */
export interface CapabilityRef { id: string; body: string }
export interface Term { term: string; definition: string }
/** The interactive platform diagram (layout "diagram"). Node ids are codes. */
export interface Diagram {
  hint: string;
  nodes: { id: 'control' | 'national' | 'hybrid' | 'sovereign'; title: string; kicker: string; body: string; items: string[] }[];
  flows: { national: string; hybrid: string; sovereign: string };
}
/** Text that depends on a build-time setting: `set` when it is configured ({value} is the setting), `unset` otherwise. */
export interface Dynamic { setting: 'enquiryEmail' | 'securityContact'; set: string[]; unset: string[] }

/**
 * How a section is laid out, when not as text, lists, cards and tables:
 * flow (numbered steps with a moving signal: cards are the steps), hub (links
 * shown as cards with the linked page's description), diagram (the platform
 * diagram), glossary (terms).
 */
export type Layout = 'flow' | 'hub' | 'diagram' | 'glossary';

export interface Section {
  id: string;
  heading: string;
  status?: Status;
  tone?: 'dark' | 'muted';
  layout?: Layout;
  /** A short line above the heading. */
  kicker?: string;
  capabilities?: CapabilityRef[];
  terms?: Term[];
  diagram?: Diagram;
  paragraphs?: string[];
  dynamic?: Dynamic;
  lists?: ListBlock[];
  cards?: Card[];
  table?: Table;
  note?: string;
  links?: Link[];
}

/** The home page's product illustration: a rendering of the workspace on example data. */
export interface Visual {
  caption: string;
  workspace: string;
  workspaceKind: string;
  title: string;
  subtitle: string;
  search: string;
  nav: string[];
  kpis: { label: string; value: string; note: string }[];
  chartTitle: string;
  chartNote: string;
  series: string[];
  annotation: string;
  timelineTitle: string;
  timelineRef: string;
  events: { title: string; note: string; time: string }[];
}

export interface PageMessages {
  meta: { title: string; description: string };
  hero: { eyebrow?: string; heading: string; lead: string; actions?: Link[] };
  visual?: Visual;
  sections: Section[];
}

export interface Common {
  siteName: string;
  tagline: string;
  positioning: string;
  skipToContent: string;
  menu: string;
  mainNavLabel: string;
  languageLabel: string;
  breadcrumbLabel: string;
  footerNavLabel: string;
  onThisPage: string;
  nav: Record<PageId, string>;
  footerGroups: Record<FooterGroup, string>;
  status: Record<Status, string>;
  /** Label of the development-status line in the hero. */
  statusLabel: string;
  developmentNotice: string;
  /** The header's call to action. */
  cta: string;
  relatedHeading: string;
  translationNote: string;
  draftBanner: string;
  draftDated: string;
  /** Approved summaries of independent security engagements (vulnerability disclosure page; shown only when there are any). */
  engagements: { heading: string; intro: string; byline: string; bylineOngoing: string; kinds: Record<'penetration_test' | 'bug_bounty' | 'other_assessment', string> };
  copyright: string;
  proprietaryNote: string;
  notFound: { title: string; heading: string; body: string; homeLink: string; suggestions: string };
  /** The static fallback at / (for hosts that do not run the site's server, which redirects by Accept-Language). */
  chooser: { title: string; description: string; heading: string; lead: string; enter: string };
}

export interface Messages {
  common: Common;
  pages: Record<PageId, PageMessages>;
}

export const CATALOGUES: Record<string, Messages> = {
  en: en as Messages,
  fr: fr as Messages,
  ar: ar as Messages,
};

export function messagesFor(locale: string): Messages {
  const m = CATALOGUES[locale];
  if (!m) throw new Error(`no message catalogue for ${locale}`);
  return m;
}

/** Replaces {name} placeholders with plain text. */
export function format(text: string, vars: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? vars[name]! : whole));
}

/** Formats a calendar date (YYYY-MM-DD) in the reader's language. The date has no time, so it is read and written as UTC. */
export function formatDate(isoDate: string, locale: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(y!, m! - 1, d!)));
}
