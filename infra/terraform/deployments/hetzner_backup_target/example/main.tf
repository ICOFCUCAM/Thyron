# Example root: the backup target of one deployment at Hetzner. Placeholders
# only; the owner chooses the location (Uganda: D-48). The S3 keys come from
# MINIO_USER and MINIO_PASSWORD in the environment (Hetzner console, keys of
# the project that holds the buckets); never write them here.
provider "minio" {
  minio_server = "REPLACE-hetzner-location.your-objectstorage.com"
  minio_region = "REPLACE-hetzner-location"
  minio_ssl    = true
}

module "backup_target" {
  source = "../"

  region           = "REPLACE-thyron-backup-region"
  hetzner_location = "REPLACE-hetzner-location"
  bucket_prefix    = "REPLACE-unique-prefix"
  purposes         = ["pgbackrest", "content"]
}

output "backup_copy_target" {
  value = module.backup_target.backup_copy_target
}
