# Operating THYRON on Contabo

Contabo (D-37) rents servers and object storage but runs no managed
Kubernetes, database, cache, key service, load balancer or DNS. THYRON's
operators therefore do what a managed service would do. These procedures
cover it; they are not tied to one alert, so they live here rather than in
the alert runbooks of the parent directory, which they complement (for
example [database replication lag](../database-replication-lag-high.md) and
[global control plane lost a region](../control-plane-region-down.md)).

The infrastructure is described in
[`infra/terraform/modules/contabo/README.md`](../../../infra/terraform/modules/contabo/README.md).
All times are UTC. Nothing here assumes a country, region or time zone.

| Procedure | When |
|---|---|
| [Database failover](database-failover.md) | a database primary is lost (in a region; or the control plane's writer region) |
| [Backups and point-in-time recovery](backup-restore.md) | restoring a database, the restore check, a lost backup location |
| [Kubernetes cluster upgrade](cluster-upgrade.md) | a k3s release, an operating-system update that needs a reboot |
| [Server replacement](server-replacement.md) | a failed or compromised server, a change of image, size or SSH keys |

## Rules for every procedure

- **Two people.** A change to a production database or cluster is made by one
  operator and checked by a second (spec 23 §5); both are named in the change
  record.
- **One server at a time.** Never take down two etcd servers, or both
  database servers, of a stack at once.
- **Secrets stay in the secret store.** Fill the shell's environment from it
  for the step (`read -rs NAME; export NAME`), never write a secret into a
  file, a command line or the change record, and `unset` it afterwards.
- **SSH only from the operators' addresses** (`admin_cidrs`), as user
  `admin`. Check a new server's host key against the cloud-init output on
  Contabo's console before trusting it.
- **Terraform state.** Without state locking (Terraform 1.10's
  `use_lockfile` needs conditional writes from the state store, to be
  verified with `check_object_lock.py --only conditional-create`), only one
  operator applies a stack at a time; say so in the operations channel
  before `terraform apply`.

## The tools

| Tool | Does |
|---|---|
| `infra/tools/contabo_bootstrap.py` | joins servers to the cluster, creates the databases and their standbys, delivers backup and Redis secrets, opens the encrypted database volume after a reboot (`--step unlock`) |
| `infra/tools/control_plane_failover.py --provider contabo` | promotes a control-plane region's standby to writer, moving the secret stores' database host |
| `sudo thyron-postgres status` (on a database server) | recovery state, upstream, replay lag |
| `sudo thyron-postgres promote` | makes a standby the primary, then starts its backups |
| `infra/tools/check_object_lock.py` | checks a bucket against the evidence rules |
