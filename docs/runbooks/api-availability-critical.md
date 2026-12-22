# API availability below 95%

| Field | Value |
|---|---|
| Alert | `ThyronApiAvailabilityCritical` (ALR-01) |
| Severity | SEV1 (critical) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/api.yaml`](../../infra/monitoring/rules/api.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

More than 5% of valid API requests fail over both the last hour and the last 5 minutes in one deployment and national environment.

## Impact

A core function is unavailable for many customers (SEV1, specification 23 §5.1). Publishing, approvals and dashboards fail. Scheduled publications may still run in the workers, but customers cannot see or control them.

## Severity

SEV1 (critical). Page. Acknowledge within 5 minutes; respond within 15 minutes (specification 23 §4 and §5.1). Declare an incident with an incident commander. Customer updates every 30 minutes.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge within 5 minutes. Declare a SEV1 incident; assign an incident commander, a technical lead, a communications lead and a scribe (specification 23 §5.2).
2. If a release went out in the last hours, roll back the application now: [rollback.md](rollback.md). Do not wait for the diagnosis.
3. If customers could be harmed by publications going out while they cannot see or stop them, consider the emergency publication suspension for the affected tenants (specification 23 §6 step 2); queued jobs are held, not deleted.
4. Update the status page and notify affected customers within 1 hour; then every 30 minutes.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Is it all national environments of the deployment? (PromQL):

```promql
1 - slo:api_requests:error_ratio_rate5m{deployment_id="$DEPLOYMENT"}
```

Readiness and recent restarts:

```sh
kubectl -n thyron get pods -o wide
kubectl -n thyron describe deployment/core-api | tail -20
kubectl -n thyron get events --sort-by=.lastTimestamp | tail -30
```

Database reachable and not saturated:

```sql
SELECT count(*) AS connections, max(now() - xact_start) AS oldest_transaction FROM pg_stat_activity;
```

## Escalation

Engineering lead immediately; CTO if not mitigated within 1 hour. Security lead joins if a security cause is suspected.

## Recovery

Mitigate (rollback, scale, failover), confirm availability above 99% for 15 minutes, keep the incident open until the cause is understood. Close with a review date.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
