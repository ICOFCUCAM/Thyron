output "id" {
  value = contabo_private_network.this.id
}

output "cidr" {
  description = "The network's address range (assigned by Contabo)."
  value       = contabo_private_network.this.cidr
}

output "private_ipv4" {
  description = "Private IPv4 address of each server, by Contabo instance id."
  value       = local.private_ipv4
}
