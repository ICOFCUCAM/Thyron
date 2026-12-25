output "content_bucket" {
  value = contabo_object_storage_bucket.content["primary"].name
}

output "content_copy_bucket" {
  value = var.backup_copy_target == null ? try(contabo_object_storage_bucket.content["copy"].name, null) : lookup(var.backup_copy_target.buckets, "content", null)
}

output "s3_endpoint" {
  value = data.contabo_object_storage.primary.s3_url
}

output "backup_s3_endpoint" {
  description = "Endpoint of the content copy, for the replication job."
  value       = var.backup_copy_target == null ? one(data.contabo_object_storage.backup[*].s3_url) : "https://${var.backup_copy_target.endpoint}"
}
