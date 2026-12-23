# The outputs every provider implementation of a control-plane region returns.

output "database_role" {
  description = "writer or replica."
  value       = var.role
}

output "database_reference" {
  description = "Provider reference of this region's database (the ARN). The writer's is every replica stack's writer_database_reference."
  value       = aws_db_instance.control_plane.arn
}

output "database_identifier" {
  description = "The database's name at the provider, for infra/tools/control_plane_failover.py."
  value       = aws_db_instance.control_plane.identifier
}

output "database_endpoint" {
  description = "Host name of this region's database. The writer's is the host in DATABASE_URL and PLATFORM_DATABASE_URL in every region's secret store."
  value       = aws_db_instance.control_plane.address
}

output "cluster_name" {
  value = module.kubernetes.cluster_name
}

output "data_subnet_cidrs" {
  description = "For the control-plane overlay's allow-database egress rule."
  value       = module.network.data_subnet_cidrs
}

output "prometheus_remote_write_url" {
  value = module.observability.prometheus_remote_write_url
}

output "replicates_from" {
  description = "The writer this database replicates (null for the writer)."
  value       = aws_db_instance.control_plane.replicate_source_db
}

output "backup_copy_regions" {
  description = "Regions that hold copies of this database's point-in-time recovery (the writer's only)."
  value       = [for b in aws_db_instance_automated_backups_replication.writer : var.backup_region]
}
