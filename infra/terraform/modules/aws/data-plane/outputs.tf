output "region" {
  value = module.network.region
}

output "backup_region" {
  value = module.postgres.backup_region
}

output "customer_key_references" {
  value = module.kms.customer_key_references
}

output "vpc_id" {
  value = module.network.vpc_id
}

output "app_subnet_ids" {
  value = module.network.app_subnet_ids
}

output "app_subnet_cidrs" {
  value = module.network.app_subnet_cidrs
}

output "data_subnet_cidrs" {
  value = module.network.data_subnet_cidrs
}

output "cluster_name" {
  value = module.kubernetes.cluster_name
}

output "cluster_endpoint" {
  value = module.kubernetes.cluster_endpoint
}

output "database_endpoint" {
  value = module.postgres.endpoint
}

output "database_master_secret_arn" {
  value = module.postgres.master_user_secret_arn
}

output "redis_endpoint" {
  value = module.redis.primary_endpoint
}

output "content_bucket" {
  value = module.object_storage.content_bucket
}

output "evidence_bucket" {
  value = module.object_storage.evidence_bucket
}

output "evidence_kms_key_id" {
  description = "The deployment key the API names for server-side encryption of evidence objects (EVIDENCE_S3_KMS_KEY_ID)."
  value       = module.kms.key_arn
}

output "evidence_store_settings" {
  description = "core-api settings for object-locked evidence storage, for the overlay's core-api-config and worker-config. The retention periods (EVIDENCE_RETENTION_DAYS, DATA_EXPORT_RETENTION_DAYS) are the deployment's legal decision and are not set here."
  value = {
    EVIDENCE_STORE         = "s3"
    EVIDENCE_S3_BUCKET     = module.object_storage.evidence_bucket
    EVIDENCE_S3_REGION     = module.network.region
    EVIDENCE_S3_KMS_KEY_ID = module.kms.key_arn
  }
}

output "prometheus_remote_write_url" {
  value = module.observability.prometheus_remote_write_url
}

output "log_group_names" {
  value = module.observability.log_group_names
}

output "database_read_endpoints" {
  description = "Read replica addresses (empty unless database_read_replicas > 0), for core-api DATABASE_READ_URL."
  value       = module.postgres.read_endpoints
}
