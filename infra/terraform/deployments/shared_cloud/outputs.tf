output "deployment_registration" {
  description = "One row of commercial.deployment_registrations; keys are the column names. Register with infra/tools/registration_sql.py."
  value       = module.contract.deployment_registration
}

output "cluster_name" {
  value = module.data_plane.cluster_name
}

output "database_endpoint" {
  value = module.data_plane.database_endpoint
}

output "database_master_secret_arn" {
  description = "Secrets Manager entry of the migration login (a reference, not the secret)."
  value       = module.data_plane.database_master_secret_arn
}

output "redis_endpoint" {
  value = module.data_plane.redis_endpoint
}

output "content_bucket" {
  value = module.data_plane.content_bucket
}

output "evidence_bucket" {
  value = module.data_plane.evidence_bucket
}

output "evidence_store_settings" {
  description = "core-api settings for object-locked evidence storage (EVIDENCE_STORE=s3), for the Kubernetes overlay."
  value       = module.data_plane.evidence_store_settings
}

output "data_subnet_cidrs" {
  description = "For the Kubernetes overlay's database egress rule."
  value       = module.data_plane.data_subnet_cidrs
}

output "prometheus_remote_write_url" {
  value = module.data_plane.prometheus_remote_write_url
}

output "data_plane_settings" {
  description = "For a national data plane: THYRON_PLANE, THYRON_REGION and THYRON_DEPLOYMENT_CODE for its overlay (null otherwise)."
  value       = module.contract.data_plane_settings
}
