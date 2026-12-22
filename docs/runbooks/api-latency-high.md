# API latency above twice the target

| Field | Value |
|---|---|
| Alert | `ThyronApiLatencyHigh` (ALR-02) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/api.yaml`](../../infra/monitoring/rules/api.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

The 95th percentile server-side latency of one API class (interactive reads, writes, search, analytics, asynchronous submissions or authentication) is more than twice its NFR-PF target for 10 minutes. Targets: 250 ms, 400 ms, 800 ms, 1.5 s, 400 ms and 500 ms.

## Impact

The product is slow for customers in the named national environment. Not an outage; can precede one if a resource is saturating.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Customer updates daily if customers are affected.

## Immediate actions

1. Open a ticket; no page.
2. Find the slow routes (first query) and check the database for slow queries and lock waits.
3. Check CPU and memory of the API pods and whether the autoscaler is at its maximum.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

p95 by route within the class (PromQL):

```promql
histogram_quantile(0.95, sum by (le, http_route) (rate(http_server_request_duration_seconds_bucket{service="core-api", deployment_id="$DEPLOYMENT", api_class="$CLASS"}[10m])))
```

Slow statements and lock waits:

```sql
SELECT pid, now() - query_start AS running, wait_event_type, wait_event, left(query, 80)
  FROM pg_stat_activity WHERE state = 'active' ORDER BY running DESC LIMIT 15;
```

Autoscaler state:

```sh
kubectl -n thyron get hpa
```

## Escalation

Engineering lead if latency keeps rising or if availability alerts start.

## Recovery

Scale, fix the slow query (index, plan) or roll back a regressing release. The alert clears when p95 is under twice the target.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
