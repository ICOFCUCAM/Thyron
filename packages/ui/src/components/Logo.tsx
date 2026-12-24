import type { ReactNode } from 'react';
import { cx } from './util.js';

/**
 * The THYRON logo (docs/brand/logo, BRAND.md §2), drawn from the brand
 * files' own geometry: the mark (a gold arc above a white horizon bar,
 * together the T, on a rounded ink tile), the outlined wordmark (no font
 * needed) and the lockup of both. test/logo.test.tsx holds the shapes and
 * colours to the SVG files.
 *
 * `variant`: "auto" (default) follows the theme (the --thy-logo-* tokens:
 * the on-light logo in light, the on-dark logo in dark and on high
 * contrast); "on-light" and "on-dark" fix the colours, for a surface whose
 * colour does not follow the theme.
 *
 * Every logo is an image named "THYRON" (the brand, in no language), unless
 * `decorative` hides it beside text that already says THYRON.
 */
export const BRAND_NAME = 'THYRON';

export type LogoVariant = 'auto' | 'on-light' | 'on-dark';

export interface LogoProps {
  variant?: LogoVariant;
  /** Height in CSS pixels; the width follows the logo's proportions. */
  height?: number;
  /** Hidden from assistive technology (the name is already given nearby). */
  decorative?: boolean;
  className?: string;
}

/** The colours of the brand files: thyron-mark.svg (on light) and thyron-mark-on-dark.svg. */
export const LOGO_COLOURS = {
  'on-light': { tile: '#0C1322', arc: '#E0A43A', bar: '#FFFFFF', word: '#0C1322' },
  'on-dark': { tile: '#1A2438', arc: '#E0A43A', bar: '#FFFFFF', word: '#FFFFFF' },
} as const;

/** The outlined wordmark (IBM Plex Sans SemiBold, tracked +16 %), from thyron-wordmark.svg, on a baseline at y = 0. */
export const WORDMARK_PATH = 'M22.2 -23.240000000000002H14.24V0.0H8.96V-23.240000000000002H1.04V-27.92H22.2ZM49.8 0.0V-11.8H38.160000000000004V0.0H32.88V-27.92H38.160000000000004V-16.44H49.8V-27.92H55.08V0.0ZM80.04 0.0H74.72V-10.96L65.16000000000001 -27.92H71.08000000000001L77.52000000000001 -16.12H77.60000000000001L83.88000000000001 -27.92H89.64L80.04 -11.0ZM105.0 -10.76V0.0H99.72V-27.92H112.32Q114.88 -27.92 116.72 -26.86Q118.56 -25.8 119.56 -23.86Q120.56 -21.92 120.56 -19.28Q120.56 -16.44 119.25999999999999 -14.34Q117.96 -12.24 115.36 -11.36L121.08 0.0H115.2L110.0 -10.76ZM105.0 -15.200000000000001H111.8Q112.84 -15.200000000000001 113.56 -15.580000000000002Q114.28 -15.96 114.68 -16.66Q115.08 -17.36 115.08 -18.36V-20.2Q115.08 -21.240000000000002 114.68 -21.92Q114.28 -22.6 113.56 -22.96Q112.84 -23.32 111.8 -23.32H105.0ZM143.64000000000001 0.48Q140.0 0.48 137.24 -1.1600000000000001Q134.48000000000002 -2.8000000000000003 132.98000000000002 -6.0200000000000005Q131.48000000000002 -9.24 131.48000000000002 -13.96Q131.48000000000002 -18.68 132.98000000000002 -21.9Q134.48000000000002 -25.12 137.24 -26.76Q140.0 -28.400000000000002 143.64000000000001 -28.400000000000002Q147.32 -28.400000000000002 150.06 -26.76Q152.8 -25.12 154.3 -21.9Q155.8 -18.68 155.8 -13.96Q155.8 -9.24 154.3 -6.0200000000000005Q152.8 -2.8000000000000003 150.06 -1.1600000000000001Q147.32 0.48 143.64000000000001 0.48ZM143.64000000000001 -4.2Q145.68 -4.2 147.14 -5.12Q148.6 -6.04 149.4 -7.74Q150.20000000000002 -9.44 150.20000000000002 -11.8V-16.12Q150.20000000000002 -18.52 149.4 -20.2Q148.6 -21.88 147.14 -22.799999999999997Q145.68 -23.72 143.64000000000001 -23.72Q141.68 -23.72 140.2 -22.799999999999997Q138.72 -21.88 137.9 -20.2Q137.08 -18.52 137.08 -16.12V-11.8Q137.08 -9.44 137.9 -7.74Q138.72 -6.04 140.2 -5.12Q141.68 -4.2 143.64000000000001 -4.2ZM183.96 0.0 175.56 -14.32 172.68 -20.12H172.56V-14.16V0.0H167.56V-27.92H173.36L181.76 -13.6L184.64 -7.8H184.76V-13.76V-27.92H189.76V0.0Z';

const VIEW = { mark: [64, 64], wordmark: [193, 30], lockup: [275, 64] } as const;

function colours(variant: LogoVariant) {
  return LOGO_COLOURS[variant === 'on-dark' ? 'on-dark' : 'on-light'];
}

function Mark({ variant }: { variant: LogoVariant }) {
  const c = colours(variant);
  return (
    <g>
      <rect className="thy-logo__tile" x="0" y="0" width="64" height="64" rx="15" fill={c.tile} />
      <path className="thy-logo__arc" d="M21 24.5a11 11 0 0 1 22 0" fill="none" stroke={c.arc} strokeWidth="5" strokeLinecap="round" />
      <rect className="thy-logo__bar" x="12" y="29" width="40" height="6" rx="3" fill={c.bar} />
      <rect className="thy-logo__bar" x="29" y="29" width="6" height="22" rx="3" fill={c.bar} />
    </g>
  );
}

function Word({ variant, x, y }: { variant: LogoVariant; x: number; y: number }) {
  return <path className="thy-logo__word" transform={`translate(${x},${y})`} d={WORDMARK_PATH} fill={colours(variant).word} />;
}

function LogoSvg({ kind, variant = 'auto', height, decorative, className, children }: LogoProps & { kind: keyof typeof VIEW; children: ReactNode }) {
  const [w, h] = VIEW[kind];
  const block = height ?? (kind === 'wordmark' ? 20 : 32);
  const a11y = decorative ? { 'aria-hidden': true as const } : { role: 'img', 'aria-label': BRAND_NAME };
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${w} ${h}`}
      width={Math.round((block * w) / h * 100) / 100}
      height={block}
      focusable="false"
      className={cx('thy-logo', `thy-logo--${kind}`, `thy-logo--${variant}`, className)}
      {...a11y}
    >
      {children}
    </svg>
  );
}

/** The mark alone: tight spaces, avatars, the application header. */
export function LogoMark(props: LogoProps) {
  return <LogoSvg kind="mark" {...props}><Mark variant={props.variant ?? 'auto'} /></LogoSvg>;
}

/** The wordmark alone, where the mark already appears nearby. */
export function LogoWordmark(props: LogoProps) {
  return <LogoSvg kind="wordmark" {...props}><Word variant={props.variant ?? 'auto'} x={0} y={29} /></LogoSvg>;
}

/** The primary logo: the mark and the wordmark side by side. */
export function LogoLockup(props: LogoProps) {
  const variant = props.variant ?? 'auto';
  return <LogoSvg kind="lockup" {...props}><Mark variant={variant} /><Word variant={variant} x={82} y={46} /></LogoSvg>;
}
