import {
  Activity, BadgeCheck, BellRing, Building2, CalendarDays, ChartLine, ClipboardList, Database, FileCheck, FileText, FolderSearch, Globe, Handshake,
  Image, Inbox, Landmark, LayoutGrid, LayoutTemplate, MessagesSquare, Network, Radar, RefreshCw, Search, Send, Settings, Share2, ShieldCheck, Siren, SlidersHorizontal, Sparkles, Stamp, Tags, UserCheck, Users,
  type LucideIcon,
} from 'lucide-react';

/**
 * The module icons of the side navigation, by name, so applications never
 * import an icon library themselves. The icons are decorative: the label
 * next to them (or, collapsed, the link's accessible name) says what they
 * are. At merge these move onto the shared `Icon` wrapper.
 */
export const SHELL_ICONS = {
  dashboard: LayoutGrid,
  content: FileText,
  publishing: Send,
  accounts: Share2,
  analytics: ChartLine,
  incidents: Siren,
  intelligence: Radar,
  cases: FolderSearch,
  evidence: FileCheck,
  compliance: ShieldCheck,
  settings: Settings,
  structure: Network,
  people: Users,
  calendar: CalendarDays,
  licence: BadgeCheck,
  notifications: BellRing,
  countries: Globe,
  registries: Database,
  tenants: Building2,
  registrations: ClipboardList,
  partners: Handshake,
  finance: Landmark,
  priceCatalogue: Tags,
  renewals: RefreshCw,
  approvers: UserCheck,
  operations: Activity,
  controls: SlidersHorizontal,
  ai: Sparkles,
  empty: Inbox,
  search: Search,
  // M21: content studio and media.
  media: Image,
  templates: LayoutTemplate,
  inbox: MessagesSquare,
  approvals: Stamp,
} satisfies Record<string, LucideIcon>;

export type ShellIconName = keyof typeof SHELL_ICONS;

/** A module icon, hidden from assistive technology. */
export function ShellIcon({ name, className }: { name: ShellIconName; className?: string }) {
  const Icon = SHELL_ICONS[name];
  return <Icon aria-hidden="true" focusable="false" className={className ?? 'thy-shell-icon'} size={20} strokeWidth={1.75} />;
}
