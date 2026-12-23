output "cluster_name" {
  value = var.name
}

output "servers" {
  value = module.servers.servers
}

output "agents" {
  value = module.agents.servers
}

output "instance_ids" {
  value = concat(module.servers.instance_ids, module.agents.instance_ids)
}

output "public_ipv4" {
  description = "Public addresses of every node (the cluster's egress; peers allow them)."
  value       = [for s in concat(module.servers.servers, module.agents.servers) : s.public_ipv4]
}

output "ingress_ipv4" {
  description = "Public addresses that serve ingress (the workers), for the edge's DNS records."
  value       = var.public_ingress ? [for s in module.agents.servers : s.public_ipv4] : []
}

output "user_data" {
  value = { servers = module.servers.user_data, agents = module.agents.user_data }
}
