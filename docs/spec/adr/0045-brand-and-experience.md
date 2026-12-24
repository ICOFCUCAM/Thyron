# ADR-0045: Brand and experience: the THYRON identity in code, the application shell, dashboards and charts, and the website rebuild (M20)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-42, 2026-12-24; implemented in M20) |
| Date | 2026-12-24 |
| Reconciliation item | — |
| Deciders | THYRON owner (D-42), on THYRON engineering's proposal |

## Context

The premium upgrade review of 2026-12-24 ([audit](../../audit/2026-12-24/premium-upgrade.md)) found THYRON's engine ahead of competitors, but its presentation behind them:
- a provisional colour theme;
- no logo mark;
- a website of text in boxes, opening on a language-choice page;
- crowded, wrapping application headers;
- no charts, maps or timelines anywhere.

The owner adopted M20, brand and experience (D-40), covering review items 1–125. The owner chose an interim identity designed by engineering first, then approved it (D-41, [docs/brand/BRAND.md](../../brand/BRAND.md)).

Four workstreams built M20: the identity in code, the application shell, dashboards and charts, and the website. Each was reviewed and merged, and every suite passes on the merged code.

## Decision

1. **The identity is the design system** (`packages/ui`).
   - **Theme.** `themes/thyron.css` replaces the provisional theme. A script generates it from `docs/brand/palette.json`, and a test fails if the committed theme and the palette differ, so the palette is the only place a colour is written.
   - **Themes and contrast.** Light, dark and high contrast. Every pairing in use meets WCAG 2.2 AA, and high-contrast text reaches 7:1.
   - **Chart colours.** `--thy-chart-1..8`, colour-blind checked.
   - **Feel.** Radius, elevation and motion tokens. Motion stops under reduced motion. A comfortable or compact density setting.
   - **Fonts and icons.** IBM Plex Sans, Plex Sans Arabic and Plex Mono are self-hosted per script, with no font service. The licences are recorded: SIL Open Font License 1.1 for the fonts, ISC for Lucide.
   - **Logo.** Logo components are drawn from the brand files. New favicons and PWA icons, and one `Icon` system on Lucide with the module icons of BRAND.md §5.
   - **Gallery.** Every component in every theme and density.
2. **The application shell** (all three applications).
   - **Navigation.** A collapsible side navigation with module icons and grouped sections, with the active item in Aurum and the workspace switcher on top. On phones it becomes a drawer, and in Arabic it moves to the right.
   - **Top bar.** Search, a notification bell with an unread count, and a user menu holding language, theme, density and sign-out.
   - **Command palette (Ctrl/⌘-K).** It lists only pages the person may open, plus safe actions.
   - **Keyboard and page structure.** Keyboard shortcuts with a shortcuts sheet, one page header with breadcrumbs, and plain-language labels for infrastructure codes (`af-shared-1` becomes "Africa shared 1").
   - **Guidance.** A first-run checklist for each role, and richer empty states.
   - **Preferences** are kept per application and person. They fall back to memory when there is no person or the browser refuses storage.
3. **One chart and map layer** (`packages/ui/src/charts`), and the dashboards rebuilt on real API data.
   - **Charts.** KPI tiles with sparklines, line and area charts with annotations, bar charts, donuts and meters, heat maps, timelines, a month calendar, and a world map drawn from public-domain Natural Earth boundaries with no map service.
   - **Our own SVG components, not a library.** The applications' content security policy forbids inline styles, and the libraries considered either draw on canvas or set inline styles.
   - **Accessibility.** Every chart has a table equivalent and a text summary, works from the keyboard with an announced readout, never encodes meaning by colour alone, mirrors in right-to-left, and has loading, empty and error states.
   - **Dashboards.**
     - Client portal: KPI tiles, activity per day, the latest incident's timeline, capacity meters, and a read-only, auto-refreshing wallboard.
     - Agency portal: publishing health per workspace and a publications calendar.
     - Staff console: a deployments and countries map; health, customer and country donuts; and, for commercial administrators, the revenue, renewal and capacity charts.
   - Every figure the earlier dashboards showed is kept. Charts drill down to the filtered lists behind them.
4. **The public website rebuilt** (`apps/web`).
   - **Language.** No language-choice page: the server redirects `/` to the visitor's preferred site language, and to English, the reference version, when none matches.
   - **Home page.** A dark hero with a product illustration labelled as example data, and a "how a decision is made" diagram.
   - **Diagrams.** An interactive, keyboard-accessible platform diagram and an editions table.
   - **New pages,** in all three languages: a trust centre, four sector pages, five use-case pages and a glossary.
   - **Search and print.** Structured data, Open Graph, hreflang and print styles.
   - **Unchanged.** The site still ships no JavaScript and no cookies, and the strict content security policy is the same.
   - **Truthfulness.** The "in development" status line stays on the home page and in every footer. Nothing is invented: customer stories, certifications, awards and similar sections wait for real material.

## Consequences

- THYRON now looks like one premium product across the applications and the website, and a later refinement by a brand designer changes the palette and logo files, not the screens.
- **Tests:**

  | Package | Tests passed |
  |---|---|
  | Design system | 176 |
  | Shared application code | 87 |
  | Client portal | 74 |
  | Agency portal | 92 |
  | Staff console | 76 |
  | Website | 101 |

  The website's browser suite (axe WCAG 2.2 AA on all 29 pages in all three languages) and its server tests also pass. The type check, all builds and the policy checks pass.
- **Website speed:** Lighthouse on a simulated mobile network gives 97–98 for performance and 100 for accessibility and best practices, with LCP 2.0–2.3 s and no layout shift. Measured in Chromium on a throttled phone profile, LCP is 0.7–1.1 s.
- **Test site:** it runs M20 with sign-in and real data in the three applications, and the new website is at thyron.deploypro.us.
- **Not verified:**
  - **Assistive technology and devices:** manual screen-reader passes and real-device performance.
  - **Translations:** the quality of the French and Arabic wording, all of it drafted by engineering and awaiting professional review.

## Owner decisions still open

- **Brand:**
  - Control borders use Neutral 500 rather than the brand board's Neutral 400, because Neutral 400 reaches only 2.88:1 on the light surface.
  - The dark-mode tile of the logo mark is close to the dark header colour; a designer may want a lighter tile.
  - A brand designer's refinement, if any.
- **Map:** the tile source for street-level maps, and how disputed boundaries are drawn (Natural Earth as published today).
- **Website:**
  - a public enquiry endpoint for demonstration and pilot requests (today they go to the contact page);
  - a security contact for `security.txt`;
  - a public status page and a sub-processor list;
  - whether Digital Threat Detection should move from "Planned" to "In development", since M18 built a minimal version.
- **Data the dashboards would use, not yet in the API:**
  - date filters on list endpoints;
  - previous-period analytics;
  - a "cases in review" status;
  - places on observations;
  - a server-side records search for the command palette.
- **Code labels:** confirm the wording that reads cloud-region prefixes in the plain-language labels.

## Alternatives considered

- **A chart library:** rejected. The applications' content security policy forbids inline styles, and the candidates draw on canvas or set inline styles for layout and tooltips.
- **A map service or tile server:** not chosen. A third-party service would see who views the map. Sovereign installations need maps served in the country, and the owner has not chosen a source.
- **Keeping the language-choice page:** rejected. It delayed every visitor; a redirect by the browser's language, with a switcher on every page, sets no country default.
- **Inventing proof (customers, figures, certifications) to look established:** rejected under the site's truthfulness rules.
