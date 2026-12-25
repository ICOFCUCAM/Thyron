# The content bucket (images, video, documents) and its copy in the backup
# location, on Contabo object storage. Never public.
#
# Evidence is NOT here: the evidence bucket needs S3 object lock in
# compliance mode, which this provider cannot configure and which must be set
# when the bucket is created. It is created and checked through the S3 API
# with infra/tools/check_object_lock.py, on Contabo only once that check has
# passed, otherwise on another store (infra/terraform/modules/contabo/README.md).
# The copy is made by a replication job, not by Contabo (Contabo documents no
# bucket replication).
data "contabo_object_storage" "primary" {
  id = var.object_storage_id
}

data "contabo_object_storage" "backup" {
  count = var.backup_object_storage_id == null ? 0 : 1
  id    = var.backup_object_storage_id
}

resource "contabo_object_storage_bucket" "content" {
  for_each = merge(
    { primary = var.object_storage_id },
    var.backup_object_storage_id == null ? {} : { copy = var.backup_object_storage_id },
  )
  name              = each.key == "primary" ? "${var.bucket_prefix}-content" : "${var.bucket_prefix}-content-copy"
  object_storage_id = each.value
  public_sharing    = false

  lifecycle {
    prevent_destroy = true
    precondition {
      condition     = var.backup_object_storage_id == null || data.contabo_object_storage.primary.region != one(data.contabo_object_storage.backup[*].region)
      error_message = "the content copy must be in another object storage location."
    }
    precondition {
      condition     = (var.backup_object_storage_id == null) != (var.backup_copy_target == null) && (var.backup_copy_target == null || try(length(var.backup_copy_target.buckets["content"]) > 0, false))
      error_message = "give exactly one of backup_object_storage_id and backup_copy_target; a backup_copy_target needs a content bucket."
    }
  }
}
