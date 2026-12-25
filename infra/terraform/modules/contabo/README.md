# THYRON on Contabo (M19, D-37)

The owner chose Contabo as the cloud provider (D-37). These modules implement
the provider-neutral contracts of M16 (ADR-0041) on Contabo, beside the AWS
reference implementation (`modules/aws`), which is unchanged:

| Contract | AWS reference stack | Contabo stack |
|---|---|---|
| `control-plane-contract` (one stack per control-plane region) | `deployments/control_plane` | `deployments/control_plane_contabo` |
| `deployment-contract`, mode `shared_cloud` | `deployments/shared_cloud`, `environments/{dev,staging,prod}` | `deployments/shared_cloud_contabo`, `environments/contabo/{dev,staging,prod}` |
| — (one per Contabo object storage location and account) | — | `deployments/contabo_storage_location` |

A Terraform root picks its implementation by the stack it calls; nothing
chooses Contabo, AWS or a region by default. Contabo's own default region
(its API falls back to `EU`) is never used: every `contabo_region` is a
required input, and rule T11 (`infra/tools/check_policies.py`) refuses a
default, a server whose region is not the input, and provider credentials in
a file.

Contabo rents servers (VPS, VDS, dedicated) and S3-compatible object storage.
It has no managed Kubernetes, database, cache, key service, load balancer or
DNS service, so THYRON runs them itself:

| Need | On Contabo | Module |
|---|---|---|
| Servers | `contabo_instance`, Ubuntu 24.04, cloud-init, SSH keys only (user `admin`, no root login, no password) | `node-group` |
| Network | one `contabo_private_network` per stack; a Contabo firewall per server group on the public side (SSH from `admin_cidrs` only, 80/443 on ingress workers, 5432 from named peers); a host firewall (nftables) on both sides | `node-group`, `private-network`, `templates/thyron-firewall.sh` |
| Kubernetes | k3s with embedded etcd: 3 servers (odd, at least 3) and at least 3 workers; the binary pinned by version and SHA-256; Secrets encrypted at rest; API audit log (metadata only); pod traffic over WireGuard on the private network; NetworkPolicy enforced by k3s's network-policy controller; Traefik and ServiceLB off (THYRON installs its own ingress controller); the API reachable only on the private network (operators use SSH) | `kubernetes`, `templates/k3s-*.yaml`, `templates/thyron-k3s-join.sh` |
| PostgreSQL 16 | two servers per stack: writer region, primary and streaming standby; replica region, a cross-region standby of the writer (TLS, `verify-ca`, a replication slot on the writer) and a standby cascading from it; data checksums; every database file on a LUKS2-encrypted volume whose key is never on the server's disk | `postgres`, `templates/thyron-postgres.sh` |
| Backups and point-in-time recovery | pgBackRest: weekly full and daily differential backups and continuous WAL archiving (`archive_timeout` 60 s), encrypted on the server (aes-256-cbc) before upload, to a bucket in the stack's object storage location and one in another location, at Contabo or at a second provider (`backup_copy_target`, Hetzner: [modules/hetzner](../hetzner/README.md), D-48) | `postgres`, `templates/pgbackrest.conf.tftpl` |
| Redis (data planes) | primary and replica, TLS only, on the private network | `redis` |
| Object storage | Contabo object storage, one per location (`storage-location`); private buckets for content and backups | `storage-location`, `object-storage` |
| Evidence storage | see below: not created by Terraform | — |

The control plane holds no tenant data, so `control-plane-region` builds a
cluster, the registries' database and its backups, and no content or
evidence bucket. `data-plane` adds Redis, the content buckets and the
evidence store's settings.

## No secret in Terraform

Contabo stores user data (cloud-init) and Terraform keeps it in state, so
cloud-init carries no secret. The secrets are delivered afterwards, over SSH,
on stdin, by `infra/tools/contabo_bootstrap.py` (dry run by default):

```bash
terraform output -json bootstrap_inventory > inventory.json
# fill the environment from the secret store (names in the tool's --help)
python3 -I infra/tools/contabo_bootstrap.py --inventory inventory.json --step all \
  --db-tls-dir DIR [--redis-tls-dir DIR] [--writer-inventory WRITER.json] --execute
```

- the k3s join token is created by the first server and read from it by the
  tool, then written to the others' stdin;
- the database volume key, the replication password, the object storage keys,
  pgBackRest's cipher passphrase and the Redis password come from the
  operator's environment (filled from the secret store), never from a file in
  the repository;
- TLS private keys come from the operator's CA directory.

The tests (`tests/` here and in the stacks) assert that rendered user data
holds no key, token or password. Contabo API credentials are read by the
provider from `CNTB_OAUTH2_CLIENT_ID`, `CNTB_OAUTH2_CLIENT_SECRET`,
`CNTB_OAUTH2_USER` and `CNTB_OAUTH2_PASS`.

## Order of work

1. Per Contabo object storage location: `deployments/contabo_storage_location`
   (Contabo allows one object storage per location and account).
2. The writer region's `control_plane_contabo` stack; then every other
   region's, with the writer's `database_reference` as
   `writer_database_reference`.
3. Second pass: give every region the others' `public_cidrs` output as
   `peer_cidrs` (database replication and the API's writes to the writer go
   over the public network, TLS and SCRAM only, limited to these addresses),
   and apply again. Only the Contabo and host firewalls change.
4. `contabo_bootstrap.py --step all` in the writer region, then in each
   replica region with `--writer-inventory`.
5. DNS (outside Contabo): `database_host_name` of each region to its database
   primary's public address, and inside each cluster a CoreDNS entry
   (ConfigMap `coredns-custom` in `kube-system`) to its private address; the
   edge's origins to `ingress_ipv4`.

A data plane (`shared_cloud_contabo`) is one pass and one bootstrap.

Changing a server's image, SSH keys, default user or user data would make
Contabo reinstall it (erasing its disk), so Terraform ignores those changes;
servers are replaced deliberately, one at a time
([server replacement](../../../../docs/runbooks/contabo/server-replacement.md)).
A server is a contract with Contabo (`period_months`); destroying it cancels it.

## Evidence storage

ADR-0033 requires evidence on object storage with object lock in
**compliance** mode (THR-041), and core-api writes each object with its own
COMPLIANCE retention, `If-None-Match`, a SHA-256 checksum and, in production,
server-side encryption under `EVIDENCE_S3_KMS_KEY_ID`.

What Contabo documents: its object storage is S3-compatible, and its
documentation describes object locking with a **governance**-mode example. We
have found no Contabo statement that compliance mode is enforced, and
Contabo offers no key service for SSE-KMS. So THYRON does not assume
either.

- **Check it.** `infra/tools/check_object_lock.py create` makes a bucket with
  object lock enabled at creation and a default COMPLIANCE retention;
  `check` then tries every rule on it: the lock and its mode and period,
  versioning, a write with its own COMPLIANCE retention, a wrong checksum
  refused, a second `If-None-Match` write refused, deleting a locked version
  refused (also bypassing governance), an overwrite leaving the locked bytes
  intact, shortening the retention or downgrading the mode refused (also
  bypassing governance), and, with `--kms-key-id`, encryption under that key.
  It reports which rule fails and exits 1 unless all pass.
- **If Contabo passes** every required rule: evidence may be on Contabo, but
  core-api still refuses production without `EVIDENCE_S3_KMS_KEY_ID`. Using
  Contabo then needs an owner decision and an engineering change (for
  example encryption by the API before upload with a key from the
  deployment's key manager); until both, use the fallback.
- **Fallback** (and the position until the check has run on a real Contabo
  account): evidence on another S3 store that passes the check, compliance
  mode and SSE-KMS included, in one of the deployment's allowed data
  locations. Either a provider's object storage in an allowed location, or
  storage in the country (a sovereign or national data plane's own
  S3-compatible store with object lock in compliance mode, as
  `infra/k8s/overlays/on-premises` already requires). The data plane takes it as
  `evidence_store`; `shared_cloud_contabo` refuses a store whose `location`
  is not in `data_storage_locations`.

## Countries that do not allow Contabo

Contabo's object storage is offered in Europe, the United States and Asia,
with no region in Africa (D-37). A country whose rules do not allow its data
on Contabo keeps its data plane in a data centre in the country, under the
sovereign installation (M14: `infra/k8s/overlays/on-premises`,
`tools/sovereign-install`); only the global control plane, which holds no
customer content, stays on Contabo. `shared_cloud_contabo` is for countries
whose rules allow Contabo, after counsel's view.

## What is verified, and what is not

Verified here, without a Contabo account:

- Resource and attribute names: the provider `contabo/contabo` v0.1.44, built
  from its published source with the API client replaced by empty types (only
  its schemas), so `terraform validate` and `terraform test` with a mocked
  provider ran against the real schema. CI downloads the real provider.
- `terraform fmt`, `validate` of every Contabo directory, and the tests:
  placement and contract wiring, writer and replica roles, firewall rules,
  backups in two locations, no secret in user data, and the refusals.
- The scripts' shell syntax; the bootstrap, object-lock and failover tools
  against simulated servers and stores.

Only a real Contabo account can verify:

1. that servers boot the given Ubuntu 24.04 image with this cloud-init
   (Contabo says cloud-init works on its default images), and that the
   `admin` user and SSH keys behave as configured;
2. how the private network appears inside a server (interface name, whether
   the server must restart after joining) and that the private addresses the
   API reports are the ones configured;
3. what Contabo's firewall filters (public side only, or private too), its
   default for traffic no rule accepts, and whether a server may belong to
   one firewall only;
4. Contabo's object storage regions and S3 endpoints, the signing region its
   S3 API expects (`s3_signing_region`), path-style addressing, bucket naming
   rules, and pgBackRest against it;
5. object lock in compliance mode, conditional writes, checksums and any
   server-side encryption (`check_object_lock.py`); conditional writes also
   decide whether Terraform 1.10's `use_lockfile` can lock state there;
6. the product ids, image id, performance of the disks for PostgreSQL and
   etcd, and the time a server takes to be provisioned;
7. cross-region latency and stability of PostgreSQL replication and of
   staff traffic over the public network;
8. the whole second boot stage (`contabo_bootstrap.py --execute`) and the
   runbooks in `docs/runbooks/contabo`.

## Gaps against the AWS reference

- **Keys.** No key service: the database volume key and backup cipher are
  held by THYRON's operators (secret store), not a KMS; there are no
  customer-managed keys, so these modules serve the shared cloud only.
- **Disk encryption** covers the database files only (LUKS volume). Node
  disks (etcd, container scratch), Redis's append-only file and the servers'
  logs are not encrypted by Contabo or by these modules.
- **Kubernetes overlays.** The overlays name an AWS secret store; a Contabo
  overlay with a Vault-compatible store (as `on-premises` does) and the
  ingress controller are still to be written.
- **Monitoring.** The backup alerts (ALR-13, THY-MON-10) need pgBackRest's
  results exported as metrics; not yet wired.
- **Content replication** to the copy bucket needs a job (Contabo documents
  no bucket replication).
