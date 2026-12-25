output "database_role" {
  value = var.role
}

output "servers" {
  description = "Index 0: the primary (writer region) or the cross-region standby (replica region); index 1: the region's standby."
  value       = module.servers.servers
}

output "instance_ids" {
  value = module.servers.instance_ids
}

output "database_reference" {
  description = "The first server's public IPv4 address: in the writer region, the address every replica region's standby follows."
  value       = module.servers.servers[0].public_ipv4
}

output "replicates_from" {
  value = local.writer ? null : var.writer_database_reference
}

output "backup_repositories" {
  description = "pgBackRest repositories: 1 in this region, 2 in the backup region."
  value       = local.repos
}

output "backup_copy_regions" {
  description = "Object storage locations holding the copies (the second repository), as their provider names them."
  value       = local.writer ? [local.copy_region] : []
}

output "backup_copy_provider" {
  description = "Who holds the second repository: contabo, or the provider of backup_copy_target. contabo_bootstrap.py then needs that provider's own keys."
  value       = local.external ? var.backup_copy_target.provider : "contabo"
}

output "user_data" {
  value = module.servers.user_data
}
