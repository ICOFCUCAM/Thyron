output "deployment_registration" {
  value = module.shared_cloud.deployment_registration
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

output "evidence_store_settings" {
  value = module.shared_cloud.evidence_store_settings
}

output "bootstrap_inventory" {
  value = module.shared_cloud.bootstrap_inventory
}
