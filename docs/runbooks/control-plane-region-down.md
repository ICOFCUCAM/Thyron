# Global control plane lost a region

| Field | Value |
|---|---|
| Alert | `ThyronControlPlaneRegionDown` (THY-MON-22) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/regions.yaml`](../../infra/monitoring/rules/regions.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

The global control plane (staff console and global registries, M15) runs
active in every region of `CONTROL_PLANE_REGIONS`, one overlay per region
(`infra/k8s/overlays/control-plane-*`). Its database holds the global
registries only: one writer, with a replica in each other control-plane
region. Only the control plane fails over between regions; a data plane and
its tenants' data never leave their own region.

## Symptom

Fewer control-plane regions report a running API (`thyron_plane_info{plane="control"}`) than `CONTROL_PLANE_REGIONS` lists, for 5 minutes.

## Impact

Staff in the affected region are sent to another region by the edge; the
staff console and the global registries stay available from the others. If
the lost region held the database writer, staff changes (countries,
national configurations, deployments) fail until a replica is promoted;
reads continue from the replicas. Customers are not affected: data planes
serve their tenants without the control plane, and heartbeats are retried.

## Severity

SEV2 (major). Page the on-call engineer; acknowledge within 15 minutes (specification 23 §4). Raise to SEV1 if no control-plane region is left (the API probes then fire too).

## Immediate actions

1. Find the missing region: `count by (region) (thyron_plane_info{plane="control"})`.
2. Check the edge has taken the region out of rotation (health checks on `/health/ready` of each region's internal API).
3. If the region held the database writer and staff writes fail (THY-MON-30), promote the replica in a healthy region and move the writer endpoint (the host in `PLATFORM_DATABASE_URL` and `DATABASE_URL`) to it with the failover tool (M16). Run it first without `--execute` (a dry run that checks the plan):
   ```sh
   python3 -I infra/tools/control_plane_failover.py --regions <CONTROL_PLANE_REGIONS> \
     --writer <lost region> --to <healthy region> --overlays infra/k8s/overlays \
     --secret thyron/core-api:DATABASE_URL --secret thyron/control-plane:PLATFORM_DATABASE_URL
   # then again with: --execute --confirm <healthy region>
   ```
   It refuses a region outside `CONTROL_PLANE_REGIONS`, a list that differs from the overlays, a target that is not an available replica of the writer, and a writer that is still available (`--planned` is a switchover after staff writes are stopped, with `--max-lag-seconds`). It promotes, waits for the new writer, rewrites only the host in the named secret properties of each reachable region's store (never printing them), and prints the follow-up steps: refresh the ExternalSecrets and restart the API in every region, then set `writer_region` (and `writer_database_reference`) in every region's Terraform root (`infra/terraform/deployments/control_plane`).
4. Do not move any data plane: tenants stay in their own region.

## Diagnosis

Replace `$DEPLOYMENT` and the other placeholders with the alert's labels.

```promql
max by (region) (thyron_plane_info{deployment_id="$DEPLOYMENT", plane="control"})
up{deployment_id="$DEPLOYMENT"}
pg_replication_lag_seconds{deployment_id="$DEPLOYMENT"}
```

```sh
kubectl --context <region> -n thyron get pods -l app.kubernetes.io/name=core-api
kubectl --context <region> -n thyron logs deploy/core-api --since=15m | grep -i 'failed to start'
```

A process that refuses to start names the setting (for example
`CONTROL_PLANE_REGIONS: must list THYRON_REGION`).

## Escalation

Engineering lead after 30 minutes without a region restored or a writer promoted; CTO if the control plane has a single region left for more than 4 hours (NFR-DR-04 cloud plane RTO).

## Recovery

Restore the region, rebuild its database as a replica of the current writer (snapshot it first, then `terraform apply -replace=module.control_plane.module.region.aws_db_instance.control_plane` in its root; any other replica that still follows the lost writer is rebuilt the same way), and return it to the edge's rotation: the edge's health check on `/health/ready` puts it back by itself ([edge design](../architecture/edge-and-dns-routing.md)). The alert clears when every listed region reports again. Decide with the engineering lead whether to move the writer back.

## Post-incident

Post-incident review within 5 business days (specification 23 §5.4): timeline, measured recovery time against NFR-DR-04, and whether the failover steps should be automated.
