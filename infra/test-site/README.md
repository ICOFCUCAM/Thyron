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

| `THYRON_TEST_KEY_SERVICE` | `none` (the default) or `simulator`: customer-managed keys on core-api's in-process key simulator (refused in production), for the rehearsal's key items |
| `THYRON_TEST_KEY_SIMULATOR_KEYS` | the simulator's customer keys, comma-separated (default `xt-rehearsal-kek`); kept on the volume across restarts |
| `THYRON_TEST_STATUS_PAGE_URL` | unset (the default): no status page. An `https` address (where the status app would be): core-api serves the status page's public routes, with a link key generated on the volume; no e-mail provider, so subscriptions send nothing |

AI is off unless switched on (M17): see [Switching AI on](#switching-ai-on).
The rehearsal country XT is loaded by itself: see [The rehearsal country XT](#the-rehearsal-country-xt).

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
| `THYRON_OIDC_SCOPES` | `profile email` | `profile email` | `profile email` |

`THYRON_OIDC_SCOPES` leaves out `offline_access`: on Keycloak it replaces the browser session, so a reload would sign the person out ([guide-keycloak.md](../../docs/identity/guide-keycloak.md)).

## Switching AI on

The core runs core-api's AI worker through the existing provider gateway
(`services/core-api/src/ai`, specification 03) when its settings say so, and
stays AI-off otherwise. Set these on the **core** service only (for DeployPro,
the core project's settings; the key as a secret):

| Setting | Meaning |
|---|---|
| `THYRON_TEST_AI_PROVIDER` | `none` (the default), `anthropic`, `self_hosted` or `synthetic` |
| `THYRON_TEST_AI_MODEL` | `anthropic` and `self_hosted`: the model name exactly as the provider names it. Nothing in the repository chooses one |
| `THYRON_TEST_AI_REGION` | Where the provider processes requests, as a region code. It must be one of the country's AI processing regions, or every task fails with `ai.region_not_allowed`: the test site's synthetic country allows `test-region` |
| `THYRON_TEST_AI_KEY` (secret) | `anthropic`: the provider account's API key. `self_hosted`: the inference server's bearer token, if it needs one |
| `THYRON_TEST_AI_KEY_FILE` | Instead of the key: a file holding it, for hosts that mount secrets as files |
| `THYRON_TEST_AI_ENDPOINT` | `self_hosted`: the server's chat-completions address |

- **No key, no AI.** With `anthropic` and no key the site starts AI-off and
  says so in its log (`AI stays off: …`); AI tasks then wait in the queue.
  Any other inconsistent setting (no model, no region, an unknown provider)
  stops the start with the reason.
- **Where the key goes.** `start.sh` reads it first and removes it from its
  own environment before it starts anything, so PostgreSQL, `psql` and the
  placeholder never inherit it; only core-api is given it (as
  `ANTHROPIC_API_KEY`, read by the provider's SDK, or `AI_SELF_HOSTED_TOKEN`).
  It is never printed, never stored by THYRON, never in a response, and never
  reaches the web applications or the browser (they are other services and
  never call a provider). The host itself, and anything run with
  `docker exec` in the container, still sees the setting the host was given.
- **`synthetic`** needs no account and no key: the core starts THYRON's
  synthetic model ([tools/synthetic-model](../../tools/synthetic-model/README.md))
  on its loopback interface and uses it as a self-hosted server, with a bearer
  token generated at each start. It is **not a language model**: every text it
  writes is marked `[SYNTHETIC]`, it checks no claim and reads no observation
  for meaning. It shows the AI path working end to end (queue, worker,
  gateway, schema checks, tools refused, disclosed versions, review by people)
  and nothing about the quality of AI writing. Only `THYRON_TEST_AI_REGION` is
  needed.
- What the owner must provide to use a real provider: the choice of provider
  (an external service or a self-hosted model, an open decision), the
  provider account and its key or token, the model name, and the region code
  where that provider processes requests. On the test site the region is a
  label checked against the synthetic country; for a real country it must be
  one of that country's AI processing regions in its national configuration,
  and the customer's deployment registration.

Checked locally (2026-12-23, no external call): the image with `synthetic`
ran an AI draft from the API to a disclosed `[SYNTHETIC]` version waiting for
review, with the token in no log line and in no process's environment but
core-api's; with `anthropic` and a placeholder key, the key was in no log
line and in no process's environment but core-api's (no task was run: that
would call the provider); with `anthropic` and no key, the site started
AI-off and a task stayed queued. `test-ai-settings.sh` checks the settings
(CI: `infra.yml`).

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

## The rehearsal country XT

The launch rehearsal ([docs/pilot/rehearsal-country.md](../../docs/pilot/rehearsal-country.md))
runs in an invented country, Rehearsal Republic (XT), with its own environment, rules,
customer and people: [`tests/rehearsal/fixtures/xt.sql`](../../tests/rehearsal/fixtures/xt.sql).

- **Loading.** The core image carries every file of `tests/rehearsal/fixtures/` in
  `/app/database/fixtures/rehearsal/`. At every start, after the migrations (and on a
  fresh volume after the shared fixtures), `core/start.sh` loads each file it has not
  loaded yet and records it in `public.thyron_test_fixtures`, as it records migrations
  in `public.thyron_test_migrations`. So a site set up before the fixture existed gets
  it at its next start, and no file is loaded twice; each file is idempotent besides.
  Redeploying the core service is all it takes.
- **People.** The test site's Keycloak imports its realms once, so the personas are not
  in the realm files: after deploying, run
  `python3 -I tests/rehearsal/personas.py --id-url <id> --admin-user <admin>
  --admin-password-file <file> --out <credentials file>` (both files outside the
  repository). It creates the 12 customer and 4 staff personas with their fixed
  subjects, or brings them in line; passwords are generated into the credentials file
  and never printed. The sign-in service needs no rebuild.
- **Switches.** For the key items, start core with `THYRON_TEST_KEY_SERVICE=simulator`;
  for the AI items, `THYRON_TEST_AI_PROVIDER=synthetic`; for the public status feed,
  `THYRON_TEST_STATUS_PAGE_URL`. Without them the matching items are skipped with the reason.
- **Running.** `node tests/rehearsal/run.mjs --api <core> --id <id> --client-url <client>
  --admin-url <staff console> --credentials <credentials file>`
  ([tests/rehearsal/README.md](../../tests/rehearsal/README.md)).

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
  passwords (kept on the volume), and applies new migrations on later starts. Three
  background jobs have their own logins, each a member of one role only and created on
  the first start after their milestone on an existing site too: the partner-expiry
  check (`thyron_site_partner_expiry`, `thyron_partner_expiry`, migration 0032), the
  contract-lifecycle check (`thyron_site_commercial_lifecycle`,
  `thyron_commercial_lifecycle`, 0035) and the outbox relay (`thyron_site_relay`,
  `thyron_relay`, 0038), which delivers events to notifications. The test site runs no
  `THYRON_PLANE`, so the checks run there as they would on the global control plane.
  No e-mail provider is configured, so notifications appear in the applications only.
  PostgreSQL listens on its socket only. Everything runs as one unprivileged account
  (DeployPro drops the capabilities to change owners or users), so the database's role
  separation is not an operating-system boundary here: the superuser can sign in only
  while migrations run, but the API runs as the same account. core-api runs with
  `NODE_ENV=test`: an in-memory credential store and evidence on the volume, which
  production refuses; AI is off unless switched on (above).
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
