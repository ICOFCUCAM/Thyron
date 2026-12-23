# Worker autoscaler blind or at its maximum

| Field | Value |
|---|---|
| Alert | `ThyronWorkerAutoscalingImpaired` (THY-MON-25) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/regions.yaml`](../../infra/monitoring/rules/regions.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

Workers scale on queue depth (M15): the worker HorizontalPodAutoscaler reads
`thyron_queue_depth` for each queue through the Prometheus adapter
(`infra/k8s/platform/prometheus-adapter`), aiming at no more than two due
items per worker (specification 23 §8), with CPU and memory as a floor.

## Symptom

For 15 minutes, either the queue depths have not been read for more than 2 minutes (`thyron_queue_sample_timestamp_seconds` is stale: the autoscaler holds its current count), or the workers are at their maximum replicas while a queue holds more than twice their number.

## Impact

Work is delayed, not lost: jobs stay queued. Publishing may start late (ALR-03) and AI tasks wait longer (NFR-PF-09).

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1).

## Immediate actions

1. `kubectl -n thyron describe hpa worker`: look for `FailedGetExternalMetric` (adapter or Prometheus down, or the series missing) or `ScalingLimited` (at the maximum).
2. Blind: check that worker pods are ready and that `thyron_queue_sample_failures_total` is not rising (database reachable, migration 0031 applied).
3. At the maximum: raise `maxReplicas` in the overlay within the database's connection budget (each worker holds up to 3 workers' connections and up to `DATABASE_POOL_MAX` application connections), or find what slows each job.

## Diagnosis

Replace `$DEPLOYMENT` and the other placeholders with the alert's labels.

```promql
time() - max(thyron_queue_sample_timestamp_seconds{deployment_id="$DEPLOYMENT"})
increase(thyron_queue_sample_failures_total{deployment_id="$DEPLOYMENT"}[15m])
max by (queue) (thyron_queue_depth{deployment_id="$DEPLOYMENT"})
kube_horizontalpodautoscaler_status_current_replicas{deployment_id="$DEPLOYMENT", horizontalpodautoscaler="worker"}
```

```sh
kubectl get --raw "/apis/external.metrics.k8s.io/v1beta1/namespaces/thyron/thyron_queue_depth?labelSelector=queue%3Dpublishing"
kubectl -n thyron logs deploy/worker --since=15m | grep 'queue depths could not be read'
```

## Escalation

Engineering lead if the queues keep growing at the maximum; a capacity review (specification 23 §8) if it recurs.

## Recovery

The alert clears when the depths are read again and the workers are below their maximum or the queues below twice their number. Record the peak for the monthly capacity review.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
