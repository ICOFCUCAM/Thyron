# End-to-end tests (`tests/e2e`)

Playwright tests of THYRON in a real browser against a real stack, all on
127.0.0.1: a fresh PostgreSQL database with every migration and the shared
fixtures, the development sign-in provider ([`tools/dev-idp`](../../tools/dev-idp/README.md)),
the built core API with `WEB_ALLOWED_ORIGINS` set to the app's origin, and the
app under test served by the web image's own server configuration
([`infra/web`](../../infra/web)) or a Node mirror of it.

Until the applications exist, the app under test is a placeholder page
(`fixtures/placeholder/`): it signs in with the authorisation code flow and
PKCE S256, then calls `GET /api/v1/identity/me` across origins. That proves
the chain the applications depend on.

## Run locally

Needs Node 22, a PostgreSQL 16 superuser in the libpq variables, and (for the
nginx server) `nginx` and `envsubst` on the PATH.

```bash
npm ci                                     # repository root
npm run build -w @thyron/observability -w @thyron/audit-sdk -w @thyron/core-api
cd tests/e2e && npm ci
npx playwright install chromium            # not needed where Chromium is pre-installed (THYRON_E2E_CHROMIUM)
PGHOST=... PGPORT=... PGUSER=... PGPASSWORD=... npx playwright test --trace off
```

| Variable | Meaning |
|---|---|
| `THYRON_E2E_DB` | database to create and drop (default `thyron_e2e`; must start with `thyron_e2e`) |
| `THYRON_E2E_KEEP_DB=1` | keep the database after the run |
| `THYRON_E2E_APP_DIR` | a built application to serve instead of the placeholder (for example `apps/client-portal/dist`) |
| `THYRON_E2E_WEB_SERVER` | `nginx` (infra/web, as deployed; default when installed) or `node` |
| `THYRON_E2E_CHROMIUM` | a pre-installed Chromium (default `/opt/pw-browsers/chromium` when present) |

Logs of the API and the web server are in `test-results/e2e-logs/`. Every
server the suite starts is stopped at the end, and the database is dropped.

## Writing tests

- `support/fixtures.ts`: `test` and `expect`, with the stack's addresses (`stack.appUrl`, `stack.apiUrl`,
  `stack.issuer`); every test fails on a Content-Security-Policy violation or an uncaught page error.
- `support/auth.ts`: `signInAs(page, appUrl, 'idp|author')` signs in through the real flow as a user of
  `tools/dev-idp/users.json` (subjects of `database/tests/fixtures/seed.sql`). Applications show a button named
  "Sign in" (or pass `signInName`).
- `support/a11y.ts`: `expectAccessible(page)` runs axe-core (WCAG 2.2 AA, NFR-AC-01) in the page and fails on
  serious or critical violations.
- `support/mobile.ts` (mobile access): phone and tablet viewports with touch (`PHONE_320`, `PHONE_375`, `PHONE_414`,
  `PHONE_LANDSCAPE`, `TABLET_LANDSCAPE`; `test.use(device(...))`), `expectNoHorizontalOverflow` (WCAG 1.4.10 reflow),
  `expectTargetSizes` (2.5.8, 24 by 24 CSS px), `expectZoomAllowed`, `openMenu` (the shell's folded menu), and
  `shellWorkerReady`/`shellCaches` for the service worker. `specs/client-portal/mobile.spec.ts` and
  `specs/agency-portal/mobile.spec.ts` use them.
- No locale or time zone is assumed. Set one per test (`test.use({ locale, timezoneId })`) when a test depends on it.

## Synthetic check (NFR-AV-05)

`synthetic/dashboard-check.mjs` signs in, loads the authenticated dashboard and prints one JSON line with the
outcome and timings (`app_shell`, `sign_in_page`, `signed_in`, `dashboard_ready`, `total_ms`). The suite runs it
against the local stack; a scheduler runs it every 5 minutes against an environment:

```bash
THYRON_SYNTHETIC_APP_URL=https://app.staging.example node tests/e2e/synthetic/dashboard-check.mjs
```

Applications mark the dashboard as loaded with `data-synthetic="dashboard-ready"` (or set
`THYRON_SYNTHETIC_READY_SELECTOR`). Against a deployed environment the check needs a sign-in step for that
environment's identity provider (a dedicated synthetic account and its second factor, from the secret store);
it refuses to use the development sign-in provider anywhere but a loopback address. See the header of the
script for every setting.
