# THYRON brand identity (interim)

| Field | Value |
|---|---|
| Status | Approved (owner decision D-41, 2026-12-24); interim until a brand designer's refinement, if any |
| Date | 2026-12-24 |
| Milestone | M20, brand and experience (D-40) |
| Author | THYRON engineering. The owner chose an interim identity first; a brand designer may refine it later |

![Brand board](brand-board.png)

## 1. Idea

THYRON is institutional intelligence infrastructure, and its line is **Intelligence Before Impact**. The identity should feel calm, exact and sovereign: the look of a trusted public institution, combined with the precision of a modern command centre.

- **Ink:** deep navy-black, for authority.
- **Aurum:** one signature gold, for the signal.
- **Meridian:** a clear blue, for action.

## 2. Logo

Files are in [logo/](logo/). Every file is SVG, and the wordmark is converted to outlines, so it never depends on an installed font.

| File | Use |
|---|---|
| `thyron-lockup.svg`, `thyron-lockup-on-dark.svg` | Primary logo: the mark and wordmark side by side |
| `thyron-mark.svg`, `thyron-mark-on-dark.svg` | The mark alone, for tight spaces, avatars and the app header |
| `thyron-wordmark.svg`, `thyron-wordmark-on-dark.svg` | The wordmark alone, where the mark already appears nearby |
| `favicon.svg` | Browser tab icon, legible at 16 px |
| `app-icon.svg` | Phone, desktop and installable-app icon, 512 px |

- **The mark.** A rising gold arc above a white horizon bar, together forming the T of THYRON, on a rounded ink tile. It shows the signal seen above the horizon, before it reaches land.
- **Wordmark.** IBM Plex Sans SemiBold in capitals, tracked +16%.
- **Clear space.** Leave space equal to the arc's height on every side.
- **Never:** recolour the arc in anything but Aurum, stretch or rotate the logo, add effects, or place it on busy images.

## 3. Colour

The values are in [palette.json](palette.json), which the design tokens will be generated from.

| Family | Role |
|---|---|
| Ink 950–600 | Dark-theme backgrounds and surfaces; light-theme text and primary buttons |
| Aurum 200–700 | The signature gold: the brand arc, the active navigation item, the primary button on dark, highlights. Never body text on white |
| Meridian 300–700 | Links and focus rings |
| Neutral | Light-theme backgrounds, borders and secondary text |
| Success, warning, danger | Status, always together with an icon or a word, never colour alone |

**Contrast.** Every text pairing used by the themes meets WCAG 2.2 AA: at least 4.5:1 for text, and 3:1 for borders, icons and chart marks. Each pairing and its ratio is on the brand board and in `palette.json`.

**Charts** have separate palettes for light and dark themes, eight colours each.
- They start from Meridian and Aurum, and each colour reaches at least 3:1 against its theme's background.
- The other colours were chosen by a search that keeps every pair apart under simulated protanopia, deuteranopia and tritanopia. The smallest colour difference is ΔE 18.5 in light and 22.4 in dark.
- Charts still label lines directly, and every chart has a data table behind it.

## 4. Typography

| Face | Use | Licence |
|---|---|---|
| IBM Plex Sans (400, 500, 600, 700) | Headings, text, buttons, numbers in tabular form | SIL Open Font License 1.1 |
| IBM Plex Sans Arabic, and the other Plex script families | Arabic and other scripts in the same design | SIL Open Font License 1.1 |
| IBM Plex Mono (400, 500) | Codes, hashes, identifiers, timestamps | SIL Open Font License 1.1 |
| Noto Sans (matching script) | Scripts Plex does not cover | SIL Open Font License 1.1 |

The fonts are free to use, embed and serve from THYRON's own servers, with no purchase needed and no third-party font service.

This partly settles the M20 typeface-licence decision. Before each launch country, its scripts still need checking against Plex and Noto.

## 5. Icons

The icon set is **Lucide** (ISC licence): about 1,500 icons in one stroke style, 1.5 px at 24 px. Each module has its own icon, used in navigation, page titles and empty states.

| Module | Icon |
|---|---|
| Overview | `layout-dashboard` |
| Monitoring | `radar` |
| Incidents | `siren` |
| Cases | `folder-search` |
| Evidence | `file-check-2` |
| Communications | `megaphone` |
| Compliance | `shield-check` |
| Legal and authorisations | `scale` |
| People | `users` |

## 6. Motion and voice

- **Motion.** Movement is short and purposeful: 120–200 ms with ease-out, for entrances, state changes and feedback. There are no decorative loops, and every animation stops when the user's system asks for reduced motion.
- **Voice.** Calm, exact and confident, never hype. Say what THYRON does and what it refuses to do. Use only real customers, figures and certifications.

## 7. Product preview

![Product preview, dark theme, example data](product-preview-dark.png)

This is the M20 application shell, using the identity on example data. Building it is the next M20 workstream. It shows:
- a side navigation with module icons, and the active item marked in Aurum;
- a workspace switcher;
- global search with Ctrl K;
- a notification bell with an unread count;
- KPI tiles with sparklines;
- a trend chart with an annotation;
- an incident timeline.

## 8. After approval

- [x] 1. Generate the design-token package from `palette.json`, with light, dark and high-contrast themes, and replace `packages/ui/src/themes/provisional.css`. Done in M20: `packages/ui/scripts/theme.mjs` writes `packages/ui/src/themes/thyron.css` from the palette (a test fails if they differ), with the chart colours as `--thy-chart-1..8`, a comfortable and a compact density, and the contrast test over every pairing above.
- [x] 2. Serve the Plex fonts from the apps and the website, subset per script. Done in M20: `@fontsource` packages, woff2 files per script with `unicode-range`, bundled by each build (`packages/ui/src/fonts.css`, `apps/web/scripts/build.mjs`); no font service.
- [x] 3. Put the favicon and app icons in every application and the website. Done in M20: `packages/ui/brand/icons` (favicon, app icon, PNG at 192, 512, maskable 512 and Apple 180, drawn from `logo/`), the website's `public/favicon.svg` and social card; the logo as components (`LogoMark`, `LogoWordmark`, `LogoLockup`) and the Lucide icons behind `Icon`, with the module icons of §5 in `MODULE_ICONS`.
- [x] 4. Then build the application shell, dashboards and website of M20 on the tokens. Done in M20 ([ADR-0045](../spec/adr/0045-brand-and-experience.md)): the shell, the chart and map layer with the three dashboards, and the rebuilt website.
