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

output "data_subnet_cidrs" {
  description = "For the Kubernetes overlay's database egress rule."
  value       = module.data_plane.data_subnet_cidrs
}

output "prometheus_remote_write_url" {
  value = module.data_plane.prometheus_remote_write_url
}

output "control_plane_endpoint_dns_name" {
  value = module.control_plane_link.endpoint_dns_name
}

output "control_plane_endpoint_id" {
  description = "THYRON accepts this connection request on the Plane A link service."
  value       = module.control_plane_link.endpoint_id
}
