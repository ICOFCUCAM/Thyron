output "deployment_registration" {
  description = "Locations for each of this country's tenants' commercial.deployment_registrations row (tenant_id and licence_id are added at onboarding)."
  value       = module.shared_cloud.deployment_registration
}

output "data_plane_settings" {
  description = "THYRON_PLANE, THYRON_REGION and THYRON_DEPLOYMENT_CODE for the country's overlay (rule K15)."
  value       = module.shared_cloud.data_plane_settings
}

output "cluster_name" {
  value = module.shared_cloud.cluster_name
}

output "database_endpoint" {
  value = module.shared_cloud.database_endpoint
}

output "evidence_store_settings" {
  value = module.shared_cloud.evidence_store_settings
}

output "data_subnet_cidrs" {
  value = module.shared_cloud.data_subnet_cidrs
}
