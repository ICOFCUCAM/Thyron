# National-scale load test report: <fill: national environment code>

Copy this file next to the run's `national-result.json` and `gate.json`, fill
every `<fill: …>`, and keep it with the release's test evidence. The gate
(`gate.py`, G7) refuses a report with a placeholder left. Times are UTC.

## Run

| Field | Value |
|---|---|
| National environment | <fill: code, as in the profile> |
| Profile | <fill: path and commit of the profile> |
| Projection | <fill: projection_source and projection_date of the profile> |
| Release | <fill: release version and commit> |
| Environment tested | <fill: staging environment name; never production> |
| Date and time (UTC) | <fill: start and end> |
| Scale | <fill: SCALE (1 = the projection)> |
| Ramp and steady minutes | <fill: as run> |
| Load generator | <fill: host, region, k6 version> |
| API replicas, workers, database | <fill: counts and sizes as deployed> |
| Switches | <fill: DASHBOARD_CACHE_TTL_SECONDS, DATABASE_READ_URL set or not, EVENT_BROKER, RUM_ENABLED> |

## Results

| Scenario | Rate asked | Requests | Failed | p50 / p95 / p99 | Target | Result |
|---|---|---|---|---|---|---|
| Sign-in (session reads) | <fill> | <fill> | <fill> | <fill> | NFR-PF-01; session p95 ≤ 1 s | <fill: pass or fail> |
| Dashboards | <fill> | <fill> | <fill> | <fill> | NFR-PF-01, NFR-PF-04 | <fill> |
| Search | <fill> | <fill> | <fill> | <fill> | NFR-PF-03 | <fill> |
| Live streams (open within) | <fill: concurrent streams> | <fill> | <fill> | <fill> | p95 ≤ 1 s to open | <fill> |
| Co-editing | <fill> | <fill> | <fill> | <fill> | NFR-PF-02 | <fill> |
| Publishing submissions | <fill> | <fill> | <fill> | <fill> | NFR-PF-05 | <fill> |

Gate verdict (`gate.py`): <fill: ready for launch, or not ready with the failed findings>

## Resources at peak

<fill: API and worker CPU and memory, database CPU, connections, replica lag, cache hit ratio (thyron_dashboard_cache_requests_total), broker publish lag (thyron_broker_publish_lag_seconds), outbox oldest unpublished age>

## What this run does not show

<fill: for example platform rate limits, real identity-provider sign-in, the web applications' rendering (measured by tools/perf and the page-speed beacon), behaviour with collectors writing at the same time>

## Findings and actions

<fill: bottlenecks found, their owners and dates; "none" if none>

## Sign-off

| Role | Name | Date |
|---|---|---|
| Engineering lead | <fill> | <fill> |
| Operations | <fill> | <fill> |
