# Run with: terraform init -backend=false && terraform test
# The AWS provider is mocked: this proves what the root passes on, with placeholder values (no country chosen).

mock_provider "aws" {
  mock_data "aws_region" {
    defaults = { name = "data-region-1" }
  }
  mock_data "aws_availability_zones" {
    defaults = { names = ["data-region-1a", "data-region-1b", "data-region-1c"] }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "777777777777" }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws" }
  }
}

mock_provider "aws" {
  alias = "backup"
  mock_data "aws_region" {
    defaults = { name = "backup-region-1" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
}

variables {
  country_code                    = "XX"
  deployment_code                 = "xx-shared-1"
  data_region                     = "data-region-1"
  backup_region                   = "backup-region-1"
  allowed_data_locations          = ["data-region-1"]
  allowed_processing_locations    = ["data-region-1"]
  allowed_backup_locations        = ["backup-region-1"]
  allowed_access_locations        = ["xx"]
  access_locations                = ["xx"]
  allowed_ai_processing_locations = []
  ai_processing_locations         = []
  account_id                      = "777777777777"
  deploy_role_arn                 = "arn:aws:iam::777777777777:role/thyron-terraform-deploy"
  name                            = "thyron-xx-shared-1"
  bucket_prefix                   = "thyron-xx-shared-1-777777777777"
  cidr_block                      = "10.70.0.0/16"
}

run "placeholder_country_plans" {
  command = plan
  assert {
    condition     = output.data_plane_settings.THYRON_REGION == "data-region-1" && output.data_plane_settings.THYRON_DEPLOYMENT_CODE == "xx-shared-1"
    error_message = "the overlay settings follow the inputs"
  }
  assert {
    condition     = tolist(output.deployment_registration.data_storage_locations) == tolist(["data-region-1"]) && tolist(output.deployment_registration.backup_locations) == tolist(["backup-region-1"])
    error_message = "data stays in the data region; backups only in the backup region"
  }
}

# The refusals (a region or backup location the profile does not allow, a
# malformed country or deployment code) are the deployment contract's and are
# proved in modules/deployment-contract/tests; Terraform cannot expect a
# failure inside a nested module.
