# API error budget burning steadily

| Field | Value |
|---|---|
| Alert | `ThyronApiErrorBudgetSlowBurn` (ALR-01) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/api.yaml`](../../infra/monitoring/rules/api.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

Over 1 to 3 days the API has failed requests at or above the rate that would spend the whole monthly error budget (3 times over 1 day and 2 hours, or 1 time over 3 days and 6 hours).

## Impact

No acute outage, but the deployment is on course to miss its monthly availability objective. Usually one route or one dependency failing intermittently.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Customer updates daily if customers are affected.

## Immediate actions

1. Open a ticket for working hours (UTC); no page.
2. Find the routes that contribute most errors (first query) and the time they started.
3. Check for a recent release, a connector or a database maintenance window that matches.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Routes contributing most errors over 1 day (PromQL):

```promql
topk(10, sum by (http_route, http_response_status_code) (increase(http_server_request_duration_seconds_count{service="core-api", deployment_id="$DEPLOYMENT", http_response_status_code=~"5.."}[1d])))
```

Budget remaining this month, roughly (PromQL):

```promql
1 - (slo:api_requests:error_ratio_rate3d{deployment_id="$DEPLOYMENT"} / on (deployment_id) group_left () slo:api_availability:error_budget)
```

## Escalation

Engineering lead if the cause is not found within 2 working days, or earlier if the fast-burn alert fires.

## Recovery

Fix the failing route or dependency; the alert clears when the 1-day and 3-day windows fall below the thresholds.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
