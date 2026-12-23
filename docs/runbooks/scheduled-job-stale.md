# Retention round or authorisation expiry check not completing

| Field | Value |
|---|---|
| Alert | `ThyronScheduledJobStale` (THY-MON-46) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/operations.yaml`](../../infra/monitoring/rules/operations.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`) and `region`. Work only
inside the affected deployment; a shared-cloud deployment serves several
countries. The `job` label names the job: `retention` or `authorisation_expiry`.

## Symptom

`thyron_scheduled_job_last_success_timestamp_seconds` for the job is older than 26 hours (retention, nightly) or 3 hours (authorisation expiry, hourly).

## Impact

Retention: data past its period (specification 22 §4) is kept longer than the customer's policy says (NFR-PR-04); nothing is deleted early. Authorisation expiry: customers are not warned 30 and 7 days before a legal authorisation ends, and collection can stop at expiry without warning.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1).

## Immediate actions

1. Check that the core API runs with `WORKER_DATABASE_URL` (the log line `scheduled_operations` at start says `on`).
2. Read `thyron_scheduled_job_failures_total{job="..."}` and the core API's `scheduled job failed` log lines for the error.
3. A retention round that times out on a large tenant can be run with a smaller `RETENTION_BATCH`.

## Diagnosis

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only.

```sql
SELECT max(ran_at) FROM compliance.retention_runs;
SELECT max(noticed_at) FROM intelligence.authorisation_expiry_notices;
```

```promql
increase(thyron_scheduled_job_failures_total[6h])
```

## Escalation

Engineering lead; the compliance officer of the deployment if retention has not run for more than three days.

## Recovery

Fix the cause; the next interval runs the job again (both jobs are idempotent: retention skips what is already done and legal holds always; an expiry notice is sent once per threshold). The alert clears on the next success.

## Post-incident

Record the cause in the ticket. If retention missed more than one night, tell the affected customers' compliance officers (their retention runs list shows the gap).
