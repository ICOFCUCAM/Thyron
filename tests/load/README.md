# Load tests (M11)

k6 scripts for the scale targets of [specification 13 §5](../../docs/spec/13-acceptance-tests.md) and the reference load of [specification 20 §4.1](../../docs/spec/20-non-functional-requirements.md): 1,000 account records, 100 concurrent dashboard users, publishing bursts. Their thresholds encode the latency and error-rate requirements of specification 20 (`lib/common.js`):

| Class (k6 tag `class`) | Requirement | p50 | p95 | p99 |
|---|---|---|---|---|
| `read` — accounts, jobs, campaigns, reports, content listings | NFR-PF-01 | 80 ms | 250 ms | 600 ms |
| `write` — `POST /content`, `POST /content/:id/versions` | NFR-PF-02 | 150 ms | 400 ms | 1,000 ms |
| `analytics` — `/analytics/overview`, `/analytics/accounts`, `/analytics/content` (30 days) | NFR-PF-04 | 400 ms | 1,500 ms | 3,000 ms |
| `async` — `POST /publishing/jobs` (202) | NFR-PF-05 | 150 ms | 400 ms | 1,000 ms |
| all requests: failed share (any status other than 200, 201, 202) | NFR-AV-01 (99.9%) | | < 0.1% | |

The latency targets are server-side at the gateway; k6 measures at the client, so a run from far from the environment adds network time. The queue targets (500 concurrent queued tasks, 100 concurrent publishing workers, no duplicate, no lost job) are tested in [tests/reliability](../reliability/README.md), not here: no worker runs during these scripts.

| Script | What it does |
|---|---|
| `seed.ts` | Seeds a database: 1,000 verified, connected accounts; 100 dashboard users (analyst), 10 authors, 10 publishing operators, one editorial manager; 200 approved items; 30 days of daily metrics per account (60,000 rows). For a local stack it signs test tokens with a key of its own and serves its JWKS (`idp`). |
| `dashboard.js` | 100 virtual users (ramping up over `RAMP`, then `DURATION`), each a signed-in analyst who loads the dashboard panels in parallel, pages the account list, reads account and content analytics, then thinks for `THINK_SECONDS` |
| `mixed-api.js` | Fixed arrival rates: 40/s reads, 10/s analytics, 5/s content writes, 2/s publishing submissions, 1/s readiness probes (`RATE_SCALE` multiplies them) |
| `publishing-burst.js` | Publishing submissions rising to `BURST_RATE`/s (default 20) for `PEAK` (default 30 s), 1 to `ACCOUNTS_PER_JOB` accounts each; 10% are sent twice with the same Idempotency-Key and must return the same jobs (`publishing_replay_mismatch` must be 0) |

`ANALYTICS=false` leaves the analytics routes out of `dashboard.js` and `mixed-api.js`, to tell their cost from the rest when diagnosing. A run that is to show the target is met keeps them.

## Getting k6

Download a release for your platform from the k6 releases on GitHub (`grafana/k6`, `k6-vX.Y.Z-linux-amd64.tar.gz`), check it against the release's `checksums.txt`, and put `k6` on your `PATH`. Set `K6_NO_USAGE_REPORT=true` to stop k6 sending usage statistics.

## Against a local stack

Needs PostgreSQL 16 with a superuser in the libpq variables, Node 22 and the repository's dependencies (`npm ci`).

```sh
export PGHOST=localhost PGPORT=5432 PGUSER=postgres PGPASSWORD=postgres
# 1. A fresh database thyron_load (every migration, the test fixtures, the load data) and test tokens.
node tests/load/seed.ts seed --database thyron_load --reset --out /tmp/thyron-load
# 2. The seed's identity provider (JWKS only); leave it running.
node tests/load/seed.ts idp --out /tmp/thyron-load --port 9400 &
# 3. core-api against it. The seed created the login thyron_load_app (member of thyron_app, local value only).
#    A publishing connector must be configured for the accounts' platform (facebook); no worker runs, so its URLs are never called.
npm run build    # the packages, then core-api
PORT=8080 LOG_LEVEL=warn DATABASE_URL=postgres://thyron_load_app:load-local-only@localhost:5432/thyron_load DATABASE_POOL_MAX=20 \
  OIDC_ISSUER=http://127.0.0.1:9400/ OIDC_AUDIENCE=thyron-api OIDC_JWKS_URI=http://127.0.0.1:9400/jwks OIDC_ALGORITHMS=RS256 \
  CONNECTOR_FACEBOOK_AUTHORIZE_URL=http://127.0.0.1:9/oauth CONNECTOR_FACEBOOK_TOKEN_URL=http://127.0.0.1:9/token \
  CONNECTOR_FACEBOOK_CLIENT_ID=load CONNECTOR_FACEBOOK_CLIENT_SECRET=load-local-only CONNECTOR_FACEBOOK_PUBLISH_URL=http://127.0.0.1:9/posts \
  node services/core-api/dist/main.js &
# 4. The tests.
export K6_NO_USAGE_REPORT=true
k6 run -e BASE_URL=http://127.0.0.1:8080 -e TOKENS=/tmp/thyron-load/tokens.json tests/load/dashboard.js
k6 run -e BASE_URL=http://127.0.0.1:8080 -e TOKENS=/tmp/thyron-load/tokens.json tests/load/mixed-api.js
k6 run -e BASE_URL=http://127.0.0.1:8080 -e TOKENS=/tmp/thyron-load/tokens.json tests/load/publishing-burst.js
# 5. Clean up: stop core-api and the idp, then
psql -d postgres -c 'DROP DATABASE thyron_load' -c 'DROP ROLE thyron_load_app'
```

For a quick smoke, add `-e DURATION=60s -e RAMP=15s`. A local run on a developer machine shows regressions and bottlenecks, not production capacity.

## Against an environment (staging)

Load tests run in staging only ([specification 23 §1](../../docs/spec/23-operations.md)), with synthetic data, and never against production or a database with customer data.

1. Onboard a synthetic tenant through the product (contract, licence with the `comms_ops` and `analytics` modules, organisation, workspace).
2. Seed its workspace with a superuser connection to the staging database (the tables force row-level security, so only a role that bypasses it can write across them), without `--reset` and without signing tokens:
   `node tests/load/seed.ts seed --database <staging database> --workspace <workspace id> --subject-prefix 'load|' --no-tokens --out ./load-staging`
   It refuses a workspace already seeded with the same prefix. It writes `tokens.json` with the workspace, accounts, items and the users' subjects, without tokens.
3. Create the users in the staging identity provider with those subjects (`load|dashboard-0001` …, `load|author-0001` …, `load|publisher-0001` …, `load|reviewer-0001`), with MFA so their tokens carry an MFA `amr`, obtain a token for each, and add them to `tokens.json` as `"tokens": { "dashboard": [...], "authors": [...], "publishers": [...], "reviewers": [...] }`. Tokens must outlive the run.
4. Run the scripts with `-e BASE_URL=https://<staging API>` and `-e TOKENS=./load-staging/tokens.json`, from a host close to the environment, at the full duration (default 5 minutes steady; longer for a release sign-off).
5. Publishing jobs queued by the scripts are real jobs for the synthetic accounts: run staging's publishing worker only with the platform simulators, or cancel the queued jobs after the run. Remove the synthetic tenant when it is no longer needed.

## Results

Record each run (date, environment, release, script, options, the k6 summary) with the release's test evidence. Results from a developer machine are labelled local smoke results.

### Local smoke results, 2026-12-22 (not production capacity)

One core-api process (`DATABASE_POOL_MAX=20`, no workers) and PostgreSQL 16 on the same 4-CPU development container, shared with other test suites (load average 1 to 25 during the runs); k6 v1.4.2 on the same host; 60-second steady state; data from `seed.ts` (1,000 accounts, 60,000 metric rows).

| Run | Result |
|---|---|
| `publishing-burst.js`, defaults (peak 20 requests/s) | Pass: 809 submissions and 82 retries (891 requests), 2,394 jobs queued, 0 failed; `POST /publishing/jobs` p50 15 ms, p95 22 ms; every retry returned the same jobs |
| `mixed-api.js`, `ANALYTICS=false` | Pass: 3,580 requests, 0 failed; reads p95 7 ms, writes p95 14 ms, publishing submissions p95 23 ms |
| `dashboard.js`, 100 users, `ANALYTICS=false` | Pass: 19,439 requests, 0 failed; reads p50 6 ms, p95 13 ms, p99 20 ms |
| `dashboard.js`, 10 users, with analytics | **Fail** (analytics): `GET /analytics/accounts` p95 14.5 s, `GET /analytics/content` p95 6.1 s; overview p95 193 ms; one account p95 356 ms; other reads within target |
| `dashboard.js`, 100 users, and `mixed-api.js`, with analytics | **Fail**: requests queue behind the slow analytics queries for the 20 database connections; timeouts at 60 s; 1.6% (mixed) and 9% (dashboard) of requests failed and every class was far beyond its target |

Cause of the analytics failure, from `EXPLAIN ANALYZE` on the seeded database: the per-account and per-item sums in `services/core-api/src/analytics/analytics.controller.ts` filter `analytics.metrics` on `dimension->>'account_id'` (or `'asset_id'`) with no tenant or workspace condition, so the only index (`metrics_lookup`, leading on tenant and workspace, migration 0007) cannot narrow them: each of the 50 accounts on a page reads every metric row of the period (30,000 rows per account per metric here). The cost grows with accounts × metric rows. Needs an index on the dimension (for example `((dimension->>'account_id'), metric_code, measured_at)`) and the workspace condition in the subqueries, or a pre-aggregated table — a migration and a code change outside these tests.
