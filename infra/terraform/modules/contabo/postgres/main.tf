data "contabo_object_storage" "primary" {
  id = var.object_storage_id
}

data "contabo_object_storage" "backup" {
  count = var.backup_object_storage_id == null ? 0 : 1
  id    = var.backup_object_storage_id
}

locals {
  t        = "${path.module}/../templates"
  writer   = var.role == "writer"
  external = var.backup_copy_target != null
  # The second repository: a bucket in another Contabo location, or at another provider (D-48).
  copy_repo = local.external ? {
    endpoint = var.backup_copy_target.endpoint, bucket = lookup(var.backup_copy_target.buckets, "pgbackrest", null), signing_region = var.backup_copy_target.signing_region
    } : {
    endpoint = replace(coalesce(one(data.contabo_object_storage.backup[*].s3_url), ""), "/^https?://|/$/", ""), bucket = try(contabo_object_storage_bucket.backup["copy"].name, null), signing_region = var.s3_signing_region
  }
  repos = [
    { endpoint = replace(data.contabo_object_storage.primary.s3_url, "/^https?://|/$/", ""), bucket = contabo_object_storage_bucket.backup["primary"].name, signing_region = var.s3_signing_region },
    local.copy_repo,
  ]
  copy_region = local.external ? var.backup_copy_target.location : one(data.contabo_object_storage.backup[*].region)
}

# Exactly one second copy, never in the region's own location.
resource "terraform_data" "backup_copy" {
  input = local.copy_region

  lifecycle {
    precondition {
      condition     = (var.backup_object_storage_id == null) != (var.backup_copy_target == null)
      error_message = "give exactly one of backup_object_storage_id (a second Contabo location) and backup_copy_target (another provider)."
    }
    precondition {
      condition     = !local.external || try(length(var.backup_copy_target.buckets["pgbackrest"]) > 0, false)
      error_message = "backup_copy_target must have a pgbackrest bucket."
    }
  }
}

# One bucket per repository; backups are encrypted by pgBackRest before upload.
resource "contabo_object_storage_bucket" "backup" {
  for_each = merge(
    { primary = var.object_storage_id },
    var.backup_object_storage_id == null ? {} : { copy = var.backup_object_storage_id },
  )
  name              = each.key == "primary" ? "${var.bucket_prefix}-pgbackrest" : "${var.bucket_prefix}-pgbackrest-copy"
  object_storage_id = each.value
  public_sharing    = false

  lifecycle {
    prevent_destroy = true
    precondition {
      condition     = var.backup_object_storage_id == null || (data.contabo_object_storage.primary.id != one(data.contabo_object_storage.backup[*].id) && data.contabo_object_storage.primary.region != one(data.contabo_object_storage.backup[*].region))
      error_message = "the backup copy must be in another object storage location than the region's own, so a backup survives the loss of the location."
    }
  }
}

module "servers" {
  source = "../node-group"

  name               = "${var.name}-db"
  role               = "postgres"
  server_count       = 2
  region             = var.region
  contabo_region     = var.contabo_region
  product_id         = var.product_id
  image_id           = var.image_id
  ssh_key_secret_ids = var.ssh_key_secret_ids
  period_months      = var.period_months
  admin_cidrs        = var.admin_cidrs
  private_tcp_ports  = [5432]
  peer_cidrs         = var.peer_cidrs
  peer_tcp_ports     = length(var.peer_cidrs) > 0 ? [5432] : []
  packages           = ["postgresql-16", "postgresql-contrib", "pgbackrest", "cryptsetup"]
  node_settings = {
    database_role = var.role
  }
  files = [
    # Written before the packages are installed, so no unencrypted cluster is ever created.
    { path = "/etc/postgresql-common/createcluster.conf", permissions = "0644", content = file("${local.t}/createcluster.conf") },
    { path = "/etc/thyron/postgresql.conf", permissions = "0644", content = file("${local.t}/postgresql.conf") },
    { path = "/etc/thyron/pg_hba.conf", permissions = "0640", content = templatefile("${local.t}/pg_hba.conf.tftpl", { peer_cidrs = var.peer_cidrs }) },
    { path = "/etc/pgbackrest/pgbackrest.conf", permissions = "0640", content = templatefile("${local.t}/pgbackrest.conf.tftpl", {
      repos          = local.repos
      stanza_path    = "pgbackrest/${var.name}"
      retention_days = var.backup_retention_days
    }) },
    { path = "/usr/local/sbin/thyron-postgres", permissions = "0750", content = file("${local.t}/thyron-postgres.sh") },
    { path = "/usr/local/sbin/thyron-backup", permissions = "0750", content = file("${local.t}/thyron-backup.sh") },
    { path = "/etc/systemd/system/thyron-backup-full.service", permissions = "0644", content = file("${local.t}/thyron-backup-full.service") },
    { path = "/etc/systemd/system/thyron-backup-full.timer", permissions = "0644", content = file("${local.t}/thyron-backup-full.timer") },
    { path = "/etc/systemd/system/thyron-backup-diff.service", permissions = "0644", content = file("${local.t}/thyron-backup-diff.service") },
    { path = "/etc/systemd/system/thyron-backup-diff.timer", permissions = "0644", content = file("${local.t}/thyron-backup-diff.timer") },
  ]
  runcmd = [
    ["chgrp", "postgres", "/etc/pgbackrest/pgbackrest.conf", "/etc/thyron/pg_hba.conf"],
    # PostgreSQL starts only once the encrypted volume is opened (thyron-postgres unlock).
    ["systemctl", "disable", "postgresql.service"],
  ]
}
