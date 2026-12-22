# API availability below objective over the last hour

| Field | Value |
|---|---|
| Alert | `ThyronApiAvailabilityBelowTarget` (ALR-01) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/api.yaml`](../../infra/monitoring/rules/api.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

Availability of the API over the rolling hour is below the deployment's objective (specification 23 ALR-01, condition as written there), with at least 0.1 valid requests a second.

## Impact

Customers in the named national environment saw failed requests in the last hour. One hour below 99.9% is not yet a monthly breach, but it spends a large part of the budget.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge and declare a SEV2 incident.
2. Follow the first steps of [api-error-budget-fast-burn.md](api-error-budget-fast-burn.md): recent changes, one environment or all, database health.
3. If availability is below 95%, ThyronApiAvailabilityCritical (SEV1) also fires: follow that runbook.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Availability over the last hour per national environment (PromQL):

```promql
1 - slo:api_requests:error_ratio_rate1h{deployment_id="$DEPLOYMENT"}
```

Errors by route (PromQL):

```promql
sum by (http_route, http_response_status_code) (rate(http_server_request_duration_seconds_count{service="core-api", deployment_id="$DEPLOYMENT", http_response_status_code=~"5.."}[1h]))
```

## Escalation

As for the fast-burn alert: engineering lead after 30 minutes.

## Recovery

The alert clears once the rolling hour is back above the objective. Note in the incident how much of the monthly budget was used.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
