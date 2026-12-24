# Synthetic journey failing or not running

| Field | Value |
|---|---|
| Alert | `ThyronSyntheticJourneyFailing` (THY-MON-66) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/reliability.yaml`](../../infra/monitoring/rules/reliability.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
and `region` (the deployment whose database records the runs),
`environment` (the target the journeys ran against: staging or production)
and `journey` (`sign_in`, `dashboard`, `alert`, `incident`, `case`,
`publish_approval`, `website`). Work only inside the affected deployment.

## Symptom

`thyron_synthetic_journey_last_result{journey="..."}` is 0, or
`thyron_synthetic_journey_last_run_timestamp_seconds` is more than 30 minutes
old although the journeys run every 15 minutes
(`.github/workflows/synthetic.yml`, `tests/e2e/synthetic/journeys.mjs`).

## Impact

A failing journey means customers probably cannot do the same thing: sign
in, see their dashboard, or open alerts, incidents, cases, the approvals
queue or the public website. When every journey after `sign_in` shows
`skipped` with "sign-in failed", the cause is the sign-in. Runs that stopped
mean the availability of the web application (NFR-AV-05) is not being
measured.

## Severity

SEV2 (major). Page. Respond within 30 minutes (specification 23 §5.1). If
customers report the same failure, declare an incident and publish it on
the status page (staff console, Status page).

## Immediate actions

1. Open the last run of the workflow "synthetic journeys": each journey prints one JSON line with `ok`, `error` and `timings_ms` (no tokens, cookies or query strings are printed).
2. Open the journey's screen yourself in the target environment with a normal account. If it fails for you too, treat it as a customer-facing outage: declare an incident.
3. If only the synthetic account fails (`sign_in` with a password or one-time-code error), check the account in the identity provider: locked, password expired, second factor reset. Rotate its secrets (`THYRON_SYNTHETIC_USERNAME`, `THYRON_SYNTHETIC_PASSWORD`, `THYRON_SYNTHETIC_TOTP_SECRET`) in the `synthetic` environment of the repository; never paste them in a ticket.
4. If the runs stopped: check that the workflow is enabled, that the repository variable `THYRON_SYNTHETIC_APP_URL` is still set, and that `THYRON_RELIABILITY_DATABASE_URL` reaches the database (the run's summary line says `recorded`).

## Diagnosis

```promql
thyron_synthetic_journey_last_result{deployment_id="<id>"}
slo:synthetic_journeys:success_ratio_30d{deployment_id="<id>"}
```

The staff console's Reliability page lists the recent runs with their
detail. Database queries need just-in-time production access (NFR-SE-09):

```sql
SELECT check_name, result, finished_at, detail FROM operations.reliability_runs
 WHERE kind = 'synthetic' ORDER BY finished_at DESC LIMIT 20;
```

A journey that fails with "took N ms (budget M ms)" is slow, not broken:
look at the API latency dashboards (`ThyronApiLatencyHigh`).

## Escalation

Engineering lead; the incident commander when customers are affected.

## Recovery

Fix the cause; the next run (within 15 minutes) clears the alert. A
deliberate pause (maintenance) is announced on the status page; the
workflow can be disabled for the window and enabled again after it.

## Post-incident

Record the cause and the duration in the ticket. Failed runs count against
the synthetic-journeys SLO (`infra/monitoring/slos/slos.yaml`); when the
failure was the synthetic account's, not the service's, say so in the
monthly service-level review.
