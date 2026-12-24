# Load tests (M11, M15)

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
| `seed.ts` | Seeds a database: 1,000 verified, connected accounts; 100 dashboard users (analyst), 10 authors, 10 publishing operators, one editorial manager; 200 approved items; 30 days of daily metrics per account and per item (72,000 rows). For a local stack (`--reset`) it also writes a publication history (each item published to 10 accounts within the last 30 days: 2,000 completed jobs with receipts, past the tables' own rules, so never in an environment), signs test tokens with a key of its own and serves its JWKS (`idp`). It gathers the tables' statistics at the end. |
| `dashboard.js` | 100 virtual users (ramping up over `RAMP`, then `DURATION`), each a signed-in analyst who loads the dashboard panels in parallel, pages the account list, reads account and content analytics, then thinks for `THINK_SECONDS` |
| `mixed-api.js` | Fixed arrival rates: 40/s reads, 10/s analytics, 5/s content writes, 2/s publishing submissions, 1/s readiness probes (`RATE_SCALE` multiplies them) |
| `publishing-burst.js` | Publishing submissions rising to `BURST_RATE`/s (default 20) for `PEAK` (default 30 s), 1 to `ACCOUNTS_PER_JOB` accounts each; 10% are sent twice with the same Idempotency-Key and must return the same jobs (`publishing_replay_mismatch` must be 0) |

| `multi-country-seed.ts` | M15: seeds 50 synthetic countries (codes from the ISO user-assigned ranges, no real country), each with an active national environment homed in the data plane's region and deployment, and 10 tenants per country (500 tenants, NFR-SC-06; 50 national environments, NFR-SC-07), each with its own organisation, workspace, licence, four users, 20 accounts and 5 approved items; plus one country homed in another region with two tenants. Signs a token per user |
| `multi-country.js` | M15: fixed arrival rates over all the tenants at once, each request as a user of a tenant chosen at random: 40/s reads, 5/s content writes, 2/s publishing submissions (thresholds NFR-PF-01, -02, -05, NFR-AV-01), plus 1/s **isolation** (a user names another tenant's workspace: must be refused) and 1/s **residency** (a tenant homed in another region: must be refused 421 with its home region). `tenant_isolation_breaches` and `residency_breaches` must be 0. `RATE_SCALE` multiplies the rates |

| `national-seed.ts` | M22: after `seed.ts`, adds one national environment's observations (its profile's observations per day × retention days, `--scale` multiplies, at most `--max-observations`) in the profile's languages with their search documents, and (`prepare-coedit`) drafts opened through the API with changes for co-editors |
| `national.js` | M22: one national environment at its projected peak, from its profile (`PROFILE`, required; no default country): sign-in session reads, dashboards, search (NFR-PF-03), live streams, co-editing, publishing submissions, all at once at the profile's rates (`SCALE` multiplies them). Writes the result for the gate (`RESULT`) |
| `national/` | M22: `profiles/TEMPLATE.json` (copy per national environment and fill in), `profiles/local-reduced.json` (synthetic, code XN), `REPORT-TEMPLATE.md`, `gate.py` (launch readiness) and its tests `test_gate.py` |

`ANALYTICS=false` leaves the analytics routes out of `dashboard.js` and `mixed-api.js`, to tell their cost from the rest when diagnosing. A run that is to show the target is met keeps them.

### The multi-country run (M15)

The same as above with the multi-country seed, and core-api started as a regional data plane:

```sh
node tests/load/multi-country-seed.ts seed --database thyron_load_mc --reset --out /tmp/thyron-load-mc \
  --region load-region-1 --deployment load-shared-1
node tests/load/multi-country-seed.ts idp --out /tmp/thyron-load-mc --port 9400 &
# core-api as in step 3 below, with DATABASE_URL naming thyron_load_mc, and
#   THYRON_PLANE=data THYRON_REGION=load-region-1 THYRON_DEPLOYMENT_CODE=load-shared-1 METRICS_PORT=9464
k6 run -e BASE_URL=http://127.0.0.1:8080 -e TOKENS=/tmp/thyron-load-mc/tokens.json tests/load/multi-country.js
psql -d postgres -c 'DROP DATABASE thyron_load_mc'
```

The analytics routes are left out: their cost (results below, 2026-12-22) would have hidden everything else; migration 0033 fixed it (results below, 2026-12-23), and the multi-country run has not been repeated with them.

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

### The national-scale run (M22)

One run is one national environment. Its profile (`national/profiles/<code>.json`, copied from `TEMPLATE.json`) holds the projected peak rates and data volume from the environment's capacity plan; the scripts refuse a profile with a missing value. On the local stack of the next section, after its steps 1 and 2:

```sh
P=tests/load/national/profiles/local-reduced.json
node tests/load/national-seed.ts seed --database thyron_load --profile $P --tokens /tmp/thyron-load/tokens.json
# core-api as in step 3 below, plus LIVE_MAX_SECONDS=30 (the length of a stream; STREAM_SECONDS below),
#   DASHBOARD_CACHE_TTL_SECONDS=15, and a rate limit the projected volume fits in (API_RATE_LIMIT_PER_MINUTE
#   locally; in staging the synthetic tenant's licence, api_requests_per_minute). Then:
node tests/load/national-seed.ts prepare-coedit --base-url http://127.0.0.1:8080 --tokens /tmp/thyron-load/tokens.json --out /tmp/thyron-load/coedit.json
k6 run -e BASE_URL=http://127.0.0.1:8080 -e TOKENS=/tmp/thyron-load/tokens.json -e COEDIT=/tmp/thyron-load/coedit.json \
  -e PROFILE=$P -e SCALE=1 -e STREAM_SECONDS=30 -e RESULT=national-result.json tests/load/national.js
cp tests/load/national/REPORT-TEMPLATE.md report.md   # fill it in
python3 -I tests/load/national/gate.py --profile $P --result national-result.json --report report.md --out gate.json
```

For launch readiness the run is in staging (next section), at `SCALE=1` or more, with the profile of the environment that launches; `gate.py` refuses anything less (a reduced run can be checked with `--rehearsal`, which never passes). Its findings G1–G7 are listed in its header. `python3 -I tests/load/national/test_gate.py` tests the gate.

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

### Local national-scale rehearsal, 2026-12-24 (M22; not production capacity, not a launch decision)

Profile `local-reduced.json` (synthetic environment XN, no real country) at `SCALE=1`: 1 minute ramp, 3 minutes steady; 600,000 observations (20,000 a day × 30 days) and their search documents, on top of the M11 seed; 20 co-edited drafts. One core-api process (`DATABASE_POOL_MAX=20`, `DASHBOARD_CACHE_TTL_SECONDS=15`, no read replica, no broker), PostgreSQL 16 and k6 1.4.2 on the same 4-CPU, 15 GB development machine. 13,471 requests, none failed, every check passed, no iteration dropped.

| Scenario (rate) | Requests | p50 | p95 | p99 | Target | Result |
|---|---|---|---|---|---|---|
| Sign-in session, 4 reads in parallel (120/min) | 1,680 | 31 ms | 73 ms | 191 ms | session p95 ≤ 1 s | pass |
| Reads, all scenarios | 5,968 | 19 ms | 50 ms | 154 ms | NFR-PF-01 80 / 250 / 600 ms | pass |
| Dashboard aggregates (600 views/min) | 4,198 | 17 ms | 289 ms | 1,424 ms | NFR-PF-04 400 / 1,500 / 3,000 ms | pass |
| Search (300/min) | 1,049 | 386 ms | 642 ms | 851 ms | NFR-PF-03 300 / 800 / 2,000 ms | **fail (p50)** |
| Live streams opened (50 concurrent, 30 s each) | 369 | 9 ms | 32 ms | 122 ms | p95 ≤ 1 s to open | pass |
| Co-editing writes (240/min) | 1,678 | 17 ms | 52 ms | 119 ms | NFR-PF-02 150 / 400 / 1,000 ms | pass; 0 changes refused |
| Publishing submissions (60/min) | 209 | 55 ms | 112 ms | 322 ms | NFR-PF-05 150 / 400 / 1,000 ms | pass |

- **Search misses its median target at this volume.** One common word matches about 10% of the documents (61,488 of 600,222 for "water"); every match is ranked, which takes about 0.3 s on its own (rarer words and phrases: 10–150 ms). The index is used (migration 0063); the cost is ranking. The synthetic vocabulary of 40 words makes every query common, so real queries will be faster, but a national run must show it. The next step if it does: rank only the newest matches of very common words.
- **The dashboard cache carries the dashboards.** 99.2% of the analytics overview and observation summary requests were answered from the cache (2,083 hits, 16 misses each). The same run with `DASHBOARD_CACHE_TTL_SECONDS=0` failed: the observation summary over 600,000 rows takes about 1.1 s, ten a second exhausted the 20 database connections, and everything else queued behind it (68% of requests failed, most after k6's 60-second timeout; the API was still draining queued queries a minute after the run). A national environment with this volume needs the cache on, or a read replica, or both; the base Kubernetes configuration sets 15 seconds.
- The gate (`gate.py --rehearsal`) on this run: G2 fails by design (a rehearsal), G4 fails (search p50); everything else passes.

### Local results with analytics after migration 0033, 2026-12-23 (not production capacity)

Migration 0033 (M17) fixes the analytics failure recorded on 2026-12-22 below. The cause was subtler than recorded there: the expression indexes of migration 0026 on `dimension->>'account_id'` and `dimension->>'asset_id'` did exist, but under row-level security PostgreSQL applies a query's condition before the table's policy only if every function in it is leakproof, and `->>` and `?` are not. The account or item condition therefore ran as a filter after the policy, on every metric row of the tenant. 0033 adds generated, typed `account_id` and `asset_id` columns (uuid equality is leakproof), indexes on tenant, workspace, account or item, metric and time that carry the value (`metrics_account`, `metrics_asset`; `metrics_lookup` recreated with the value), an index on `publishing.jobs (version_id)` for an item's publications, and has `record_metric` refuse an account or item of another workspace; core-api limits the sums to the account's or item's workspace. The API contract is unchanged.

`EXPLAIN (ANALYZE, BUFFERS)` of the first page (50 rows) as `thyron_app` in the seeded workspace, after `VACUUM ANALYZE` (the "before" recreates the 0026/0007 indexes and drops 0033's in a rolled-back transaction, and runs the old SQL), three runs each:

| Query | Before | After |
|---|---|---|
| `GET /analytics/accounts` (publications, impressions, engagements, last measurement per account) | 5.1 to 5.9 s; 389,000 buffers; 29,970 rows removed by filter per account and metric | 7 to 8 ms; 1,091 buffers; index-only scans on `metrics_account` |
| `GET /analytics/content` (publications, impressions, engagements per item) | 0.59 to 0.67 s; 47,000 buffers; a sequential scan of the tenant's jobs per item | 5 to 9 ms; 2,641 buffers; `jobs_version` and index-only scans on `metrics_asset` |
| `GET /analytics/overview` (workspace totals) | 30 to 41 ms | 20 to 35 ms (index-only scan; noisy, the host was shared) |

The old and the new queries return the same rows for all 1,002 accounts and 202 items of the load database, for a workspace session and for a tenant-wide one (compared as whole result sets), and database test 28 compares them on fixtures that include spellings and other-workspace rows.

Load runs: one core-api process (`DATABASE_POOL_MAX=20`, no workers) and PostgreSQL 16 on the same 4-CPU development container, shared with other agents' test suites and load tests (load average in brackets, sampled every 10 s); k6 v1.4.2 on the same host; `seed.ts` data as above; 30 s ramp, then two minutes steady.

| Run | Requests | Failed | Analytics p50 / p95 / p99 | Per analytics route, p95 | Other classes p95 | Result |
|---|---|---|---|---|---|---|
| `dashboard.js`, 100 users, with analytics (load 1.3 to 11.6) | 46,761 | 0 | 65 / 269 / 374 ms | accounts 225, one account 208, content 222, overview 356 ms | reads 205 ms (p50 34, p99 277) | **Pass** |
| `dashboard.js`, 100 users, with analytics, earlier build of 0033 without the value in the indexes (load up to 6) | 50,512 | 0 | 36 / 173 / 253 ms | | reads 111 ms | **Pass** |
| `dashboard.js`, 100 users, with analytics, while another agent ran `multi-country.js` at `RATE_SCALE=4` and two integration suites on the same host (load 5.5 to 31.9) | 29,315 | 0 | 330 / 1,070 / 1,410 ms | overview 1,351 ms | reads 1,180 ms | **Fail** (reads, every percentile): CPU starvation, not a query plan; analytics stayed within NFR-PF-04 |
| `mixed-api.js`, with analytics (load 2.3 to 9.4) | 8,290 | 0 | 21 / 75 / 82 ms | accounts 26, content 20, overview 78 ms | reads 10, writes 23, publishing 35 ms | **Pass** |
| `mixed-api.js`, with analytics, `RATE_SCALE=4` (about 280 requests/s; load 2.2 to 8.1) | 33,380 | 0 | 25 / 105 / 171 ms | accounts 48, content 32, overview 126 ms | reads 26, writes 52, publishing 81 ms | **Pass** |

On 2026-12-22 the same scripts failed with analytics at 10 users (p95 14.5 s and 6.1 s); now both meet NFR-PF-04, and the other classes their targets, at 100 users and at four times the mixed rates. The workspace totals (`/analytics/overview`) are now the slowest analytics route: they read every metric row of the workspace for the period (36,000 rows here), so they grow with accounts × days; a workspace with many times these accounts would need a daily rollup of the totals. What this does not show: production capacity, behaviour with workers writing metrics at the same time, several API replicas, or a database much larger than this seed.

### Local multi-country results, 2026-12-23 (not production capacity)

One core-api process as a data plane (`THYRON_PLANE=data`, its region and deployment set, `DATABASE_POOL_MAX=20`, no workers, residency cache 60 s) and PostgreSQL 16 on the same 4-CPU development container (load average 1 to 4 during the runs); k6 v1.4.2 on the same host; `multi-country-seed.ts` defaults: 50 countries, 500 tenants, 10,000 accounts, 2,500 approved items, and 2 tenants homed in another region. Two-minute steady state each.

| Run | Requests | Failed | Reads p50 / p95 / p99 | Writes p50 / p95 / p99 | Publishing submissions p50 / p95 / p99 | Isolation and residency |
|---|---|---|---|---|---|---|
| `multi-country.js`, rates as listed (about 60 requests/s) | 7,222 | 0 | 5.6 / 7.9 / 10.9 ms | 11.0 / 15.8 / 19.9 ms | 16.5 / 24.2 / 33.7 ms | 0 breaches |
| `multi-country.js`, `RATE_SCALE=4` (about 240 requests/s) | 28,984 | 0 | 4.5 / 10.4 / 15.5 ms | 10.0 / 20.5 / 27.4 ms | 17.5 / 34.9 / 46.5 ms | 0 breaches |

Both runs pass every threshold. Afterwards the database held drafts written by 499 tenants in all 50 countries and 3,701 queued publishing jobs from 448 tenants in all 50 countries; `security.queue_depths()` (migration 0031) reported those 3,701 jobs as 50 per-country rows (at most 114 in one country) in 9 ms, and `security.residency_summary()` reported the 2 tenants homed elsewhere and the 2 fixture tenants without a data region. What this shows: tenant count and country count do not by themselves slow the request path on one data plane at these rates, and the residency check holds under load. What it does not show: production capacity, behaviour with workers draining the queues at the same time, the analytics routes, or a cluster of several API and worker replicas.

### Local smoke results, 2026-12-22 (not production capacity)

One core-api process (`DATABASE_POOL_MAX=20`, no workers) and PostgreSQL 16 on the same 4-CPU development container, shared with other test suites (load average 1 to 25 during the runs); k6 v1.4.2 on the same host; 60-second steady state; data from `seed.ts` (1,000 accounts, 60,000 metric rows).

| Run | Result |
|---|---|
| `publishing-burst.js`, defaults (peak 20 requests/s) | Pass: 809 submissions and 82 retries (891 requests), 2,394 jobs queued, 0 failed; `POST /publishing/jobs` p50 15 ms, p95 22 ms; every retry returned the same jobs |
| `mixed-api.js`, `ANALYTICS=false` | Pass: 3,580 requests, 0 failed; reads p95 7 ms, writes p95 14 ms, publishing submissions p95 23 ms |
| `dashboard.js`, 100 users, `ANALYTICS=false` | Pass: 19,439 requests, 0 failed; reads p50 6 ms, p95 13 ms, p99 20 ms |
| `dashboard.js`, 10 users, with analytics | **Fail** (analytics): `GET /analytics/accounts` p95 14.5 s, `GET /analytics/content` p95 6.1 s; overview p95 193 ms; one account p95 356 ms; other reads within target |
| `dashboard.js`, 100 users, and `mixed-api.js`, with analytics | **Fail**: requests queue behind the slow analytics queries for the 20 database connections; timeouts at 60 s; 1.6% (mixed) and 9% (dashboard) of requests failed and every class was far beyond its target |

Cause of the analytics failure, from `EXPLAIN ANALYZE` on the seeded database: the per-account and per-item sums in `services/core-api/src/analytics/analytics.controller.ts` filter `analytics.metrics` on `dimension->>'account_id'` (or `'asset_id'`) with no tenant or workspace condition, so the only index (`metrics_lookup`, leading on tenant and workspace, migration 0007) cannot narrow them: each of the 50 accounts on a page reads every metric row of the period (30,000 rows per account per metric here). The cost grows with accounts × metric rows. Needs an index on the dimension (for example `((dimension->>'account_id'), metric_code, measured_at)`) and the workspace condition in the subqueries, or a pre-aggregated table — a migration and a code change outside these tests. Fixed by migration 0033 (results above, 2026-12-23): such an expression index existed already (0026) but could not serve the application role under row-level security.
