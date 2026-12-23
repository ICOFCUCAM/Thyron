# External metrics API unavailable

| Field | Value |
|---|---|
| Alert | `ThyronMetricsAdapterUnavailable` (THY-MON-31) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/infrastructure.yaml`](../../infra/monitoring/rules/infrastructure.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

The worker HorizontalPodAutoscaler (`infra/k8s/base/worker.yaml`) scales on
`thyron_queue_depth` per queue through the External metrics API, which the
Prometheus adapter serves (`infra/k8s/platform/prometheus-adapter`, M16,
rule K19). Without it the autoscaler falls back on CPU and memory.

## Symptom

For 10 minutes, the API server reports the APIService `v1beta1.external.metrics.k8s.io` unavailable (`aggregator_unavailable_apiservice`), or the adapter's scrape is down (`up{job="prometheus-adapter"}`).

## Impact

The workers no longer scale on queue depth; publishing and AI backlogs, which do not show as CPU, wait longer. Work is not lost. THY-MON-25 may follow if a queue grows.

## Severity

SEV3 (minor). Handle within working hours unless THY-MON-25 also fires; then treat it as part of that incident.

## Immediate actions

1. `kubectl get apiservice v1beta1.external.metrics.k8s.io -o jsonpath='{.status.conditions[?(@.type=="Available")]}'`
2. `kubectl -n observability get pods -l app.kubernetes.io/name=prometheus-adapter` and their logs.
3. Check that the worker autoscaler still has CPU and memory metrics: `kubectl -n thyron describe hpa worker`.
4. If a queue is growing, raise the worker minimum temporarily (`kubectl -n thyron patch hpa worker -p '{"spec":{"minReplicas":<n>}}'`) within the database's connection budget (infra/README.md), and revert after recovery.

## Diagnosis

```promql
max by (deployment_id, region) (aggregator_unavailable_apiservice{name="v1beta1.external.metrics.k8s.io", deployment_id="$DEPLOYMENT"})
max by (deployment_id, region, queue) (thyron_queue_depth{deployment_id="$DEPLOYMENT"})
```

```sh
kubectl get --raw "/apis/external.metrics.k8s.io/v1beta1/namespaces/thyron/thyron_queue_depth?labelSelector=queue%3Dpublishing"
kubectl -n observability get certificate prometheus-adapter-serving
```

Common causes: the adapter cannot reach Prometheus (its `--prometheus-url`, or the NetworkPolicy's Prometheus selector), its serving certificate expired or the CA bundle was not injected (cert-manager), or the image could not be pulled.

## Escalation

Engineering lead if not restored within one working day, or at once if THY-MON-25 fires with it.

## Recovery

Fix the cause and wait for the APIService to report Available; the autoscaler resumes scaling on queue depth by itself. Revert any temporary worker minimum.

## Post-incident

A review only if work was delayed beyond its objective (specification 23 §5.4).
