output "content_bucket" {
  value = contabo_object_storage_bucket.content["primary"].name
}

output "content_copy_bucket" {
  value = contabo_object_storage_bucket.content["copy"].name
}

output "s3_endpoint" {
  value = data.contabo_object_storage.primary.s3_url
}

output "backup_s3_endpoint" {
  value = data.contabo_object_storage.backup.s3_url
}
