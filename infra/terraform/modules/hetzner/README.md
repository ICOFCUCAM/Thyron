# Backup copies at a second provider: Hetzner (D-48)

The owner decided on 2026-12-25 (D-48) that a Contabo stack may keep its
second copies at another provider, Hetzner, instead of a second Contabo
location. A provider-wide failure, or the loss of the Contabo account, then
leaves a copy elsewhere. Uganda is the first country to use this: data at
Contabo in Germany (`contabo-de-1`), copies at Hetzner in Helsinki
(`hetzner-fi-hel1`), both provisional until Ugandan counsel answers.
Nothing in the code chooses Hetzner, a location or a country: every location
is a required input.

| What | Where |
|---|---|
| Private buckets at Hetzner Object Storage, one per purpose (`pgbackrest`, `content`), protected from destruction | `modules/hetzner/backup-target` |
| One stack per backup target, with an example root (placeholders only) | `deployments/hetzner_backup_target` |
| The database's second pgBackRest repository at Hetzner (encrypted on the database server before upload, aes-256-cbc, as at Contabo) | `modules/contabo/postgres`, input `backup_copy_target` |
| The content copy's bucket and endpoint for the replication job | `modules/contabo/object-storage`, output `content_copy` of `deployments/shared_cloud_contabo` |
| Checks | `deployments/shared_cloud_contabo` refuses a copy target that is not its `backup_region`, and refuses both or neither of `backup_object_storage_id` and `backup_copy_target`; policy rule T12 (`infra/tools/check_policies.py`) |

Hetzner documents its buckets through the MinIO Terraform provider
(`aminueza/minio`); the hcloud provider has no bucket resource. Hetzner's
Object Storage is offered in its European locations (Falkenstein, Nuremberg
and Helsinki); its endpoint carries the location
(`<location>.your-objectstorage.com`), and the location is also the S3
signing region. Confirm the Helsinki endpoint in the Hetzner console before
the first apply. Bucket names are unique across all Hetzner customers, so
`bucket_prefix` must be too.

## No secret in Terraform

The S3 keys are created in the Hetzner console for the project that holds
the buckets. Terraform reads them from `MINIO_USER` and `MINIO_PASSWORD`;
the database servers receive them from `infra/tools/contabo_bootstrap.py
--step backup`, on stdin, from `THYRON_BACKUP2_S3_ACCESS_KEY_ID` and
`THYRON_BACKUP2_S3_SECRET_ACCESS_KEY`. When the stack's inventory says the copy
is at another provider (`backup_copy.provider`), the tool requires these two
and never sends Contabo's keys to Hetzner. pgBackRest's cipher passphrase is
the same for both repositories, so Hetzner only ever holds encrypted backups.
Revoking the Hetzner keys, then deleting the buckets, ends Hetzner's copy.

## Order of work

1. `deployments/hetzner_backup_target` for the deployment (`purposes =
   ["pgbackrest", "content"]` for a data plane), with the MinIO provider
   pointed at the location.
2. `deployments/shared_cloud_contabo` with `backup_region` equal to the
   target's `region`, `backup_copy_target` set to its `backup_copy_target`
   output, and `backup_object_storage_id` left null. The backup region is one
   of `backup_locations` and outside the national environment's regions, so
   the deployment registration records the transfer mechanism counsel advises
   (`commercial.transfer_mechanism_required` otherwise).
3. `contabo_bootstrap.py --step backup` with both providers' keys in the
   environment.
4. The restore check from the Hetzner repository
   ([backup and restore](../../../../docs/runbooks/contabo/backup-restore.md)),
   and the per-country disaster-recovery drill (`dr-drill`, launch-ug 2.4).

## What is verified, and what is not

The Terraform tests plan with the providers mocked (`tests/` here, in
`modules/contabo/postgres` and in `deployments/shared_cloud_contabo`); the
bootstrap tool and policy rule have their own unit tests. Nothing has been
applied to a Hetzner account: the endpoint, the signing region and pgBackRest
against Hetzner's S3 API are proven only by the first restore check.
