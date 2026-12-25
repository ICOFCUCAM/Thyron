# Buckets at Hetzner Object Storage for a Contabo stack's second copies
# (modules/hetzner/README.md). Apply it before the stack that uses it, and
# give that stack this stack's backup_copy_target output.
module "target" {
  source = "../../modules/hetzner/backup-target"

  region           = var.region
  hetzner_location = var.hetzner_location
  bucket_prefix    = var.bucket_prefix
  purposes         = var.purposes
}
