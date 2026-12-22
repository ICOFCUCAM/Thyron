# Queue larger than twice the worker count

| Field | Value |
|---|---|
| Alert | `ThyronQueueDepthHigh` (THY-MON-04) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/queues.yaml`](../../infra/monitoring/rules/queues.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

A work queue (publishing, AI tasks, takedowns, monitoring collection, data exports) has held more than twice as many due items as available worker replicas for 15 minutes: the scale trigger of specification 23 §8.

## Impact

Work is delayed; if it grows, queue-delay and age alerts follow.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Customer updates daily if customers are affected.

## Immediate actions

1. Check whether the worker autoscaler is at its maximum (`kubectl -n thyron get hpa worker`).
2. If the queue is growing and the workers are healthy, raise the maximum replicas within the database's connection budget.
3. If workers are not consuming, find why (logs, database locks).

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Depth and workers (PromQL):

```promql
thyron_queue_depth{deployment_id="$DEPLOYMENT"}
kube_deployment_status_replicas_available{deployment_id="$DEPLOYMENT", namespace="thyron", deployment="worker"}
```

Worker health:

```sh
kubectl -n thyron get pods -l app.kubernetes.io/name=worker
kubectl -n thyron top pods
```

## Escalation

Engineering lead if scaling does not help; capacity review (specification 23 §8) if it recurs.

## Recovery

The alert clears when the queue is below twice the worker count. Record the peak for the monthly capacity review.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
