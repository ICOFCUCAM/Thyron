# API error budget burning fast

| Field | Value |
|---|---|
| Alert | `ThyronApiErrorBudgetFastBurn` (ALR-01) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/api.yaml`](../../infra/monitoring/rules/api.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

The share of API requests answered with a 5xx status is high enough that the deployment will spend its monthly error budget in days (14.4 times the sustainable rate over 1 hour and 5 minutes, or 6 times over 6 hours and 30 minutes). The objective is the deployment's contracted availability (99.9% shared cloud, 99.95% dedicated and vendor-operated national or sovereign deployments).

## Impact

Customers in the named national environment see failed requests: content cannot be saved, approvals or publishing requests fail. If it continues the monthly availability objective (NFR-AV-01 to NFR-AV-03) and the customer's SLA are breached.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge the page and declare a SEV2 incident; name an incident commander.
2. Check whether a release or configuration change went out in the last hours in this deployment (`kubectl -n thyron rollout history deployment/core-api`). If the errors started with it, roll back the application: [rollback.md](rollback.md).
3. Check whether the errors are in one national environment or all of them (query 1). One environment only points at its configuration or one customer's traffic; all of them points at the deployment.
4. Check the database: `/health/ready` on the API pods and the database's connection count and CPU. A database problem shows as errors on every route.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Error ratio by route and status over the last 30 minutes (PromQL):

```promql
sum by (http_route, http_response_status_code) (rate(http_server_request_duration_seconds_count{service="core-api", deployment_id="$DEPLOYMENT", national_environment="$ENV", http_response_status_code=~"5.."}[30m]))
```

1. Error ratio per national environment (PromQL):

```promql
slo:api_requests:error_ratio_rate30m{deployment_id="$DEPLOYMENT"}
```

Pods restarting or not ready:

```sh
kubectl -n thyron get pods -l app.kubernetes.io/name=core-api
kubectl -n thyron logs deployment/core-api --since=30m | grep '"level":"error"' | tail -50
```

Database connections and long transactions:

```sql
SELECT state, count(*) FROM pg_stat_activity GROUP BY state;
SELECT pid, now() - xact_start AS age, wait_event_type, left(query, 80) FROM pg_stat_activity
 WHERE xact_start IS NOT NULL ORDER BY age DESC LIMIT 10;
```

## Escalation

Engineering lead if not understood within 30 minutes or if the error ratio passes 5% (ThyronApiAvailabilityCritical, SEV1). Security on-call if errors are 403/RLS-related or traffic looks hostile.

## Recovery

Fix or roll back the cause; watch `slo:api_requests:error_ratio_rate5m` return below the budget rate. The alert clears when both windows are below 14.4 times (and 6 times) the budget. Record the budget spent in the incident.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
