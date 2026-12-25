output "deployment_registration" {
  description = "One row of commercial.deployment_registrations; keys are the column names. Register with infra/tools/registration_sql.py."
  value       = module.contract.deployment_registration
}

output "data_plane_settings" {
  description = "For a national data plane: THYRON_PLANE, THYRON_REGION and THYRON_DEPLOYMENT_CODE for its overlay (null otherwise)."
  value       = module.contract.data_plane_settings
}

output "cluster_name" {
  value = module.data_plane.cluster_name
}

output "database_endpoint" {
  value = module.data_plane.database_endpoint
}

output "data_subnet_cidrs" {
  description = "For the Kubernetes overlay's database egress rule."
  value       = module.data_plane.data_subnet_cidrs
}

output "redis_endpoint" {
  value = module.data_plane.redis_endpoint
}

output "content_bucket" {
  value = module.data_plane.content_bucket
}

output "content_copy" {
  value = module.data_plane.content_copy
}

output "evidence_bucket" {
  value = module.data_plane.evidence_bucket
}

output "evidence_store_settings" {
  description = "core-api settings for object-locked evidence storage, for the Kubernetes overlay."
  value       = module.data_plane.evidence_store_settings
}

output "ingress_ipv4" {
  value = module.data_plane.ingress_ipv4
}

output "bootstrap_inventory" {
  value = module.data_plane.bootstrap_inventory
}
