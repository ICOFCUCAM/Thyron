# @thyron/ui

The THYRON design system (M13, rebranded in M20): design tokens, the **THYRON theme** generated from the approved brand palette (`docs/brand/palette.json`, D-41), the self-hosted IBM Plex fonts, the logo and the Lucide icon set, and accessible React components that work right to left. Review them in the gallery: `npm run gallery -w packages/ui` (English, French and Arabic, light and dark, high contrast, comfortable and compact density, three example environments); `npm run build -w packages/ui` also writes the static gallery to `packages/ui/dist/gallery`. Screenshots: `docs/audit/2026-12-24/m20/`.

## Use

```tsx
import '@thyron/ui/styles.css';
import { AppShell, ThyronProvider, AuthProvider, SignInButton } from '@thyron/ui';

<ThyronProvider locale={resolveLocale(...)} catalogues={appCatalogues}>
  <AuthProvider auth={auth}>
    <AppShell navigation={nav} actions={<SignInButton />}>…</AppShell>
  </AuthProvider>
</ThyronProvider>
```

`ThyronProvider` sets `lang` and `dir` on the document. Components take already-translated labels from the application and use the design system's catalogue (`src/messages/*.json`, keys `ui.*`) for their own words; applications merge their catalogues over it.

Components: `LogoMark`, `LogoWordmark`, `LogoLockup` (see below), `Icon` and `ModuleIcon`, `AppShell` (the command-centre shell, below), `Button`, `Link`, `TextField`, `TextArea`, `Select`, `Checkbox`, `RadioGroup`, `Switch`, `DateField` (order and digits of the locale), `Form` with `ErrorSummary` and `useFormErrors` (problem-detail field errors bound to fields), `Table` with sorting, `useCursorPagination` and cards on narrow screens (`TableReflowProvider`), `EmptyState`, `Badge`, `StatusTag` (every status value of the contract has a label), `Dialog`, `ToastProvider`/`useToast`, `Tabs`, `Breadcrumbs`, `Card`, `Spinner`, `Skeleton`, `ErrorBoundary` (shows the problem's code and request id), `ConfirmAction` (asks for a reason of at least 5 characters), `SignInButton`, `SignOutButton`.

## Application shell (M20)

```tsx
<AppShell
  product={t('app.brand.product')}            // the wordmark's second word (ShellBrand)
  sections={[{ id: 'home', items: [{ href: '/', label: t('app.nav.dashboard'), current: true, icon: 'dashboard', shortcut: 'd' }] },
             { id: 'comms', label: t('app.nav.group.communications'), items: [...] }]}
  navigationLabel={t('app.nav.label')}
  workspace={<WorkspaceSwitcher label={…} value={id} options={…} onChange={…} description={…} />}
  notifications={<NotificationCenter … />}
  user={{ name, role: t(`app.role.${role}`), detail: workspaceName }}
  languages={{ value, options, onChange }}
  preferences={createPreferenceStore({ app: 'client-portal', subject })}  // @thyron/web-core
  commands={[{ id: 'new', label: t('app.content.new'), group: 'action', href: '/content/new' }]}
  onNavigate={(href) => navigate(href)}
>…</AppShell>
```

- **Side navigation** (`SideNav`): the brand (`ShellBrand`: the THYRON logo), the workspace switcher, section groups of links with a module icon (`ShellIcon`, names in `SHELL_ICONS`, lucide-react, decorative) and an accent inset bar on `aria-current="page"`. The foot button collapses it to icons (link names stay as accessible names and tooltips). The choice is remembered per person.
- **Top bar**: search (opens the palette; shows `Ctrl K` or `⌘ K`), the bell (`NotificationCenter`, unchanged behaviour, a badge with the unread count), and the **user menu** (`UserMenu`): name, role, language, theme (system / light / dark: sets `data-theme` on `<html>`, removed for system), density (comfortable / compact: sets `data-density`), keyboard shortcuts and sign out.
- **Preferences**: `useShellPreferences(store)` keeps `shell.nav`, `shell.theme`, `shell.density` (and the checklists) in the app's `PreferenceStore` from `@thyron/web-core` (`thyron.<app>.display.<subject>`; in memory when there is no subject or storage is refused). The design system itself never touches browser storage.
- **Command palette** (`CommandPalette`, Ctrl/⌘-K): the pages of the navigation (so only what the person may open), the app's `commands`, and safe actions (theme, density, language, shortcuts, sign out). ARIA combobox and listbox, grouped options, arrows / Page Up / Page Down / Ctrl+Home / Ctrl+End, Enter opens, Escape closes; focus is trapped and returns where it was; a live region announces the number of results. It searches pages and actions only: **records search arrives later** (there is no server-side search in the API yet).
- **Keyboard shortcuts** (`useShellShortcuts`, `ShortcutsSheet`): `g` then a navigation item's `shortcut` letter goes to that page (within 1.5 s), `?` shows the sheet, `/` opens search, Ctrl/⌘-K opens the palette. Single keys never fire while typing in a field, with a modifier, or while a modal dialog is open.
- **`PageHeader`**: breadcrumbs (from two crumbs), the page's one `h1` (focusable for route focus; `titleProps` for app hooks such as `data-page-title`), description, a primary action and other actions.
- **`readableCode` / `CodeLabel`**: an infrastructure code in plain language (`af-shared-1` → "Africa shared 1"), with the code itself in monospace and as the tooltip. Parts come from `ui.code.part.*`; an unknown code is shown as itself.
- **`FirstRunChecklist`**: a dismissible first-run checklist; each app passes the steps of the person's role (text in the app catalogue). Steps without a data source are ticked by the person; both the ticks and the dismissal are kept in the preference store.
- **`EmptyState`** takes an optional `icon` (a `ShellIconName`, or `false`); existing callers are unchanged.
- **`useFocusTrap(ref, active, { onEscape })`** is the trap the drawer and the palette use.
- New custom properties (each used with a fallback): `--thy-shell-nav-size` (16.5rem), `--thy-shell-nav-size-collapsed` (4.5rem), `--thy-shell-topbar-size` (4rem), `--thy-shell-elevation`. Styles: `src/components/shell.css` (logical properties only; right to left puts the navigation on the right and mirrors `thy-icon--directional` icons).
- The legacy props `navigation` (a flat list) and `actions` still work (the gallery uses them).

## Phones and tablets (mobile access, M15)

- `AppShell` turns its side navigation into a **drawer** below 48rem (phones, portrait tablets, or a window zoomed to 400 %), opened by the **Menu** button of the top bar (`aria-expanded`, `aria-controls`). The open drawer is a modal dialog: focus is trapped in it, the rest of the page is inert, Escape or the close button closes it and returns focus to the Menu button, and following a link, a change of current page or a wider window closes it.
- `Table` takes `reflow="scroll" | "cards"` (default `scroll`, or the nearest `TableReflowProvider`). `scroll` keeps the columns in a keyboard-scrollable region that never widens the page. `cards` turns each row into a card when the table itself is narrower than 36rem (a container query): each cell shows its column's name (from `data-label`, generated by the style sheet and kept out of the cell's text and the accessibility tree), sortable headers stay as buttons, and the table keeps explicit table roles for screen readers. A column whose header is not text can give `cardLabel`.
- Tokens: `--thy-safe-inline`, `--thy-safe-block-start` and `--thy-safe-block-end` (safe-area insets; the inline one is the same on both sides, so it is right in both directions), and `--thy-gutter`. On touch screens (`pointer: coarse`) controls, small buttons included, are 2.75rem high. Dialogs and toasts keep clear of the safe areas, and dialog buttons are full width on phones. Text is never enlarged by the browser on its own (`text-size-adjust`), and nothing disables zoom or fixes the orientation.
- `brand/`: the install settings (`pwa.mjs`: name THYRON, colours from the THYRON theme, the favicon; checked by `test/pwa.test.ts`) and the icons drawn from `docs/brand/logo` (`make-icons.mjs`: `icon.svg` and `favicon.svg` are the brand files, the PNG files at 192, 512, maskable 512 and Apple 180 are rendered from them by Chromium).
- The gallery shows the cards table next to the ordinary one; narrow the window to see both behaviours. `test/mobile.test.tsx` holds these rules; the narrow layout itself is checked in the browser by `tests/e2e/specs/*/mobile.spec.ts`.

## The THYRON theme (M20)

`src/themes/thyron.css` is **generated** from `docs/brand/palette.json` by `scripts/theme.mjs`; do not edit it by hand. The script maps each semantic custom property to a palette entry (or a mix of two entries for status tints and hover shades, or an entry with an alpha for shadows and the backdrop), following the roles of BRAND.md §3: in light, Ink text and Ink primary buttons with white text, Meridian 600 links; in dark, Ink 950/900/800 surfaces, the Aurum 400 primary button with Ink text, Meridian 300 links; Meridian focus rings; Aurum (`--thy-color-brand`) only for lines, marks and the active navigation item, never text on white.

- **No drift.** `test/theme.test.ts` regenerates the theme from the palette and fails when the committed file differs; a role naming a colour the palette lacks fails too. Generation was chosen over a "values exist in the palette" check because the palette is the only place a colour is written: status tints, shades and shadow colours are derived from it, so a palette change reaches every token in one step.
- **Contrast.** `test/contrast.test.ts` holds every pair of `src/themes/contrast-pairs.ts` to WCAG 2.2 AA in light and dark (4.5:1 text, 3:1 components, focus, the brand line and the eight chart colours), and to 7:1 for text in high contrast, and checks that every pairing recorded in `palette.json` is a pair of the theme. One is replaced by a stronger one: control borders use Neutral 500 rather than 400, so that they also reach 3:1 on the light surface (Neutral 25).
- **Schemes.** Light and dark through `light-dark()`; pages choose with `data-theme="light" | "dark"` (else the operating system), contrast with `data-contrast="more" | "standard"` (else `prefers-contrast`), motion with `data-motion="reduced" | "full"` (else `prefers-reduced-motion`), and density with `data-density="compact"` (default comfortable).
- **Charts.** `--thy-chart-1` to `--thy-chart-8` (palette.json `chart.light` and `chart.dark`), each at least 3:1 on the page.
- **Scale and feel** (`src/tokens/tokens.css`): radii of 10 px on controls (`--thy-radius-control`), 12 px on cards (`--thy-radius-card`) and 14 px on dialogs (`--thy-radius-3`); soft elevation `--thy-shadow-1..3`, composed from the theme's shadow colours; motion of 120, 160 and 200 ms with ease-out (`--thy-motion-duration-fast`, `--thy-motion-duration`, `--thy-motion-duration-slow`), all zero, and every animation and transition stopped, under reduced motion. Compact density tightens control height, padding and table rows; touch screens keep 2.75rem targets in either density.

To change the theme: change the palette (an owner decision, BRAND.md) or the roles in `scripts/theme.mjs`, then run `node packages/ui/scripts/theme.mjs` and the tests.

## Fonts

`src/fonts.css` (generated by `scripts/fonts.mjs`, checked by `test/theme.test.ts`) declares IBM Plex Sans 400/500/600/700, IBM Plex Sans Arabic 400/600 (its Arabic subset) and IBM Plex Mono 400/500 from the `@fontsource` packages, woff2 only, one file per script with its `unicode-range`, so a browser downloads only the scripts a page uses. The applications' builds bundle the files: no font service and no third-party request (`font-src 'self'`). The service worker does not precache font files. Stacks: Plex Sans, Plex Sans Arabic, then Noto Sans and system fonts for other scripts; Arabic text (`:lang(ar)`) puts Plex Sans Arabic first. Figures line up in tables, counters and KPI numbers (`.thy-num`, `.thy-kpi`: tabular numerals). Licence: SIL Open Font License 1.1 ([THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)).

## Logo and icons

- `LogoMark`, `LogoWordmark`, `LogoLockup`: drawn from the geometry of `docs/brand/logo` (the outlined wordmark, so no font is needed; `test/logo.test.tsx` holds them to the files). `variant="auto"` (default) follows the theme through the `--thy-logo-*` tokens; `"on-light"` and `"on-dark"` fix the colours. Each is an image named "THYRON", or `decorative` beside text that says it. `Wordmark` (used by the shell header and the sign-in screens) is now the lockup.
- `Icon` wraps the Lucide set (`lucide-react`, ISC licence): `<Icon icon={Radar} />` is decorative (aria-hidden); `<Icon icon={Radar} label={t('…')} />` is an image with that name; `directional` mirrors right to left; stroke 1.5. `MODULE_ICONS` (in `src/components/Icon.tsx`) is the one record of BRAND.md §5's module icons; `ModuleIcon` renders one.

## Rules the tests hold

axe-core finds no violations in any component in English, French and Arabic; every component renders right to left with no inline style; style sheets use logical properties only; no hard-coded user-facing text; no country, currency, language, time zone or region in `src/`; every catalogue key exists in English, and in French (Arabic is beta: missing keys are reported).

## Charts (M20)

`src/charts/` is the chart layer every dashboard uses: `KpiTile`/`KpiRow` (with
`Sparkline`), `LineChart` (several series, annotations), `AreaChart` (stacked or
not), `BarChart` (grouped or stacked, vertical or horizontal), `Donut`, `Meter`,
`Heatmap`, `Timeline`, `CalendarMonth` and `WorldMap`. The gallery shows them
all with loading, empty and error states: `npm run gallery -w @thyron/ui`, then
`?page=charts` (add `&lang=ar` for right to left, `&theme=dark`).

**Why our own components.** Charts must be SVG, work under the console's CSP
(`style-src 'self'`: no inline `style`, so geometry is in SVG attributes and
colour in classes), mirror for right-to-left languages, take colour only from
tokens, and make no third-party calls. Chart libraries we looked at either draw
on canvas, set inline styles for layout and tooltips, or bring their own theme
and formatting. The layer is small React components on dependency-free helpers
(`scale.ts`: ticks, scales, bands, paths, stacking, arcs, counts per day) and
adds no runtime dependency. Icons come from `lucide-react` (ISC licence). The
chart code is ours, under the repository's licence.

**Colour.** Series colours are the classes `thy-chart-c1` … `thy-chart-c8`,
which read `--thy-chart-1` … `--thy-chart-8` (the foundation's palette, in fixed
order, never cycled) with a fallback to existing tokens. Status tones
(`success`, `warning`, `danger`, `info`, `neutral`) use the `--thy-tone-*`
tokens and always come with a word. One new property: `--thy-chart-sequential`
(the single hue of heatmaps and the map's shading; falls back to
`--thy-chart-1`). `charts.css` holds no raw colour (a test checks it).

**Never colour alone.** Lines after the first are dashed and named at their end
when there is room; every second filled series carries a hatch texture; map
points use a shape per status; there is a legend for two or more series; donut,
meter and bar values are written out.

**Accessibility.** Each chart is one tab stop (`role="img"`, described by an
automatic text summary). Arrow keys move through points (Up/Down change series
or rows), Home/End jump, Enter opens the records behind the point (the
dashboards link to the same list with the same filter), Escape clears. The
readout is an `aria-live` line, so tooltips do not need a pointer. Every chart
has a table equivalent behind "View as table" (also read by screen readers when
hidden). Motion follows `--thy-motion-duration` and `prefers-reduced-motion`;
forced-colours mode is handled.

**Locale.** Every number, date and month goes through the i18n formatters
(`fmt.number`, `fmt.dateParts`, `fmt.dayKey`, `fmt.firstDayOfWeek`, …): there is
no default language, time zone, calendar or currency. Days are counted in the
reader's time zone.

**Right to left.** Time and category axes run from the right and the value axis
sits on the right; the arrow keys follow the reading direction; the meter fill
and donut direction mirror. The map is never mirrored (geography is not text).

**Map.** `WorldMap` draws Natural Earth 1:110m Admin 0 country boundaries
(public domain, <https://www.naturalearthdata.com/about/terms-of-use/>), projected
with Equal Earth into `src/charts/map/world-110m.json` by
`scripts/make-world-map.py` from the `ne_110m_admin_0_countries` GeoJSON. Only
ISO codes and paths are kept; country names come from `Intl.DisplayNames` in the
reader's language. The file is loaded on demand as its own chunk. Countries too
small for this scale are listed in words, never invented. No tile server or map
service is used; street-level maps are out of scope (an open M20 decision), and
the depiction of disputed boundaries follows Natural Earth (an owner decision).
