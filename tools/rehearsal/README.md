# Production rehearsal (M16)

`rehearsal.ts` runs the M16 acceptance steps against one THYRON environment
and writes an evidence report. It knows nothing about any environment:
addresses, the synthetic users' credentials and the infrastructure hooks all
come from environment variables, and none of them belong in the repository.
Use synthetic tenants and users made for the rehearsal, never a customer's.

```sh
node tools/rehearsal/rehearsal.ts [--out DIR] [--only step,step] [--skip step,step] [--list]
```

Node 22 runs it as it is (no dependencies, no build). The report goes to
`rehearsal-results/<run id>/` (ignored by git), or to `--out`.

## Results

Every check is **pass**, **fail**, **not available** or **skipped**:

- *not available*: the environment lacks what the check needs: infrastructure
  not built yet, a hook or a credential not configured, k6 not installed. It
  is never counted as a pass. A step with no checks is not available.
- *skipped*: left out with `--only` or `--skip`.

A step passes only when all its checks pass. The rehearsal **passed** only
when every step passed; **failed** when any step failed; otherwise it is
**incomplete**.

| Exit | Outcome |
|---|---|
| 0 | passed |
| 1 | failed |
| 2 | usage or settings error |
| 3 | incomplete: nothing failed, but some steps were not available or skipped |

`rehearsal-report.json` (format `thyron.rehearsal-report/1`) and
`rehearsal-report.md` list every check with its detail and timing, the
addresses rehearsed (never credentials) and the harness's commit; hook logs and
the load summary are beside them. Tokens, passwords, TOTP secrets and hook
credentials are removed from everything written (as are anything shaped like
a JWT, a bearer token or a URL's credentials). The report is evidence for the
release gates' records (`release-evidence/README.md`), not a sign-off: the
records still need their approver and preparer.

## Steps

| Step | What it checks | Needs |
|---|---|---|
| `health` | `/health/live` and `/health/ready` on the data plane and every control-plane region; HSTS over https; each web application serves its page with a Content-Security-Policy and no development-mode code in the page | `REHEARSAL_API_URL`, `REHEARSAL_CONTROL_API_URLS`, `REHEARSAL_WEB_URLS` |
| `sign-in` | A request without a token is refused (401); each synthetic user signs in, the token records a second factor (`amr`), and the API accepts it (customers on the data plane, staff on the control plane) | users (below) |
| `residency` | Every control plane refuses customer requests (421 `residency.control_plane`); the data plane refuses a tenant homed in another region (421 `residency.wrong_region`, naming that region in `Thyron-Home-Region`) and serves its own | the `author` and `foreign` users, `REHEARSAL_FOREIGN_HOME_REGION` |
| `publishing` | The author writes synthetic content and asks for review; the author cannot approve it; a second person approves; the publisher queues it with an Idempotency-Key, and the same request again returns the same job; the job completes with a receipt; the content is then withdrawn (take-down, or the job cancelled) so that nothing stays live | `author`, `reviewer`, `publisher`; `REHEARSAL_WORKSPACE_ID`, `REHEARSAL_ORGANISATION_ID`, `REHEARSAL_ACCOUNT_ID` (a platform test account), `REHEARSAL_CONTENT_LANGUAGE` |
| `backup-restore` | A backup restored and verified (hook) | `REHEARSAL_HOOK_BACKUP_RESTORE` |
| `control-plane-failover` | One control-plane region fails over to the other (hook) | `REHEARSAL_HOOK_CONTROL_PLANE_FAILOVER` |
| `exit-deletion` | A synthetic tenant exits: its export, its deletion and the verification of the deletion in every store (hook) | `REHEARSAL_HOOK_EXIT_DELETION` |
| `load` | A k6 load test with its thresholds (`tests/load`, `multi-country.js` by default) | `REHEARSAL_LOAD_TOKENS`, k6 |

Today `control-plane-failover` and `exit-deletion` have no hook: the
production infrastructure they act on is not built, so they report *not
available*. `publishing` with `REHEARSAL_PUBLISH_EXPECT=queued` stops after
queueing (for an environment with no platform test account yet) and reports
the receipt check as *not available*.

## Settings

| Variable | Meaning |
|---|---|
| `REHEARSAL_ENVIRONMENT` | A name for the report |
| `REHEARSAL_API_URL` | The data plane API's origin (required) |
| `REHEARSAL_CONTROL_API_URLS` | The control-plane API origin of each region, comma-separated |
| `REHEARSAL_WEB_URLS` | The web applications' origins, comma-separated |
| `REHEARSAL_ALLOW_HTTP=1` | Allows `http:` (a local stack only; otherwise https is required) |
| `REHEARSAL_SIGN_IN` | `token` (default) or `oidc-form` |
| `REHEARSAL_<ROLE>_TOKEN` | `token` sign-in: an access token obtained out of band. Roles: `AUTHOR`, `REVIEWER`, `PUBLISHER`, `STAFF`, `FOREIGN` |
| `REHEARSAL_<ROLE>_USERNAME`, `_PASSWORD`, `_TOTP_SECRET` | `oidc-form` sign-in: the user's name, password and TOTP secret (base32, as an authenticator app is given it) |
| `REHEARSAL_OIDC_ISSUER`, `_CLIENT_ID`, `_REDIRECT_URI`, `_AUDIENCE` | `oidc-form`: the customers' identity provider and a public client registered for the rehearsal |
| `REHEARSAL_STAFF_OIDC_ISSUER`, `_CLIENT_ID`, `_REDIRECT_URI`, `_AUDIENCE` | `oidc-form`: the staff identity provider |
| `REHEARSAL_STAFF_PROBE` | A control-plane route the staff user may read (default `/api/v1/global/deployments?limit=1`) |
| `REHEARSAL_FOREIGN_HOME_REGION` | The region the `foreign` user's tenant is homed in |
| `REHEARSAL_WORKSPACE_ID`, `REHEARSAL_ORGANISATION_ID`, `REHEARSAL_ACCOUNT_ID`, `REHEARSAL_CONTENT_LANGUAGE`, `REHEARSAL_CONTENT_TYPE` | The publishing round trip's synthetic workspace, responsible organisation, platform account, language (no default) and content type (default `public_announcement`) |
| `REHEARSAL_PUBLISH_EXPECT` | `published` (default) or `queued` |
| `REHEARSAL_PUBLISH_TIMEOUT_SECONDS` | How long to wait for the receipt (default 180) |
| `REHEARSAL_HOOK_BACKUP_RESTORE`, `REHEARSAL_HOOK_CONTROL_PLANE_FAILOVER`, `REHEARSAL_HOOK_EXIT_DELETION` | Hook commands |
| `REHEARSAL_HOOKENV_<NAME>` | Passed to the hooks as `<NAME>`; nothing else of the rehearsal's environment reaches them |
| `REHEARSAL_HOOK_TIMEOUT_SECONDS` | Per hook (default 7200) |
| `REHEARSAL_K6`, `REHEARSAL_LOAD_SCRIPT`, `REHEARSAL_LOAD_TOKENS`, `REHEARSAL_LOAD_BASE_URL`, `REHEARSAL_LOAD_ARGS` | The load step: k6 binary, script, its tokens file, the API (default `REHEARSAL_API_URL`) and extra k6 arguments (`-e RATE_SCALE=…`) |

### Sign-in

`token` works with any identity provider: sign the synthetic users in by
hand or with the provider's own tooling and give their access tokens.
`oidc-form` signs in the way the web applications do (authorisation code with
PKCE S256, public client) and fills in the provider's hosted forms: user name
and password, then the current one-time code computed from the user's TOTP
secret. It is written against the forms of the test site's Keycloak
(`infra/test-site/id`), which is a reference, not the choice of production
identity provider (an open owner decision); another provider's forms may need
another sign-in mode here. It never enrols an account: a page asking for a new
password or an authenticator stops the sign-in with an error.

### Hooks

A hook is a shell command run from the repository root. Exit 0 is a pass, 3
is *not available*, anything else a failure. Its last output line may be JSON:
`{"status": "pass" | "fail" | "not_available", "detail": "…", "measurements": {…}}`
(measurements such as the measured RTO and RPO go into the report); a `pass`
there counts only with exit 0. It gets `REHEARSAL_RUN_ID`, `REHEARSAL_STEP`,
`REHEARSAL_OUT_DIR` (for its own files) and `REHEARSAL_REPO`, plus the
`REHEARSAL_HOOKENV_` settings; its output is kept as `<step>.log`.

`hooks/restore-check.sh` is a reference backup-restore hook for a PostgreSQL
the operator can reach: it backs up `RESTORE_SOURCE_DB` (or takes an existing
dump and its fingerprint) and restores and verifies it with
`database/scripts/verify-restore.sh`. A live database can change while it is
dumped, which the check refuses; the hook tries again (`RESTORE_ATTEMPTS`,
default 3), and a database that never settles needs a backup taken with its
fingerprint. It is not the production DR drill: the production backup system
is an open infrastructure decision, and its procedure replaces this hook.

## Against a local stack

```sh
npm run build -w @thyron/core-api
PGHOST=… PGPORT=… PGUSER=postgres node tools/rehearsal/test/local-stack.ts [--keep-db]
```

`test/local-stack.ts` builds a fresh database (`REHEARSAL_LOCAL_DB`, default
`thyron_rehearsal_local`, dropped afterwards) with every migration and the
test fixtures; homes the fixture environment in a local data region and
tenant B in another; starts core-api as the data plane (with its workers) and
as the control plane in two regions, nginx serving a page as deployed
(`infra/web`, if installed), the end-to-end suite's fake vault and social
platform, and a form sign-in provider for customers and one for staff
(`test/form-idp.ts`, TOTP secrets generated at start). It then runs the
rehearsal with `oidc-form` sign-in, the reference restore hook and, with k6
(`REHEARSAL_K6`), a 10-second read load (`test/load-smoke.js`, which only
shows the load step's plumbing: it is not the G-07 load test). Expected
outcome: *incomplete* (exit 3), with failover and tenant exit not available.

`node --test tools/rehearsal/test/*.test.ts` runs the harness's own tests;
`npx tsc -p tools/rehearsal/tsconfig.json` type-checks it. CI runs both and
the local stack (`.github/workflows/node.yml`).
