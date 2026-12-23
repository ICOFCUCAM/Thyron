# Contract-lifecycle check not running

| Field | Value |
|---|---|
| Alert | `ThyronCommercialLifecycleCheckStale` (THY-MON-41) |
| Severity | SEV3 |
| Routed to | Commercial administration, then the platform on-call engineer |
| Rule file | [`infra/monitoring/rules/commercial.yaml`](../../infra/monitoring/rules/commercial.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the global control plane's code in `global.deployments`) and `region`. The
check runs on the global control plane only (migration 0035), with its own
login (`COMMERCIAL_LIFECYCLE_DATABASE_URL`, a member of
`thyron_commercial_lifecycle` only); never on a data plane.

## Symptom

For 30 minutes, `time() - max(thyron_commercial_lifecycle_last_run_timestamp_seconds)` is above three hours: no control-plane region has completed a run (`global.commercial_lifecycle_runs`).

## Impact

Commercial, not technical. Until the check runs: renewal alerts are not raised at the contracted notice windows (C-011); approved amendments are not applied on their effective date (C-008); ended maintenance periods stay active in the records; and the licence series go stale, so THY-MON-15, 16, 17 and 40 may be wrong. Licence standing itself does not depend on the check: the database computes it from the dates, so modules start and stop on time.

## Severity

SEV3. No page. Handled in working hours, the same day.

## Immediate actions

1. A commercial administrator applies amendments due today by hand on each affected contract (`POST /api/v1/global/contracts/{contractId}/amendments/apply`); the check does the same on its next run, so nothing is applied twice.
2. Check the renewal list (`GET /api/v1/global/renewal-alerts`) against contracts ending within 90 days.
3. Find why the check does not run (Diagnosis).

## Diagnosis

Replace `$DEPLOYMENT` with the alert's label.

```promql
time() - max(thyron_commercial_lifecycle_last_run_timestamp_seconds{deployment_id="$DEPLOYMENT"})
sum by (region, status) (increase(thyron_commercial_lifecycle_checks_total{deployment_id="$DEPLOYMENT"}[3h]))
increase(thyron_commercial_lifecycle_failures_total{deployment_id="$DEPLOYMENT"}[3h])
```

In a healthy control plane one region reports `ran` about once per interval and the others `recent`, `busy` or `replica`. No series at all: no region has `COMMERCIAL_LIFECYCLE_DATABASE_URL` set (the `control-plane-secrets` key is missing) or the process logs `commercial_lifecycle: false` at start. Only `replica`: every region's login reaches a replica; point the URL at the writer endpoint ([control-plane-region-down.md](control-plane-region-down.md)). Failures: `kubectl -n thyron logs deploy/api --since=3h | grep 'contract lifecycle check failed'` (login missing, migration 0035 not applied, or a contract whose amendment cannot be applied: the error names it).

## Escalation

Platform on-call engineer if the login, the secret or the database is the cause; commercial lead if an amendment cannot be applied.

## Recovery

Clears on the next completed run. A run catches up: it raises the nearest notice window that has come for each licence and applies every amendment whose date has passed.

## Post-incident

Record the cause in the ticket. If amendments were applied late, tell the account managers of the contracts concerned.
