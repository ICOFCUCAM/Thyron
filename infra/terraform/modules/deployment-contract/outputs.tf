output "deployment_registration" {
  description = "Values for one row of commercial.deployment_registrations; keys are the column names."
  value       = local.registration
  depends_on  = [terraform_data.contract]
}

output "deployment_model" {
  description = "Commercial deployment model implied by the technical mode (ADR-0006)."
  value       = local.deployment_model
}
