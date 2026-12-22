output "service_name" {
  description = "Pass to the Plane B stack as control_plane_service_name."
  value       = module.link_service.service_name
}

output "gateway_target_group_arn" {
  value = module.link_service.gateway_target_group_arn
}
