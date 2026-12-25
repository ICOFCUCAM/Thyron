# THYRON client portal (`apps/client-portal`)

The first THYRON user application (M13): the workspace of a client
organisation's communications team. It covers the Editorial Studio, publishing,
official accounts, the Analytics Studio, incidents, compliance (read-only) and
settings, and (M18) the intelligence workspace under `/intelligence`: alerts and
their escalation, the threat board (detection rules, indicators, STIX 2.1
export), observations, cases with findings, evidence, chain of custody and court
exports, collection tasks, sources, legal authorisations and a read-only
oversight view for auditors. A signed-in person who is not a member yet joins
with their invitation code (`POST /invitations/accept`). It is a static single-page application on `@thyron/web-core` (API
client, sign-in, locale) and `@thyron/ui` (design system). Everything it does goes
through the public API (`packages/contracts/openapi/thyron-api-v1.yaml`), and the
API is the authority on every permission.

THYRON is a global platform. The app compiles in no country, currency, language,
time zone or region. The session's language and time zone come from what the
platform offers and from the user's choice. Money is formatted only in a currency
that the data itself carries.

## Run locally

```bash
# once, at the repository root
npm install

# 1. the development sign-in provider (local only)
THYRON_DEV_IDP=1 node tools/dev-idp/src/server.mjs --port 9410 \
  --redirect-uri http://127.0.0.1:5173/auth/callback --post-logout-uri http://127.0.0.1:5173/

# 2. core-api against a database with the test fixtures (see services/core-api/README.md),
#    with OIDC_ISSUER=http://127.0.0.1:9410, OIDC_JWKS_URI=http://127.0.0.1:9410/jwks,
#    OIDC_AUDIENCE=thyron-api, WEB_ALLOWED_ORIGINS=http://127.0.0.1:5173, REQUIRE_MFA=true,
#    and WORKER_DATABASE_URL so that the publishing worker runs.

# 3. the app
cp apps/client-portal/config.example.json apps/client-portal/config.local.json   # adjust the API address
npm run dev -w @thyron/client-portal        # http://127.0.0.1:5173
```

`config.local.json` is not committed. In development the dev server serves it as `/config.json`. A
deployment serves its own `/config.json` (infra/web), and the build contains none.

| Script | |
|---|---|
| `npm run dev -w @thyron/client-portal` | Vite dev server on 127.0.0.1:5173 |
| `npm run build -w @thyron/client-portal` | static build in `dist/` (served by infra/web: CSP without `unsafe-inline`) |
| `npm run test -w @thyron/client-portal` | Vitest: screens with a fake `fetch` at the API client boundary, axe, RTL, source rules, catalogues |
| `npm run typecheck -w @thyron/client-portal` | TypeScript, strict |
| `npm run generate -w @thyron/client-portal` | regenerates `src/generated/operation-rules.ts` from the contract (`-- --check` fails when stale) |

### End-to-end

From `tests/e2e` (`npm ci` there first), with Postgres reachable through the `PG*` variables:

```bash
npm run build -w @thyron/client-portal     # at the root
cd tests/e2e
THYRON_E2E_DB=thyron_e2e_client THYRON_E2E_APP_DIR=apps/client-portal/dist \
  npx playwright test specs/client-portal specs/synthetic.spec.ts --trace off
```

`specs/smoke.spec.ts` checks the placeholder app (`#me-name` and so on). Run it without
`THYRON_E2E_APP_DIR`. To take the review screenshots again:

```bash
THYRON_E2E_SCREENSHOTS=$PWD/../../apps/client-portal/docs/screenshots THYRON_E2E_DB=thyron_e2e_client_shots \
  THYRON_E2E_APP_DIR=apps/client-portal/dist \
  npx playwright test specs/client-portal/editorial-flow.spec.ts specs/client-portal/screenshots.spec.ts --workers 1 --trace off
```

## How it is built

- **Sign-in.** OIDC authorisation code with PKCE through `createAuth`. Tokens are kept in memory only, so a
  reload signs in again. When the API answers `auth.mfa_required`, the app shows a step-up page that signs in
  again with a second factor. When a session expires or a renewal fails, the sign-in page says so.
- **Workspace.** The app sends `X-Workspace-Id` on every call. A member of several workspaces switches between
  them in the header, and `GET /identity/me` is read again.
- **Roles and modules.** `src/generated/operation-rules.ts` is generated from the contract's `x-thyron-roles`
  and `x-thyron-module`. Navigation, screens and actions are hidden or explained according to the member's
  roles and, where the member may read them, the tenant's entitlements. The API still decides each call, and
  its refusal is shown with its code and request id.
- **Locale.** Languages come from the platform's language packs (`GET /global/language-packs`) that have an
  app catalogue (en, fr, ar), and the direction comes from the pack. The time zone is the user's choice or the
  device's. All formatting goes through `useI18n().fmt` in the session's language and zone. The user's choices
  are kept in this browser, per user (gap G-2), and are never applied outside what is offered.
- **Strings.** `src/messages/{en,fr,ar}.json`: English and French are complete. Arabic is complete too,
  although its language pack is beta. Explanations of domain problem codes are `ui.problem.<code>` keys, so
  forms and notices both show them.
- **Idempotency.** Publishing, report generation and data export send an `Idempotency-Key`. The key is kept
  across retries of the same submission and renewed after success.
- **Routing.** `react-router` 7 (`BrowserRouter`, declarative routes). Version 7 is the current, widely used
  line with a stable declarative API; the app needs nothing from later majors. `AppShell` renders plain
  links, and the shell turns their clicks into in-app navigation, because a reload would sign the user out
  (tokens live in memory).

## Phones and tablets (mobile access, M15)

The portal is a responsive web application that can be installed from the browser (a PWA); there is no
separate native app. On screens narrower than 48rem (phones, tablets in portrait, or a desktop window zoomed
to 400 %) the navigation and the header controls fold behind a **Menu** button, and tables become cards
(`TableReflowProvider value="cards"` in `src/app/Shell.tsx`). Every screen reflows at 320 CSS px with no
sideways scrolling, controls are at least 24 by 24 CSS px (44 px on touch screens), portrait and landscape both
work, zoom is never disabled, and the layout follows the safe-area insets of phones with a notch
(`viewport-fit=cover`). Arabic, right to left, works the same way.

The build adds `/manifest.webmanifest` (named THYRON, with the THYRON icons, favicon and theme colours from
`packages/ui/brand`), `/icons/*` and `/sw.js` through the `thyronPwa` plugin (`packages/web-core/pwa`).
`src/main.tsx` registers the service worker in production builds. It keeps only the static shell
(`index.html` and the build's hashed files, except the font files, which the browser fetches per script) and opens it offline with the start-up failure page. It never
stores `/config.json`, API or identity-provider responses, or the sign-in callback, and tokens stay in memory.
After installing, the sign-in still goes to the identity provider in the browser, and a restart signs in
again (as after a reload). Checked by `tests/e2e/specs/client-portal/mobile.spec.ts` (Chromium phone and tablet
emulation); not yet checked on physical iOS and Android devices.

## Contract gaps (the app works around them; the API should close them)

| | Gap | What the app does |
|---|---|---|
| G-1 | Closed on 2026-12-25: `GET /organisation/locale` gives every member its national environment's languages, time zones and currency | dates in the environment's time zone (the member may pick another of its zones); its languages that have a catalogue; if the route cannot be read, the platform's packs and the device's zone, and Settings says so; money is still formatted only with a currency from the data |
| G-2 | No route for a user's preferred language and time zone | keeps them in this browser, per user |
| G-3 | `listModuleEntitlements` is only for owners, contract managers and administrators | for other members, modules are unknown and the API decides (refusals are explained) |
| G-4 | `listPublishingJobs` cannot filter by content item or version | the item's Publishing tab scans up to 500 recent jobs |
| C-1 | `listContentVersions`, `listReviewRequests`, `listApprovals`, `listCorrections`, `getContentHistory` and `listContentSources` describe `data` as one object; the API returns an array | `listOf()` accepts both |
| C-2 | `GET /content` returns items without `current_version` | reads each listed item once for its title, version and language |
| — | `listOrganisations` is owner-only | a new draft's `responsible_organisation_id` is the workspace's `organisation_id` |
| — | No list of open review requests across items | the dashboard lists items with status `in_review` |
| — | Report `download_url` is always null | the report's data is downloaded as JSON from the report itself |
| — | No member directory | an incident's commander defaults to the declaring user's id |
| — | No member directory | a case access grant and a custody transfer name the person by user id |
| — | OAuth redirect URIs must be https | connecting an account cannot be exercised by the local http end-to-end stack |
