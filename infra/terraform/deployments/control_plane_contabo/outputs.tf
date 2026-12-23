output "core_api_settings" {
  description = "THYRON_PLANE, THYRON_REGION and CONTROL_PLANE_REGIONS for this region's overlay."
  value       = module.contract.core_api_settings
}

output "database_role" {
  value = module.region.database_role
}

output "database_reference" {
  description = "In the writer region: give it to every other region's stack as writer_database_reference."
  value       = module.region.database_reference
}

output "database_identifier" {
  value = module.region.database_identifier
}

output "database_endpoint" {
  value = module.region.database_endpoint
}

output "replica_regions" {
  value = module.contract.replica_regions
}

output "cluster_name" {
  value = module.region.cluster_name
}

output "data_subnet_cidrs" {
  description = "For the overlay's allow-database rule."
  value       = module.region.data_subnet_cidrs
}

output "public_cidrs" {
  description = "Give to every other region's stack in peer_cidrs."
  value       = module.region.public_cidrs
}

output "ingress_ipv4" {
  description = "The edge's origin addresses for this region."
  value       = module.region.ingress_ipv4
}

output "bootstrap_inventory" {
  description = "terraform output -json bootstrap_inventory > inventory.json, for infra/tools/contabo_bootstrap.py."
  value       = module.region.bootstrap_inventory
}
