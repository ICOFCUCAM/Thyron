output "role" {
  description = "writer or replica: the database role this region holds."
  value       = local.role
}

output "replica_regions" {
  description = "Regions that hold a replica of the writer (every region but the writer's)."
  value       = local.replica_regions
}

output "core_api_settings" {
  description = "core-api-config values for this region's Kubernetes overlay (rule K16)."
  value = {
    THYRON_PLANE          = "control"
    THYRON_REGION         = var.region
    CONTROL_PLANE_REGIONS = join(",", var.control_plane_regions)
  }
  depends_on = [terraform_data.contract]
}
