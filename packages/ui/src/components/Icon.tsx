import type { LucideIcon } from 'lucide-react';
import { FileCheckCorner, FolderSearch, LayoutDashboard, Megaphone, Radar, Scale, ShieldCheck, Siren, Users } from 'lucide-react';
import { cx } from './util.js';

/**
 * THYRON's one icon system (BRAND.md §5): the Lucide set (lucide-react, ISC
 * licence) in one stroke style, 1.5 px at 24 px, coloured by the text
 * around it (currentColor).
 *
 * Decorative by default (aria-hidden), because an icon normally sits beside
 * a word that says the same. Give `label` (already translated) when the
 * icon stands alone: it becomes an image with that name.
 *
 *   import { Radar } from 'lucide-react';
 *   <Icon icon={Radar} />                    beside text
 *   <Icon icon={Radar} label={t('...')} />   on its own
 */
export interface IconProps {
  icon: LucideIcon;
  /** The accessible name; without it the icon is hidden from assistive technology. */
  label?: string;
  /** Size in CSS pixels (default 20: text and navigation; 16 small, 24 page titles, 32 to 48 empty states). */
  size?: number;
  /** Mirror in right-to-left text (arrows and chevrons that point along the reading direction). */
  directional?: boolean;
  className?: string;
}

export const ICON_STROKE_WIDTH = 1.5;

export function Icon({ icon: Glyph, label, size = 20, directional = false, className }: IconProps) {
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true as const };
  return (
    <Glyph
      size={size}
      strokeWidth={ICON_STROKE_WIDTH}
      focusable="false"
      className={cx('thy-icon', directional && 'thy-icon--directional', className)}
      {...a11y}
    />
  );
}

/**
 * The icon of each THYRON module (BRAND.md §5), in one place: navigation,
 * page titles and empty states take them from here. (Lucide renamed
 * `file-check-2` to `file-check-corner`; the drawing is the same.)
 */
export const MODULE_ICONS = {
  overview: LayoutDashboard,
  monitoring: Radar,
  incidents: Siren,
  cases: FolderSearch,
  evidence: FileCheckCorner,
  communications: Megaphone,
  compliance: ShieldCheck,
  legal: Scale,
  people: Users,
} as const satisfies Record<string, LucideIcon>;

export type ModuleKey = keyof typeof MODULE_ICONS;

/** The icon of a module, decorative unless labelled. */
export function ModuleIcon({ module, ...rest }: Omit<IconProps, 'icon'> & { module: ModuleKey }) {
  return <Icon icon={MODULE_ICONS[module]} {...rest} />;
}
