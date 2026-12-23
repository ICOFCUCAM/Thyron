output "servers" {
  description = "The group's servers: Contabo id, name and public IPv4 address."
  value = [for i in contabo_instance.this : {
    id          = i.id
    name        = i.display_name
    public_ipv4 = try(i.ip_config[0].v4[0].ip, null)
  }]
}

output "instance_ids" {
  description = "Contabo instance ids as numbers (for the private network)."
  value       = [for i in contabo_instance.this : tonumber(i.id)]
}

output "user_data" {
  description = "Rendered cloud-init (no secret), for review and tests."
  value       = local.user_data
}
