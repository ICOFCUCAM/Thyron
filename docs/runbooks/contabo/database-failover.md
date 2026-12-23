# Database failover on Contabo

Contabo runs no managed database: each stack has two PostgreSQL 16 servers
(`<name>-db-0`, `<name>-db-1`). Promotion is always an operator's decision,
never automatic, so a network partition cannot create two primaries.

| Stack | db-0 | db-1 |
|---|---|---|
| Data plane; control plane, writer region | primary | standby of db-0 (private network) |
| Control plane, replica region | standby of the writer region's db-0 (public network, TLS) | standby of db-0 (cascading) |

`database_host_name` is the host in `DATABASE_URL`: in public DNS it names
the primary's public address (other control-plane regions use it); inside
the cluster a CoreDNS `hosts` entry names its private address.

## 1. Decide

1. On each database server of the stack: `sudo thyron-postgres status`.
   - `in_recovery: false` on db-0 and it answers: the primary is up. Look
     for the real fault ([replication lag](../database-replication-lag-high.md),
     the API's errors); do not fail over.
   - db-0 does not answer over SSH or PostgreSQL for 5 minutes, and Contabo's
     console shows the server stopped, unreachable or its host failed: go on.
2. Note the standby's `lag_seconds`: writes the primary took after it are lost
   (the RPO). If db-0 may come back within the recovery-time objective and
   the lag matters more than the time, wait and escalate (engineering lead).
3. Make sure db-0 cannot come back as a primary while the standby is
   promoted: in Contabo's panel, stop db-0 (or, if the panel does not
   answer, remove its addresses from the stack's firewall rules by
   `terraform apply` with db-0's public address left out of `peer_cidrs`
   elsewhere). Record what you did.

## 2. Promote, in a region

For a data plane, or the control plane's writer region when its db-1 is
healthy and the region is otherwise up:

```bash
ssh admin@<db-1 address> sudo thyron-postgres promote
ssh admin@<db-1 address> sudo thyron-postgres status    # in_recovery: false
```

`promote` creates the backup stanza and runs a full backup on the new
primary (a new timeline).

Then move the host name:

1. Public DNS: `database_host_name` to db-1's public address (control plane).
2. The cluster: edit the CoreDNS `hosts` entry (ConfigMap
   `coredns-custom` in `kube-system`) to db-1's private address, then
   `kubectl -n thyron rollout restart deployment/core-api deployment/worker`
   (and `deployment/global-admin` on the control plane).
3. The overlay's `allow-database` already lists both database servers
   (`data_subnet_cidrs`), so no NetworkPolicy changes.
4. Control plane: every other region's db-0 followed the old primary. Rebuild
   each as a standby of the new one (section 4).

## 3. Promote across regions (the control plane's writer region is lost)

Use the tool; it refuses while the writer still answers:

```bash
python3 -I infra/tools/control_plane_failover.py --provider contabo \
  --regions region-a,region-b --writer region-a --to region-b \
  --identifier-template 'thyron-cp-{region}-db-0' \
  --endpoint-template 'db.{region}.control-plane.example' \
  --vault-addr-template 'https://vault.{region}.example' \
  --secret thyron/core-api:DATABASE_URL --secret thyron/control-plane:PLATFORM_DATABASE_URL \
  --overlays infra/k8s/overlays
# check the plan, then add: --execute --confirm region-b   (VAULT_TOKEN in the environment)
```

The identifiers are SSH host names in the operator's SSH configuration
(each a `Host` entry with the server's public address). Then follow the
tool's "next" steps, and [the control-plane runbook](../control-plane-region-down.md).

## 4. Rebuild the other regions (and the old primary)

A standby that followed a lost or demoted primary is rebuilt, never merged
back. For each, one at a time:

1. Terraform: in every control-plane stack set `writer_region` to the new
   writer's region and `writer_database_reference` to its
   `database_reference` (the promoted server's public address, which the
   region's stack reports as `database_reference` only if it was db-0; if
   db-1 was promoted, give its public address), and apply. Only the role and
   recorded settings change; servers are not reinstalled.
2. On the server to rebuild, stop PostgreSQL and move its cluster aside (keep
   it until the new standby is in sync):
   `sudo systemctl stop postgresql@16-main && sudo mv /var/lib/postgresql/16/main /var/lib/postgresql/16/main.old-$(date -u +%Y%m%dT%H%M%SZ)`
3. Create it again as a standby:
   `contabo_bootstrap.py --inventory <this stack> --step database --writer-inventory <writer stack> --execute`
   recreates only what is missing: if the encrypted volume exists, run the
   standby step by hand instead —
   `sudo thyron-postgres slot <name>` on the new upstream, then
   `sudo thyron-postgres standby <upstream> <name>` on this server with the
   JSON on stdin as `contabo_bootstrap.py` sends it.
4. When `thyron-postgres status` shows a small lag, delete the `main.old-*`
   directory, and drop replication slots nobody uses on the upstream
   (`SELECT slot_name, active FROM pg_replication_slots;` then
   `SELECT pg_drop_replication_slot('<name>');` for inactive ones), so WAL
   is not kept for them.

## 5. Afterwards

- Check that backups run on the new primary
  ([backups](backup-restore.md), "Check the backups").
- Record the promotion, the lag (RPO) and the time (RTO) in the incident.
