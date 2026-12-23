# Control plane without exactly one database writer

| Field | Value |
|---|---|
| Alert | `ThyronControlPlaneWriterNotSingle` (THY-MON-30) |
| Severity | SEV2 (major) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/infrastructure.yaml`](../../infra/monitoring/rules/infrastructure.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

The global control plane's database (the global registries only, no tenant
data) has one writer, in `writer_region`, and a cross-region replica in each
other region of `CONTROL_PLANE_REGIONS`
(`infra/terraform/deployments/control_plane`). A replica is promoted with
`infra/tools/control_plane_failover.py`, and a former writer is rebuilt as a
replica, never merged back.

## Symptom

The control-plane databases of `deployment_id` report a number of writers other than one (`pg_replication_is_replica == 0`) for 2 minutes. `$value` is the number.

## Impact

- **No writer:** staff changes to countries, national configurations, deployments, the catalogue and licences fail; reads continue from the replicas. Data planes keep serving their tenants.
- **Two or more writers (split brain):** a former writer came back after a promotion and accepts writes; staff in different regions may write different registries. No tenant data is involved.

## Severity

SEV2 (major). Page the on-call engineer; acknowledge within 15 minutes (specification 23 §4).

## Immediate actions

1. List the databases and their role: `count by (region) (pg_replication_is_replica{deployment_id="$DEPLOYMENT"} == 0)`.
2. **No writer:** promote the replica of a healthy region (dry run first):
   ```sh
   python3 -I infra/tools/control_plane_failover.py --regions <CONTROL_PLANE_REGIONS> \
     --writer <old writer region> --to <healthy region> --overlays infra/k8s/overlays \
     --secret thyron/core-api:DATABASE_URL --secret thyron/control-plane:PLATFORM_DATABASE_URL
   # then the same with --execute --confirm <healthy region>
   ```
   It refuses a writer that is still available (use `--planned` only for a switchover once staff writes are stopped), a target that is not a replica of the writer, and a region list that differs from the overlays.
3. **Two writers:** keep the one that `writer_region` names in the Terraform roots. Stop the API in the other region first (`kubectl --context <region> -n thyron scale deployment/core-api --replicas=0`) so it takes no more writes, then snapshot that database and rebuild it as a replica (Recovery).

## Diagnosis

```promql
max by (deployment_id, region) (pg_replication_is_replica{deployment_id="$DEPLOYMENT"})
max by (deployment_id, region) (pg_replication_lag_seconds{deployment_id="$DEPLOYMENT"})
count by (region) (thyron_plane_info{deployment_id="$DEPLOYMENT", plane="control"})
```

```sh
# AWS reference: role and source of each region's database
aws rds describe-db-instances --db-instance-identifier thyron-cp-<region> --region <region> \
  --query 'DBInstances[0].[DBInstanceStatus,ReadReplicaSourceDBInstanceIdentifier]'
```

## Escalation

Engineering lead after 30 minutes without exactly one writer; CTO if staff writes have failed for more than 4 hours (NFR-DR-04 cloud plane RTO), or if writes diverged in a split brain (someone must decide which registry changes to re-apply).

## Recovery

1. Set `writer_region` to the writer in every region's Terraform root, and `writer_database_reference` to its ARN in each other region; apply the writer's region first.
2. Rebuild every other region's database as a replica of the writer: snapshot it, then `terraform apply -replace=module.control_plane.module.region.aws_db_instance.control_plane` (turn off deletion protection for that run only).
3. Compare the snapshot of a former writer with the writer for staff changes made after the promotion (the audit log names them) and re-apply any that are missing, through the staff console.
4. The alert clears when exactly one writer is reported.

## Post-incident

Post-incident review within 5 business days (specification 23 §5.4): timeline, writes lost or diverged, measured recovery time against NFR-DR-04.
