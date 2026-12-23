output "object_storage_id" {
  value = contabo_object_storage.this.id
}

output "s3_url" {
  description = "S3 endpoint of the location (for pgBackRest, the S3 tools and the object-lock check)."
  value       = contabo_object_storage.this.s3_url
}

output "data_center" {
  value = contabo_object_storage.this.data_center
}
