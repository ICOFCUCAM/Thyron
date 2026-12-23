# The outputs modules/control-plane-contract/README.md requires of a provider module.

output "database_role" {
  value = module.postgres.database_role
}

output "database_reference" {
  description = "Public IPv4 address of this region's first database server; the writer's goes to every replica stack."
  value       = module.postgres.database_reference
}

output "database_identifier" {
  description = "The first database server's name (infra/tools/control_plane_failover.py --provider contabo reaches it by this name over SSH)."
  value       = module.postgres.servers[0].name
}

output "database_endpoint" {
  value = var.database_host_name
}

output "cluster_name" {
  value = module.kubernetes.cluster_name
}

output "data_subnet_cidrs" {
  description = "The database servers' private addresses, for the overlay's allow-database rule."
  value       = [for s in module.postgres.servers : "${lookup(local.private_ip, s.id, "0.0.0.0")}/32"]
}

output "replicates_from" {
  value = module.postgres.replicates_from
}

output "backup_copy_regions" {
  description = "THYRON regions that hold the writer's backup copies."
  value       = local.writer ? [var.backup_region] : []
}

output "public_cidrs" {
  description = "This region's public addresses (/32), for the other regions' peer_cidrs."
  value       = [for ip in concat(module.kubernetes.public_ipv4, [for s in module.postgres.servers : s.public_ipv4]) : "${ip}/32"]
}

output "ingress_ipv4" {
  value = module.kubernetes.ingress_ipv4
}

output "bootstrap_inventory" {
  description = "For infra/tools/contabo_bootstrap.py: every server's role and addresses. No secret."
  value = {
    name          = var.name
    region        = var.region
    database_role = var.role
    upstream      = local.writer ? null : var.writer_database_reference
    k8s_servers   = [for s in module.kubernetes.servers : { name = s.name, public_ipv4 = s.public_ipv4, private_ipv4 = local.ip_of[s.name] }]
    k8s_agents    = [for s in module.kubernetes.agents : { name = s.name, public_ipv4 = s.public_ipv4, private_ipv4 = local.ip_of[s.name] }]
    postgres      = [for s in module.postgres.servers : { name = s.name, public_ipv4 = s.public_ipv4, private_ipv4 = local.ip_of[s.name] }]
    redis         = []
    volume_gb     = var.database_volume_gb
  }
}

output "user_data" {
  description = "Rendered cloud-init of every server (no secret), for review and tests."
  value       = { kubernetes = module.kubernetes.user_data, postgres = module.postgres.user_data }
}
