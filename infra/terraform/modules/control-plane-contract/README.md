# Control-plane contract (provider-neutral)

One region of THYRON's global control plane is one Terraform stack
(`deployments/control_plane`, one example root per region). Every stack passes
its placement through this module, which needs no provider and refuses at
plan time:

- fewer than two regions in `control_plane_regions`, a repeated region, or a
  code that is not a region code;
- a list that names other regions than `control_plane_regions_setting`, the
  `CONTROL_PLANE_REGIONS` value of the Kubernetes overlays (rule K16 keeps the
  overlays consistent; rule T8 compares them with the example roots);
- a `region`, `writer_region` or `backup_region` outside the list, or a backup
  region equal to the stack's own region;
- a replica region without `writer_database_reference`, or a writer with one.

No input has a default: the owner chooses the provider regions.

## Provider module interface

A provider implementation (the AWS reference is
`modules/aws/control-plane-region`; on Contabo, the owner's choice of D-37,
`modules/contabo/control-plane-region` through
`deployments/control_plane_contabo`) takes:

| Input | From |
|---|---|
| `region`, `backup_region` | the stack's inputs, checked here; the implementation's providers must be in them |
| `role` | this module's output `role` (`writer` or `replica`) |
| `writer_database_reference` | the writer region stack's output `database_reference` (null in the writer region) |
| sizing, network range, administrators, tags | the stack's inputs |

and returns:

| Output | Meaning |
|---|---|
| `database_role` | `writer` or `replica` |
| `database_reference` | the provider's reference of this region's database (the writer's goes to every replica stack): on AWS its ARN, on Contabo the public address of its first database server |
| `database_identifier` | the database's name at the provider, for `infra/tools/control_plane_failover.py` |
| `database_endpoint` | host name; the writer's is the host in `DATABASE_URL` and `PLATFORM_DATABASE_URL` in every region's secret store |
| `cluster_name`, `data_subnet_cidrs` | for the region's Kubernetes overlay (`allow-database`) |
| `replicates_from`, `backup_copy_regions` | what the database follows and where its recovery copies go |

It must build: a key; a network with an isolated data tier; a Kubernetes
cluster with a private API endpoint; the database of the global registries,
PostgreSQL 16, as the writer or as a cross-region replica of the writer,
encrypted with the region's own key, with point-in-time recovery copied to
`backup_region` for the writer. Nothing else: the control plane holds no
tenant data, no evidence and no object storage.

## Failover

Promotion is an operator's decision, scripted by
`infra/tools/control_plane_failover.py` (provider adapters; AWS is the
reference, `--provider contabo` the Contabo one) and described in
`docs/runbooks/control-plane-region-down.md` (on Contabo also
`docs/runbooks/contabo/database-failover.md`).
Afterwards `writer_region` names the promoted region in every stack; the
promoted replica becomes the writer in place, and every other region's
database is rebuilt as a replica of it.
