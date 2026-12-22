locals {
  deployment_model = {
    shared_cloud    = "vendor_operated"
    dedicated_cloud = "vendor_operated"
    private         = "customer_operated"
    hybrid          = "hybrid"
  }[var.technical_mode]

  vendor_operated = local.deployment_model == "vendor_operated"

  # Backups held only where the data already is would not survive the loss of
  # that location (specification 23, section 7: copied to a second region).
  backup_outside_data = length(setsubtract(var.backup_locations, var.data_storage_locations)) > 0
}

# Cross-cutting rules, checked at plan time. A failed precondition stops the run.
resource "terraform_data" "contract" {
  input = local.registration

  lifecycle {
    precondition {
      condition     = !local.vendor_operated || local.backup_outside_data
      error_message = "a vendor-operated deployment keeps at least one backup location that is not a data storage location."
    }
    precondition {
      condition     = length(var.ai_processing_locations) == 0 || length(var.allowed_ai_processing_locations) > 0
      error_message = "AI processing locations are given, but the national configuration allows no AI processing."
    }
  }
}

locals {
  registration = {
    tenant_id               = var.tenant_id
    licence_id              = var.licence_id
    deployment_model        = local.deployment_model
    technical_mode          = var.technical_mode
    global_deployment_id    = var.global_deployment_id
    data_storage_locations  = sort(distinct(var.data_storage_locations))
    processing_locations    = sort(distinct(var.processing_locations))
    backup_locations        = sort(distinct(var.backup_locations))
    access_locations        = sort(distinct(var.access_locations))
    ai_processing_locations = sort(distinct(var.ai_processing_locations))
    customer_managed_keys   = length(var.customer_key_references) > 0
  }
}
