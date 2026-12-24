# National-scale load test report: XN (local rehearsal)

A reduced local rehearsal of `tests/load/national.js` (M22 workstream C), not a launch decision: XN is a synthetic, user-assigned code and its profile is not a projection of any real environment. Times are UTC.

## Run

| Field | Value |
|---|---|
| National environment | XN (synthetic) |
| Profile | `tests/load/national/profiles/local-reduced.json` (this commit) |
| Projection | synthetic (tests/load/README.md, the national-scale run), 2026-12-24 |
| Release | M22 workstream C working tree, before commit |
| Environment tested | local development machine (4 CPU, 15 GB); not staging |
| Date and time (UTC) | 2026-12-24 15:46–15:50 (cache on); 15:57–16:01 (cache off) |
| Scale | 1 of the synthetic profile |
| Ramp and steady minutes | 1 and 3 |
| Load generator | the same machine, k6 v1.4.2 |
| API replicas, workers, database | one core-api process, pool 20; no worker; PostgreSQL 16 on the same machine |
| Switches | DASHBOARD_CACHE_TTL_SECONDS 15 (second run 0); DATABASE_READ_URL not set; EVENT_BROKER none; RUM_ENABLED false; API_RATE_LIMIT_PER_MINUTE 200000; LIVE_MAX_SECONDS 30 |

## Results

| Scenario | Rate asked | Requests | Failed | p50 / p95 / p99 | Target | Result |
|---|---|---|---|---|---|---|
| Sign-in (session reads) | 120/min | 1,680 | 0 | 31 / 73 / 191 ms (session) | NFR-PF-01; session p95 ≤ 1 s | pass |
| Dashboards | 600/min | 4,198 aggregates; reads in the read class | 0 | 17 / 289 / 1,424 ms | NFR-PF-01, NFR-PF-04 | pass |
| Search | 300/min | 1,049 | 0 | 386 / 642 / 851 ms | NFR-PF-03 | fail (p50 above 300 ms) |
| Live streams (open within) | 50 concurrent | 369 | 0 | 9 / 32 / 122 ms | p95 ≤ 1 s to open | pass |
| Co-editing | 240/min | 1,678 writes | 0 | 17 / 52 / 119 ms | NFR-PF-02 | pass |
| Publishing submissions | 60/min | 209 | 0 | 55 / 112 / 322 ms | NFR-PF-05 | pass |

Gate verdict (`gate.py --rehearsal`): not a launch decision; G2 (reduced run) and G4 (search p50) fail, G1, G3, G5, G6 and G7 pass.

## Resources at peak

Dashboard cache: 2,083 hits and 16 misses for each of the two cached aggregates (99.2%). Replica: none (4,198 reads on the writer). Broker: not switched on. CPU and memory were not recorded for this rehearsal. With the cache off (second run) the 20 database connections were exhausted by the observation summary (about 1.1 s each over 600,000 rows) and 68% of requests failed.

## What this run does not show

Production capacity (one process, one machine, load generator on the same host); platform rate limits; real identity-provider sign-in (tokens were signed by the seed); the web applications' rendering (tools/perf and the page-speed beacon measure it); collectors writing observations during the run; a read replica or the broker under load.

## Findings and actions

1. Search: common single words (10% of documents) take about 0.3 s to rank; a national run with the environment's real vocabulary decides whether ranking only the newest matches is needed (web and data engineering, before the first national run).
2. Dashboards: the cache (or a replica) is required at this volume; keep `DASHBOARD_CACHE_TTL_SECONDS` on in every national environment (operations).

## Sign-off

| Role | Name | Date |
|---|---|---|
| Engineering lead | not signed: rehearsal only | not applicable |
| Operations | not signed: rehearsal only | not applicable |
