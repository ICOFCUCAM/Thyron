# Example root for a private (customer-operated) deployment on AWS. The
# customer runs it with its own credentials in its own account; THYRON holds
# no role, key or state here. Copy, replace the placeholders, then:
#   terraform init -backend-config=backend.hcl && terraform plan

locals {
  account_id = "555555555555"
  tags       = { "thyron.io/managed-by" = "terraform" }
}

provider "aws" {
  region              = "us-east-1"
  allowed_account_ids = [local.account_id]
  default_tags {
    tags = local.tags
  }
}

provider "aws" {
  alias               = "backup"
  region              = "us-west-2"
  allowed_account_ids = [local.account_id]
  default_tags {
    tags = local.tags
  }
}

module "deployment" {
  source = "../"
  providers = {
    aws        = aws
    aws.backup = aws.backup
  }

  tenant_id  = "00000000-0000-4000-8000-000000000003"
  licence_id = "00000000-0000-4000-8000-000000000004"

  allowed_data_locations          = ["us-east-1"]
  allowed_processing_locations    = ["us-east-1"]
  allowed_backup_locations        = ["us-west-2"]
  allowed_access_locations        = ["us"]
  allowed_ai_processing_locations = []

  data_storage_locations  = ["us-east-1"]
  processing_locations    = ["us-east-1"]
  backup_locations        = ["us-west-2"]
  access_locations        = ["us"]
  ai_processing_locations = []

  key_mode                = "customer_provided"
  customer_key_arn        = "arn:aws:kms:us-east-1:555555555555:key/00000000-0000-0000-0000-000000000000"
  customer_backup_key_arn = "arn:aws:kms:us-west-2:555555555555:key/00000000-0000-0000-0000-000000000000"

  # THYRON's accounts, from the release kit; none may appear in any role below.
  vendor_account_ids      = ["111111111111", "222222222222", "333333333333"]
  cluster_admin_role_arns = ["arn:aws:iam::555555555555:role/customer-platform-admin"]

  name          = "thyron-private"
  bucket_prefix = "thyron-private-555555555555"
  cidr_block    = "10.60.0.0/16"
  app_egress    = "none"
  tags          = local.tags
}

output "deployment_registration" {
  value = module.deployment.deployment_registration
}
