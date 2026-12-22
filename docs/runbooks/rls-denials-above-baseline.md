# Row-level security errors above baseline

| Field | Value |
|---|---|
| Alert | `ThyronRlsDenialsAboveBaseline` (ALR-06) |
| Severity | SEV2 (major) |
| Routed to | Security on-call (24/7): security lead, then CISO |
| Rule file | [`infra/monitoring/rules/integrity.yaml`](../../infra/monitoring/rules/integrity.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

Production logs show row-level security errors (SQLSTATE 42501) at more than three times their 7-day rate (specification 23 ALR-06).

## Impact

Either someone is trying to reach another tenant's data (the database refuses it), or a release broke the request context so legitimate requests fail. Isolation itself holds; the errors are the database refusing.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge and treat as a suspected security incident.
2. Check whether a release went out just before; if the errors follow it and hit many tenants, it is probably a context defect: roll back ([rollback.md](rollback.md)).
3. If concentrated on one user, token or address, it is probably probing: disable the user or token and preserve the logs.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Errors by route and user (logs):

```sh
kubectl -n thyron logs deployment/core-api --since=1h | grep -E '42501|row-level security' | head -100
```

Rate (PromQL):

```promql
sum by (service) (rate(thyron_log_rls_errors_total{deployment_id="$DEPLOYMENT"}[15m]))
```

## Escalation

Security lead; engineering lead for a context defect.

## Recovery

Fix the defect or block the actor. Confirm the rate returns to baseline. If any cross-tenant read might have succeeded, run the isolation suite against the release and escalate to SEV1.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
