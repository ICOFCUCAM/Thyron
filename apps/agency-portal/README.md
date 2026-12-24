# THYRON agency portal

The agency and organisation portal (specification 05 §3.1): the Agency or
Organisation Dashboard, the Account Manager and the Campaign Calendar, with the
organisation structure and people they need. React 19, Vite, TypeScript strict
and React Router, on `@thyron/ui` and `@thyron/web-core`. The only extra runtime
dependency is `react-router` (routing, asked for by the milestone).

One build serves every country and customer. Nothing country-, language-,
currency-, time-zone- or region-specific is compiled in (`test/source-rules.test.ts`
scans the source): languages come from the platform's language packs, the time zone
and region from the person's browser, and the API is the authority on every
permission. The navigation only hides what the caller's roles cannot do.

## Run

```sh
npm install                       # at the repository root
# create apps/agency-portal/public/config.json, see below
npm run dev -w @thyron/agency-portal                  # http://127.0.0.1:4175
npm run build -w @thyron/agency-portal                # dist/
npm run typecheck -w @thyron/agency-portal
npm test -w @thyron/agency-portal
```

`public/config.json` (git-ignored; the deployment serves its own, see `infra/web`):

```json
{ "apiBaseUrl": "http://127.0.0.1:3000/api/v1", "issuer": "http://127.0.0.1:4455", "clientId": "thyron-dev", "audience": "thyron-api" }
```

Plain `http` is accepted only on a loopback host (the development sign-in provider).
Tokens are kept in memory only; a reload signs the person out.

## Screens and the API operations they use

| Screen | Path | Operations |
| --- | --- | --- |
| Shell | all | `getMe` (tenant and per workspace), `listWorkspaces`, `listLanguagePacks`, `listOrganisations`, `listModuleEntitlements` |
| Dashboard (`data-synthetic="dashboard-ready"`) | `/` | `listEngagements`, `listAccounts`, `listPublishingJobs` (per workspace where allowed) |
| Organisation | `/structure` | `listOrganisations`, `createOrganisation`, `getOrganisationHierarchy`, `createUnitLevel`, `createUnit`, `createWorkspace`, `updateWorkspace` (reason), `listEngagements`, `registerClient` |
| People | `/people` | `listMemberships`, `updateMembershipStatus` (reason), `revokeMembership` (reason), `listInvitations`, `inviteMember`, `revokeInvitation` (reason); resend = revoke + invite |
| Account Manager | `/accounts` | `listAccounts`, `registerAccount`, `registerAccountsInBulk` (all or none), `listPlatforms`, `listPlatformRateLimits` |
| Account | `/accounts/:workspaceId/:accountId` | `getAccount`, `getAccountHealth`, `checkAccountHealth`, `verifyAccountOwnership`, `connectAccount`, `setAccountPublishingSuspension` (reason), `revokeAccount` (reason) |
| Connection callback | `/accounts/connect/callback` | `completeAccountConnection` |
| Campaign Calendar | `/calendar` | `listPublishingJobs`, `listAccounts`; day, week and month views in the session time zone; filters by workspace, account and status |
| Publishing detail | `/calendar/jobs/:workspaceId/:jobId` | `getPublishingJob`, `getAccount` |
| Analytics | `/analytics` | `getAnalyticsOverview` per workspace (module `analytics`) |

Roles per operation are mirrored in `src/lib/roles.ts`; `test/contract.test.ts`
checks the table against `x-thyron-roles` in the contract. Who may invite whom
follows ADR-0027 (`grantableRoles`).

## Contract and API gaps

- Customers cannot read their national environment's languages, time zones or
  currency (`/national/*` is staff only; `Me` does not carry them). The portal offers
  the platform's language packs that it has catalogues for and formats in the
  browser's time zone and region.
- `tenant_owner` and `tenant_operator` cannot list publishing jobs, campaigns or
  analytics; the calendar and dashboard read jobs only in workspaces where the
  caller also holds a publishing, editorial or analyst role, and say where they cannot.
- `listPublishingJobs` has no date-range, account or workspace filter: the calendar
  reads every job of each workspace (capped) and filters in the browser.
- A user with workspace roles in several workspaces and no tenant role gets
  `identity.workspace_required` from `GET /identity/me` and `GET /workspaces`
  without a workspace header, so cannot start a session here.
- Memberships carry `user_id` only (no name or e-mail).
- No invitation resend route (done as revoke and re-invite); no role change on a
  membership (revoke and invite again); no `GET /clients` (engagements only).
- Rate-limit response headers are not exposed by the API client.
- `AuthUser` has no `zoneinfo` or `locale`.

## Phones and tablets (mobile access, M15)

The portal is a responsive web application that can be installed from the browser (a PWA); there is no
separate native app. On screens narrower than 48rem (phones, tablets in portrait, or a desktop window zoomed
to 400 %) the navigation and the header controls fold behind a **Menu** button, and tables become cards
(`TableReflowProvider value="cards"` in `src/app/Shell.tsx`). The Campaign Calendar's month and week grids scroll
inside their own region, as WCAG 1.4.10 allows for two-dimensional data; its day view is a list. Every screen reflows at 320 CSS px with no
sideways scrolling, controls are at least 24 by 24 CSS px (44 px on touch screens), portrait and landscape both
work, zoom is never disabled, and the layout follows the safe-area insets of phones with a notch
(`viewport-fit=cover`). Arabic, right to left, works the same way.

The build adds `/manifest.webmanifest` (named THYRON, with the THYRON icons, favicon and theme colours from
`packages/ui/brand`), `/icons/*` and `/sw.js` through the `thyronPwa` plugin (`packages/web-core/pwa`).
`src/main.tsx` registers the service worker in production builds. It keeps only the static shell
(`index.html` and the build's hashed files, except the font files, which the browser fetches per script) and opens it offline with the start-up failure page. It never
stores `/config.json`, API or identity-provider responses, or the sign-in callback, and tokens stay in memory.
After installing, the sign-in still goes to the identity provider in the browser, and a restart signs in
again (as after a reload). Checked by `tests/e2e/specs/agency-portal/mobile.spec.ts` (Chromium phone and tablet
emulation); not yet checked on physical iOS and Android devices.

## Tests

- `npm test`: page tests against the real API client with `fetch` faked at its
  boundary, axe (serious and critical), Arabic right to left, keyboard use of the
  calendar, calendar and bulk-text logic, role table against the contract, catalogue
  completeness (English and French complete; Arabic is beta) and source rules.
- End to end (`tests/e2e/specs/agency-portal`, skipped unless the app is this one):

  ```sh
  npm run build -w @thyron/agency-portal
  cd tests/e2e
  THYRON_E2E_DB=thyron_e2e_agency THYRON_E2E_APP_DIR=../../apps/agency-portal/dist \
    npx playwright test specs/agency-portal specs/synthetic.spec.ts --trace off
  ```

  Fixtures: `tests/e2e/fixtures/agency-portal/seed.sql` (a tenant owner,
  `idp|agency-owner` in `tools/dev-idp/users.json`, and a scheduled publication).
- Screenshots (`docs/screenshots`): add `THYRON_E2E_SCREENSHOTS=1` and run
  `specs/agency-portal/screenshots.spec.ts`.
