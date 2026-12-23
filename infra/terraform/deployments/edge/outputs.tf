output "staff_routes" {
  value = module.contract.staff_routes
}

output "customer_routes" {
  value = module.contract.customer_routes
}

output "health_check_ids" {
  value = module.dns.health_check_ids
}
