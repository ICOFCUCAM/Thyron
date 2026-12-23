# Run with: terraform init -backend=false && terraform test
# Uses only Terraform's built-in provider, so it runs without registry access.

variables {
  technical_mode                  = "dedicated_cloud"
  tenant_id                       = "11111111-1111-4111-8111-111111111111"
  licence_id                      = "22222222-2222-4222-8222-222222222222"
  allowed_data_locations          = ["us-east-1"]
  allowed_processing_locations    = ["us-east-1"]
  allowed_backup_locations        = ["us-west-2"]
  allowed_access_locations        = ["us"]
  allowed_ai_processing_locations = ["us"]
  data_storage_locations          = ["us-east-1"]
  processing_locations            = ["us-east-1"]
  backup_locations                = ["us-west-2"]
  access_locations                = ["us"]
  ai_processing_locations         = ["us"]
}

run "valid_dedicated_registration" {
  command = plan
  assert {
    condition     = output.deployment_registration.deployment_model == "vendor_operated"
    error_message = "dedicated_cloud maps to vendor_operated"
  }
  assert {
    condition = toset(keys(output.deployment_registration)) == toset([
      "tenant_id", "licence_id", "deployment_model", "technical_mode", "global_deployment_id",
      "data_storage_locations", "processing_locations", "backup_locations", "access_locations",
      "ai_processing_locations", "customer_managed_keys",
    ])
    error_message = "registration keys must match the registration columns"
  }
  assert {
    condition     = output.deployment_registration.customer_managed_keys == false
    error_message = "no customer key given, so customer_managed_keys is false"
  }
}

run "backup_outside_allowed_regions_is_refused" {
  command = plan
  variables {
    backup_locations = ["eu-west-1"]
  }
  expect_failures = [var.backup_locations]
}

run "data_outside_allowed_regions_is_refused" {
  command = plan
  variables {
    data_storage_locations = ["eu-central-1"]
  }
  expect_failures = [var.data_storage_locations]
}

run "ai_outside_allowed_regions_is_refused" {
  command = plan
  variables {
    ai_processing_locations = ["eu"]
  }
  expect_failures = [var.ai_processing_locations]
}

run "customer_keys_required_but_missing_is_refused" {
  command = plan
  variables {
    customer_managed_keys_required = true
  }
  expect_failures = [var.customer_key_references]
}

run "customer_keys_given" {
  command = plan
  variables {
    customer_managed_keys_required = true
    customer_key_references        = ["arn:aws:kms:us-east-1:000000000000:key/00000000-0000-0000-0000-000000000000"]
  }
  assert {
    condition     = output.deployment_registration.customer_managed_keys
    error_message = "a customer key sets customer_managed_keys"
  }
}

run "backups_only_where_data_is_are_refused_for_vendor_operated" {
  command = plan
  variables {
    allowed_backup_locations = ["us-east-1"]
    backup_locations         = ["us-east-1"]
  }
  expect_failures = [terraform_data.contract]
}

run "shared_cloud_with_a_tenant_is_refused" {
  command = plan
  variables {
    technical_mode = "shared_cloud"
  }
  expect_failures = [var.tenant_id]
}

run "shared_cloud_with_customer_keys_is_refused" {
  command = plan
  variables {
    technical_mode          = "shared_cloud"
    tenant_id               = null
    licence_id              = null
    customer_key_references = ["arn:aws:kms:us-east-1:000000000000:key/00000000-0000-0000-0000-000000000000"]
  }
  expect_failures = [var.customer_key_references]
}

run "private_with_vendor_standing_access_is_refused" {
  command = plan
  variables {
    technical_mode         = "private"
    vendor_standing_access = true
  }
  expect_failures = [var.vendor_standing_access]
}

run "private_maps_to_customer_operated" {
  command = plan
  variables {
    technical_mode           = "private"
    allowed_backup_locations = ["us-east-1"]
    backup_locations         = ["us-east-1"]
  }
  assert {
    condition     = output.deployment_registration.deployment_model == "customer_operated"
    error_message = "private maps to customer_operated"
  }
}

run "hybrid_without_customer_keys_is_refused" {
  command = plan
  variables {
    technical_mode = "hybrid"
  }
  expect_failures = [var.customer_key_references]
}

# --- National data plane (M16): placeholders only, no country chosen ----------

run "national_data_plane_settings" {
  command = plan
  variables {
    technical_mode               = "shared_cloud"
    tenant_id                    = null
    licence_id                   = null
    allowed_data_locations       = ["data-region-1"]
    data_storage_locations       = ["data-region-1"]
    allowed_processing_locations = ["data-region-1"]
    processing_locations         = ["data-region-1"]
    allowed_backup_locations     = ["backup-region-1"]
    backup_locations             = ["backup-region-1"]
    country_code                 = "XX"
    deployment_code              = "xx-shared-1"
    data_region                  = "data-region-1"
  }
  assert {
    condition     = output.data_plane_settings.THYRON_REGION == "data-region-1" && output.data_plane_settings.THYRON_DEPLOYMENT_CODE == "xx-shared-1" && output.data_plane_settings.THYRON_PLANE == "data"
    error_message = "the overlay settings name the plane, its region and its deployment"
  }
}

run "no_country_no_settings" {
  command = plan
  assert {
    condition     = output.data_plane_settings == null
    error_message = "a deployment that names no country has no national settings"
  }
}

run "country_code_not_iso_is_refused" {
  command = plan
  variables {
    country_code    = "xx"
    deployment_code = "xx-shared-1"
    data_region     = "us-east-1"
  }
  expect_failures = [var.country_code]
}

run "deployment_code_without_country_is_refused" {
  command = plan
  variables {
    deployment_code = "xx-shared-1"
    data_region     = "us-east-1"
  }
  expect_failures = [var.deployment_code]
}

run "malformed_deployment_code_is_refused" {
  command = plan
  variables {
    country_code    = "XX"
    deployment_code = "XX_Shared"
    data_region     = "us-east-1"
  }
  expect_failures = [var.deployment_code]
}

run "data_region_outside_data_locations_is_refused" {
  command = plan
  variables {
    country_code    = "XX"
    deployment_code = "xx-shared-1"
    data_region     = "data-region-2"
  }
  expect_failures = [var.data_region]
}

run "data_region_as_backup_is_refused" {
  command = plan
  variables {
    allowed_backup_locations = ["us-west-2", "us-east-1"]
    backup_locations         = ["us-west-2", "us-east-1"]
    country_code             = "XX"
    deployment_code          = "xx-shared-1"
    data_region              = "us-east-1"
  }
  expect_failures = [var.data_region]
}

run "country_without_data_region_is_refused" {
  command = plan
  variables {
    country_code    = "XX"
    deployment_code = "xx-shared-1"
  }
  expect_failures = [var.data_region]
}
