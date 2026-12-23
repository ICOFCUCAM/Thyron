# What every provider implementation of the edge builds.

output "health_checks" {
  description = "One check per origin: HTTPS GET of path on host, every interval_seconds; failure_threshold failures mark it unhealthy."
  value = { for k, c in local.health_checks : k => merge(c, {
    path              = var.health_check.path
    port              = var.health_check.port
    interval_seconds  = var.health_check.interval_seconds
    failure_threshold = var.health_check.failure_threshold
  }) }
}

output "staff_routes" {
  description = "Staff records: one per host name and control-plane region; the region leaves the answer while its health check fails."
  value       = local.staff_routes
}

output "customer_routes" {
  description = "Customer records: one per host name, to its home data plane only (no failover, no other region)."
  value       = local.customer_routes
  depends_on  = [terraform_data.contract]
}

output "misdirected_requests" {
  value = var.misdirected_requests
}
