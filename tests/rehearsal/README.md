# Launch rehearsal (country XT)

The rehearsal country, its personas and the runner of the launch rehearsal checklist ([docs/pilot/rehearsal-country.md](../../docs/pilot/rehearsal-country.md)).

| File | What |
|---|---|
| `fixtures/xt.sql` | The country XT, its environment and rules, the customer, its people's memberships, invoicing configuration, policies and seeded intelligence. Idempotent; the test site loads it once per volume |
| `personas.json` | The personas: username, subject (Keycloak id and THYRON identity), role, workspace. No password |
| `personas.py` | Creates or updates the personas in Keycloak (admin API, standard library only); passwords generated into a file outside the repository, never printed |
| `run.mjs` | Runs every automated checklist item through the real API, signed in as the personas; writes `docs/pilot/rehearsal-results/<date>.md` and `.json` |
| `lib/core.mjs`, `lib/session.mjs` | The runner's pure parts (configuration, one-time codes, PKCE, recording, redaction, the report) and its sign-in and API client |
| `dev-idp.mjs` | The personas on the development sign-in provider, for a local run |
| `test/*.test.mjs` | Tests of the pure parts and of the files' consistency: `node --test tests/rehearsal/test/*.test.mjs` and `python3 -I tests/rehearsal/test/test_personas.py` |

## Against the hosted test site

See [How to run it](../../docs/pilot/rehearsal-country.md#how-to-run-it). The credentials file holds every persona's password and one-time code secret: keep it outside the repository, mode 0600 (both scripts refuse a path inside the repository and write it so). Neither script prints a secret; the results hold none (the runner removes tokens, passwords, one-time code secrets and certificate codes from everything it writes).

`run.mjs --list` lists the items; `--only SIG,KEY-02` runs some of them (the items of an area depend on each other's records: run an area whole). Every record a run creates carries its tag (`R<yymmddhhmm>-<random>`), so a run never collides with an earlier one. Exit status 0 when nothing failed, 1 when an item failed, 2 when misconfigured.

## Locally (core-api on this machine)

1. A database with the migrations, the test fixtures and the rehearsal fixture (as `infra/test-site/core/start.sh` loads them): `helpers.sql`, `seed.sql`, `e2e-extra.sql`, `agency-portal/seed.sql`, `staff/staff.sql`, then `tests/rehearsal/fixtures/xt.sql`; and login roles in `thyron_app`, `thyron_worker` and (for staff) the staff roles, as `tests/e2e/support/stack.ts` makes them.
2. `THYRON_DEV_IDP=1 node tests/rehearsal/dev-idp.mjs` (customers on port 9431, staff on 9432).
3. core-api (`npm run build` in `services/core-api`) with `NODE_ENV=test`, `OIDC_ISSUER=http://127.0.0.1:9431`, `OIDC_JWKS_URI=http://127.0.0.1:9431/jwks`, `OIDC_AUDIENCE=thyron-api`, `PLATFORM_OIDC_ISSUER=http://127.0.0.1:9432`, `PLATFORM_OIDC_JWKS_URI=http://127.0.0.1:9432/jwks`, `PLATFORM_OIDC_AUDIENCE=thyron-global-admin`, `REQUIRE_MFA=true`, `EVIDENCE_STORE=fs`, its database addresses, and for the AI, key and status items the same settings `start.sh` gives it (`KEY_SERVICE=simulator`, `KEY_SERVICE_SIMULATOR_KEYS=xt-rehearsal-kek`, `KEY_SERVICE_SIMULATOR_STATE_FILE=…`; the synthetic model; `STATUS_PAGE_ENABLED=true`, …).
4. `node tests/rehearsal/run.mjs --sign-in dev-idp --api http://127.0.0.1:8080 --customer-issuer http://127.0.0.1:9431 --staff-issuer http://127.0.0.1:9432 --out /tmp/rehearsal-results`

The dev-idp driver is for this machine only (it refuses any address that is not a loopback one). The keycloak driver also runs against a local Keycloak with the test site's realms (`infra/test-site/id/realms`).
