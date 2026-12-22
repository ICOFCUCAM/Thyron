output "deployment_registration" {
  description = "Locations for each shared-cloud tenant's commercial.deployment_registrations row (tenant_id and licence_id are added at onboarding)."
  value       = module.shared_cloud.deployment_registration
}

output "cluster_name" {
  value = module.shared_cloud.cluster_name
}

output "database_endpoint" {
  value = module.shared_cloud.database_endpoint
}

output "data_subnet_cidrs" {
  value = module.shared_cloud.data_subnet_cidrs
}
