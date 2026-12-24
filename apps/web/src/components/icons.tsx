/**
 * Icons (Lucide, ISC licence; docs/brand/BRAND.md §5), rendered to inline SVG
 * at build time: nothing is loaded by the browser. Every icon here is
 * decorative (aria-hidden): the text beside it carries the meaning.
 * Which icon belongs to which page, capability and card is decided here only.
 */
import {
  Accessibility, Ban, BadgeCheck, Bell, BookOpen, Boxes, Briefcase, Building, Building2, CalendarClock, ChartColumn, Cloud,
  Cookie, Database, Eye, Factory, FileCheck2, FileText, FolderSearch, Gavel, Globe, Handshake, History, Info, Infinity as InfinityIcon,
  KeyRound, Landmark, LayoutDashboard, Layers, Library, ListChecks, Lock, Mail, Map, Megaphone, Network, Newspaper, Plug, Radar,
  Scale, ScrollText, Search, Server, ShieldAlert, ShieldCheck, Siren, Target, UserCheck, Users, Workflow, type LucideIcon,
} from 'lucide-react';
import type { PageId } from '../site';

export const ICONS = {
  Accessibility, Ban, BadgeCheck, Bell, BookOpen, Boxes, Briefcase, Building, Building2, CalendarClock, ChartColumn, Cloud,
  Cookie, Database, Eye, Factory, FileCheck2, FileText, FolderSearch, Gavel, Globe, Handshake, History, Info, Infinity: InfinityIcon,
  KeyRound, Landmark, LayoutDashboard, Layers, Library, ListChecks, Lock, Mail, Map, Megaphone, Network, Newspaper, Plug, Radar,
  Scale, ScrollText, Search, Server, ShieldAlert, ShieldCheck, Siren, Target, UserCheck, Users, Workflow,
} satisfies Record<string, LucideIcon>;
export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  const C = ICONS[name];
  return <C className="icon" size={size} strokeWidth={1.5} aria-hidden="true" focusable="false" />;
}

export const PAGE_ICON: Record<PageId, IconName> = {
  home: 'LayoutDashboard',
  platform: 'Layers',
  capabilities: 'Boxes',
  editions: 'ListChecks',
  deployment: 'Server',
  trust: 'ShieldCheck',
  'responsible-use': 'Scale',
  governance: 'Database',
  partners: 'Handshake',
  procurement: 'FileText',
  about: 'Info',
  contact: 'Mail',
  privacy: 'Lock',
  terms: 'ScrollText',
  accessibility: 'Accessibility',
  cookies: 'Cookie',
  'trust-centre': 'BadgeCheck',
  sectors: 'Building2',
  'sector-government': 'Landmark',
  'sector-regulators': 'Gavel',
  'sector-enterprise': 'Factory',
  'sector-agencies': 'Briefcase',
  'use-cases': 'Workflow',
  'use-case-disinformation': 'Newspaper',
  'use-case-crisis-communications': 'Megaphone',
  'use-case-staff-threats': 'ShieldAlert',
  'use-case-public-safety': 'Siren',
  'use-case-evidence': 'FileCheck2',
  glossary: 'BookOpen',
  'vulnerability-disclosure': 'ShieldAlert',
};

/** One icon per capability, keyed by the capability's section id on the capabilities page (BRAND.md §5 module icons). */
export const CAPABILITY_ICON: Record<string, IconName> = {
  'public-source-intelligence': 'Radar',
  'digital-threat-detection': 'ShieldAlert',
  'digital-crime-intelligence-support': 'FolderSearch',
  'media-and-information-monitoring': 'Newspaper',
  'digital-evidence-management': 'FileCheck2',
  'incident-management': 'Siren',
  'communications-operations': 'Megaphone',
  analytics: 'ChartColumn',
  'governance-and-audit': 'ShieldCheck',
  'integration-services': 'Plug',
};

/** Icons of section headings, keyed `page/section`. */
export const SECTION_ICON: Record<string, IconName> = {
  'home/decision': 'Workflow',
  'home/modules': 'Boxes',
  'home/never': 'Ban',
  'home/global': 'Globe',
  'home/engage': 'Target',
  'platform/architecture': 'Network',
  'trust-centre/status': 'Bell',
  'trust-centre/certifications': 'BadgeCheck',
  'trust-centre/disclosure': 'ShieldAlert',
  'trust-centre/documents': 'FileText',
  ...Object.fromEntries(Object.entries(CAPABILITY_ICON).map(([id, icon]) => [`capabilities/${id}`, icon])),
};

/** Icons of cards, in card order, keyed `page/section`. */
export const CARD_ICONS: Record<string, readonly IconName[]> = {
  'home/decision': ['Radar', 'Bell', 'Siren', 'Megaphone', 'History'],
  'home/purpose': ['Eye', 'Map', 'Users', 'ScrollText'],
  'home/markets': ['Landmark', 'Building2', 'Briefcase'],
  'home/deployment': ['Cloud', 'Server', 'Network', 'KeyRound'],
  'platform/planes': ['Globe', 'Map', 'Building2', 'Radar', 'Server'],
  'trust/controls': ['Boxes', 'UserCheck', 'Lock', 'KeyRound', 'History', 'FileCheck2'],
  'editions/editions': ['Building', 'Building2', 'Briefcase', 'Landmark', 'ShieldCheck'],
  'editions/licensing': ['CalendarClock', 'Infinity'],
  'procurement/routes': ['FileText', 'Handshake', 'Library'],
  'about/idea': ['Eye', 'Map', 'Users'],
};

/** Icons of the platform diagram's nodes. */
export const DIAGRAM_ICON: Record<'control' | 'national' | 'hybrid' | 'sovereign', IconName> = {
  control: 'Globe',
  national: 'Server',
  hybrid: 'Network',
  sovereign: 'KeyRound',
};
