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

output "prometheus_remote_write_url" {
  value = module.observability.prometheus_remote_write_url
}

output "log_group_names" {
  value = module.observability.log_group_names
}
