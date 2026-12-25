output "backup_copy_target" {
  description = "For deployments/shared_cloud_contabo's backup_copy_target: where the second copies go. No secret."
  value = {
    provider       = "hetzner"
    region         = var.region
    location       = var.hetzner_location
    endpoint       = local.endpoint
    signing_region = var.hetzner_location
    buckets        = { for p, b in minio_s3_bucket.this : p => b.bucket }
  }
}
