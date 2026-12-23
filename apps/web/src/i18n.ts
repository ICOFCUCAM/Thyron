/**
 * Message catalogues: one JSON file per language in src/messages, all with the
 * same structure (test/i18n.test.ts checks every key in every language). A
 * translator works on the JSON files only. Text may hold {placeholders}; the
 * renderer fills them in.
 */
import ar from './messages/ar.json';
import en from './messages/en.json';
import fr from './messages/fr.json';
import type { PageId } from './site';

/** Badges for capabilities that are not complete. Values are codes, the same in every language. */
export type Status = 'in_development' | 'planned';

export interface Link { page: PageId; label: string }
export interface Card { title: string; body: string; status?: Status; items?: string[] }
export interface ListBlock { heading: string; items: string[] }
export interface Table { caption: string; head: string[]; rows: string[][] }
/** Text that depends on a build-time setting: `set` when it is configured ({value} is the setting), `unset` otherwise. */
export interface Dynamic { setting: 'enquiryEmail' | 'securityContact'; set: string[]; unset: string[] }

export interface Section {
  id: string;
  heading: string;
  status?: Status;
  tone?: 'dark' | 'muted';
  paragraphs?: string[];
  dynamic?: Dynamic;
  lists?: ListBlock[];
  cards?: Card[];
  table?: Table;
  note?: string;
  links?: Link[];
}

export interface PageMessages {
  meta: { title: string; description: string };
  hero: { eyebrow?: string; heading: string; lead: string; actions?: Link[] };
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
  footerGroups: { platform: string; trust: string; company: string; legal: string };
  status: Record<Status, string>;
  developmentNotice: string;
  translationNote: string;
  draftBanner: string;
  draftDated: string;
  copyright: string;
  proprietaryNote: string;
  notFound: { title: string; heading: string; body: string; homeLink: string };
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
