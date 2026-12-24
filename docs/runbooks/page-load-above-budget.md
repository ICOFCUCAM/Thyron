# Pages load slowly for real visitors

| Field | Value |
|---|---|
| Alert | `ThyronPageLoadAboveBudget` (THY-MON-64) |
| Severity | Notice |
| Routed to | Platform on-call (24/7): engineering lead |
| Rule file | [`infra/monitoring/rules/performance-scale.yaml`](../../infra/monitoring/rules/performance-scale.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`,
`region`, `app` (client-portal, agency-portal, global-admin, partner-portal)
and `country` (from the edge's country header; `unknown` when the edge sends
none). Work only inside the affected deployment.

## Symptom

THYRON's own page-speed beacon (real-user monitoring, M22) reports that the 75th percentile of the first contentful paint of full page loads of one application in one country is over 2 seconds (NFR-PF-11) for 30 minutes, with at least 50 page loads in the window. The beacon is only sent where the national environment switched it on (`RUM_ENABLED` on the API and `THYRON_RUM_ENABLED` on the web component), and never by browsers with Do Not Track or Global Privacy Control.

## Impact

The application works and its data is right; visitors in that country wait longer for pages than NFR-PF-11 and the budgets of specification 20 §15.1. Nothing personal is measured: the series hold the application, the country and the timing only.

## Severity

Notice. No page. Look within a business day. Raise to SEV3 when it is every country of the deployment (the origin or a release is slow, not one country's networks) or when the API's own latency alert (ALR-02) fires too.

## Immediate actions

1. Compare the countries and applications: one country only points to its networks or its edge location; every country points to the release or the origin.
2. Check whether a release went out in the hour before the alert (`thyron_rum_timing_seconds` by `timing`: a higher `ttfb` points to the origin or the edge; higher `fcp` and `lcp` with the same `ttfb` point to the page's own size or code).
3. Check the API's latency (ALR-02) and the dashboards' cache and read replica (`thyron_dashboard_cache_requests_total`, `thyron_read_queries_total`): slow data makes screens slow after they appear, which `route` timings show.

## Diagnosis

```promql
histogram_quantile(0.75, sum by (timing, le) (rate(thyron_rum_timing_seconds_bucket{deployment_id="$DEPLOYMENT", app="$APP", country="$COUNTRY", nav="load"}[30m])))
histogram_quantile(0.75, sum by (le) (rate(thyron_rum_timing_seconds_bucket{deployment_id="$DEPLOYMENT", app="$APP", timing="route"}[30m])))
sum by (outcome) (rate(thyron_rum_beacons_total{deployment_id="$DEPLOYMENT"}[30m]))
```

Measure the release's built applications against the budgets with the same throttling as CI: `node tools/perf/check-bundles.mjs` and `node tools/perf/page-timing.mjs <app>`. A bundle over its budget fails CI, so a new regression is more likely the origin, the edge or the network than the code.

## Escalation

Engineering lead. When the edge or a country's network is the cause, the edge provider's support (the deployment's edge contract, `infra/terraform/deployments/edge`).

## Recovery

The alert clears when the 75th percentile is under 2 seconds for 30 minutes. Rolling back a release that made pages slower follows [rollback.md](rollback.md).

## Post-incident

Record the cause, the countries and applications affected and for how long. If the budget itself is wrong for a country's networks, record the measurement and propose a change of tools/perf/budgets.json and specification 20 §15.1; do not raise the alert's threshold alone.
