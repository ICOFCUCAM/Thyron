# Edge origin failing its health check

| Field | Value |
|---|---|
| Alert | `ThyronEdgeOriginUnhealthy` (THY-MON-29) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/infrastructure.yaml`](../../infra/monitoring/rules/infrastructure.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

The edge (M16, [design](../architecture/edge-and-dns-routing.md)) sends
staff to any healthy control-plane region and customers to their home
region's data plane only. Each origin is health-checked on the API's
`/health/ready`, which answers only when the API can reach its database.
The routing file is `infra/terraform/deployments/edge/example/routing.yaml`
(or the deployment's copy of it).

## Symptom

The origin's `/health/ready` has failed from every probe location for 5 minutes (`probe_success{job="thyron-edge-origins"}`), with label `plane` saying whether it is a control-plane or a data-plane origin.

## Impact

- **Control plane:** the edge has taken the region out of the staff rotation; staff are served by the other regions. If no region is left, the staff console is down (THY-MON-22 also fires).
- **Data plane:** the customers homed in that region cannot work. The edge does not send them anywhere else, and must not: a tenant is served only in its home region (ADR-0040). Requests that reach another data plane are answered 421 `residency.wrong_region` (THY-MON-24).

## Severity

SEV2 (major). Page the on-call engineer; acknowledge within 15 minutes (specification 23 §4). Raise to SEV1 when a data-plane origin is down for more than 30 minutes or the last control-plane origin is down.

## Immediate actions

1. Find the origin from the labels and open its health endpoint: `curl -sS -o /dev/null -w '%{http_code}\n' https://<health_check_host>/health/ready`.
2. Check the API in that region: `kubectl --context <region> -n thyron get pods -l app.kubernetes.io/name=core-api` and its readiness events.
3. A 503 from `/health/ready` with running pods means the database is unreachable: follow [database replication lag](database-replication-lag-high.md) and [backup](backup-failed.md) runbooks for a data plane, or [the control plane's region](control-plane-region-down.md) for the control plane.
4. Never point a data plane's host names at another region's data plane, and never configure the edge to retry a request elsewhere.

## Diagnosis

```promql
max by (deployment_id, region, plane, probe_location) (probe_success{job="thyron-edge-origins", deployment_id="$DEPLOYMENT"})
up{deployment_id="$DEPLOYMENT", job=~".*core-api.*"}
```

```sh
kubectl --context <region> -n thyron logs deploy/core-api --since=15m | grep -i 'health\|database'
dig +short <customer or staff host name>
```

If only some probe locations fail, the problem is on the network path, not the origin; the alert fires only when all fail.

## Escalation

Engineering lead after 30 minutes without the origin restored; CTO when a data plane's customers have been unable to work for 1 hour (NFR-AV-01) or no control-plane region is left.

## Recovery

Restore the API or its database in its own region. A data plane is recovered from its own backups, into a location its registration allows, never by moving its tenants. The alert clears when the health check passes again; the edge returns the origin to service by itself.

## Post-incident

Post-incident review within 5 business days (specification 23 §5.4): timeline, which health signal failed first, and whether the edge's thresholds (interval, failure count) fit.
