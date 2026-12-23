# THYRON environments on Contabo (D-37)

`dev`, `staging` and `prod` of THYRON's shared cloud on Contabo, through
`deployments/shared_cloud_contabo`. The AWS reference environments
(`environments/dev`, `staging`, `prod`) are unchanged; an environment uses one
implementation, never both. Each environment has its own Contabo account,
state bucket and state key. `terraform.tfvars` holds placeholders only.

Before the first apply, per Contabo object storage location:
`deployments/contabo_storage_location`. After it: `infra/tools/contabo_bootstrap.py`
(cluster join, database, backups, Redis) and the procedures in
[`docs/runbooks/contabo`](../../../../docs/runbooks/contabo/README.md).
