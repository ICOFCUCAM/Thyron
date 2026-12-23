# THYRON hosted test site (`infra/test-site`)

**A test site, with synthetic data only. Never for real people, real data or customers.**

The whole platform, hosted so it can be tried in a browser: the client portal, the
agency portal and the staff console, against the real API and database, signing in
through a real identity provider with a password and a one-time code. It runs on any
host that builds a Dockerfile from this repository; it was set up for DeployPro.

Production does not use anything here. It runs the hardened services in `infra/k8s`
(separate API, workers and migration job, managed PostgreSQL, object-locked evidence
storage, a credential vault and the deployment's own identity provider).

## The five services

| Service | Dockerfile | Port | Keep on a volume |
|---|---|---|---|
| Core: PostgreSQL 16, every migration, the synthetic data, core-api and its workers | `core/Dockerfile` | 8080 | `/var/lib/thyron-test` |
| Sign-in (Keycloak 26, started by `id/start.sh`), realms `thyron` (customers) and `thyron-staff` | `id/Dockerfile` | 8080 | `/opt/keycloak/data/h2` |
| Client portal | `web/client-portal.Dockerfile` | 8080 | none |
| Agency portal | `web/agency-portal.Dockerfile` | 8080 | none |
| Staff console | `web/global-admin.Dockerfile` | 8080 | none |

Build every image from the repository root (`docker build -f infra/test-site/<file> .`).

### Settings

Each service needs to know the others' public addresses, so give every service a
fixed address (for DeployPro, a domain per project: a deployment's own address
changes with every deployment).

Core (`core/start.sh`):

| Setting | Example |
|---|---|
| `THYRON_TEST_ID_URL` | `https://thyron-id.deploypro.us` |
| `THYRON_TEST_CLIENT_URL`, `THYRON_TEST_AGENCY_URL`, `THYRON_TEST_ADMIN_URL` | `https://thyron-client.deploypro.us`, … (allowed to call the API) |

Sign-in (`id/Dockerfile`):

| Setting | |
|---|---|
| `KC_HOSTNAME` | its own address, `https://thyron-id.deploypro.us` |
| `KC_BOOTSTRAP_ADMIN_USERNAME`, `KC_BOOTSTRAP_ADMIN_PASSWORD` | Keycloak administrator (secret) |
| `THYRON_TEST_INITIAL_PASSWORD` | every test user's first, temporary password (secret, at least 12 characters) |
| `THYRON_TEST_CLIENT_URL`, `THYRON_TEST_AGENCY_URL`, `THYRON_TEST_ADMIN_URL` | the applications (sign-in redirects) |

Each web application (`infra/web/start.sh`, as in production):

| Setting | Client portal | Agency portal | Staff console |
|---|---|---|---|
| `THYRON_API_BASE_URL` | `<core>/api/v1` | `<core>/api/v1` | `<core>/api/v1` |
| `THYRON_OIDC_ISSUER` | `<id>/realms/thyron` | `<id>/realms/thyron` | `<id>/realms/thyron-staff` |
| `THYRON_OIDC_CLIENT_ID` | `thyron-client-portal` | `thyron-agency-portal` | `thyron-global-admin` |
| `THYRON_OIDC_AUDIENCE` | `thyron-api` | `thyron-api` | `thyron-global-admin` |

## Test users

The same synthetic people as the end-to-end suite (`tools/dev-idp/users.json`,
`tests/e2e/fixtures/users.json`, `tools/dev-idp/staff-users.json`), with the same
subjects, so they match the sample data. Usernames:

- customers (client and agency portal): `author`, `reviewer`, `investigator`, `custodian`,
  `b-user` (tenant B), `agency-owner` (agency portal), `publisher`;
- staff (staff console): `super-a`, `super-b`, `operator`, `commercial`, `national-gh`.

First sign-in: the temporary password (`THYRON_TEST_INITIAL_PASSWORD`), then an
authenticator app (scan the code) and a new password. The applications then ask once
to "sign in again with your second factor": Keycloak does not count setting up the
authenticator as using it. Every later sign-in is password and one-time code.

## How it is put together

- `id/make_realms.py` writes `id/realms/*.json` from the test users
  (`python3 -I infra/test-site/id/make_realms.py`; `--check` fails if they are stale).
  The realms use a sign-in flow of password then one-time code, each step labelled with
  its RFC 8176 method, so access tokens carry `amr: ["pwd", "otp"]`, as core-api
  requires (`REQUIRE_MFA=true`). No password is in the files: Keycloak reads them from
  its environment at the first start, and the realms are imported once.
- The users keep their fixture subjects (`idp|author`, `staff|super-a`) as their
  Keycloak ids. Keycloak warns that such ids are not UUIDs; the image pins Keycloak
  26.4.5, so check the import again before moving to another version.
- `core/start.sh` initialises the database on the first start (migrations, then the
  shared fixtures and the end-to-end fixtures), generates the database logins'
  passwords (kept on the volume), and applies new migrations on later starts. The
  partner-expiry check has its own login (`thyron_site_partner_expiry`, a member of
  `thyron_partner_expiry` only, migration 0032), created on the first start after
  M16 on an existing site too; the test site runs no `THYRON_PLANE`, so the check runs
  there as it would on the global control plane.
  PostgreSQL listens on its socket only. Everything runs as one unprivileged account
  (DeployPro drops the capabilities to change owners or users), so the database's role
  separation is not an operating-system boundary here: the superuser can sign in only
  while migrations run, but the API runs as the same account. core-api runs with
  `NODE_ENV=test`: an in-memory credential store and evidence on the volume, which
  production refuses; AI is off.
  DeployPro starts a new container before the old one is out of the way, both on
  the same volume, and it keeps the previous deployment running (as a rollback)
  until a later deploy. Two PostgreSQL servers on one data folder would corrupt it,
  and the old one's shutdown removes the new one's lock file. So the data folder is
  handed over between containers (`core/start.sh` explains the protocol): the
  script holds a lock on the folder while it serves; a new container writes its
  name to `handover-request` and answers on its port with a placeholder (404, and
  503 on `/health/*`) while it waits; the holder's watcher sees the request, stops
  the API and PostgreSQL cleanly, marks itself retired and exits; a retired
  container only ever serves the placeholder; when several wait, the newest
  request wins. **To roll back, deploy the older commit again** (a new container);
  promoting a kept deployment reaches a retired one.
- The sign-in container does the same for Keycloak's H2 file
  (`/opt/keycloak/data/h2`), which only one Keycloak may open (a second one fails
  with "file is locked"): `id/start.sh` runs Keycloak under the same handover, with
  a 404 placeholder while it waits (Keycloak's health endpoints are on its
  management port, which stays closed meanwhile). The Keycloak image has no `flock`
  and no small HTTP server, so the image adds a static BusyBox
  (`/opt/thyron/busybox`) for these two alone.
- Both handovers were rehearsed locally with `docker run --cap-drop ALL` on one
  volume, replaying DeployPro's pattern: the second container asked, the first
  handed over and retired; a restarted retired container stayed retired; of two
  new containers started a second apart, the newer one took over and the other
  retired; the holder restarted after a stop served again (7 of 7 checks for each).
- The web images build the application from source in production mode
  (`NODE_ENV=production`, with the build tools installed as development dependencies
  all the same), and the build fails if the output contains React's development JSX
  runtime; then they serve it exactly as `infra/web/Dockerfile` does.

To start over with fresh data, delete the volumes and redeploy.
