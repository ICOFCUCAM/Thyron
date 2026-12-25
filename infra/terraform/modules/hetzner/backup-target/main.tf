# Private buckets at Hetzner Object Storage for the copies a Contabo stack
# keeps at a second provider (D-48). They hold only encrypted backups
# (pgBackRest encrypts on the database server before upload) and the content
# copy written by the replication job. Never public; protected from
# destruction. The S3 keys come from Hetzner's console, never from Terraform:
# the provider reads MINIO_USER and MINIO_PASSWORD from the environment.
resource "minio_s3_bucket" "this" {
  for_each = var.purposes

  bucket         = "${var.bucket_prefix}-${each.key}-copy"
  acl            = "private"
  object_locking = false

  lifecycle {
    prevent_destroy = true
  }
}

locals {
  # Hetzner's endpoints carry the location (<location>.your-objectstorage.com).
  endpoint = "${var.hetzner_location}.your-objectstorage.com"
}
