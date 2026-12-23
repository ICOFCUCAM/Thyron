output "deployment_registration" {
  description = "Values for one row of commercial.deployment_registrations; keys are the column names."
  value       = local.registration
  depends_on  = [terraform_data.contract]
}

output "deployment_model" {
  description = "Commercial deployment model implied by the technical mode (ADR-0006)."
  value       = local.deployment_model
}

output "data_plane_settings" {
  description = "core-api-config values for a national data plane's overlay (rule K15); null when the deployment names no country."
  value = var.deployment_code == null ? null : {
    THYRON_PLANE           = "data"
    THYRON_REGION          = var.data_region
    THYRON_DEPLOYMENT_CODE = var.deployment_code
    country_code           = var.country_code
  }
  depends_on = [terraform_data.contract]
}
