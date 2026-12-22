# Example root for one dedicated-cloud customer, in a THYRON-operated account
# created for that customer. Copy, replace the placeholders, then:
#   terraform init -backend-config=backend.hcl && terraform plan

locals {
  account_id = "444444444444"
  tags       = { "thyron.io/customer" = "example", "thyron.io/managed-by" = "terraform" }
}

provider "aws" {
  region              = "us-east-1"
  allowed_account_ids = [local.account_id]
  assume_role {
    role_arn = "arn:aws:iam::444444444444:role/thyron-terraform-deploy"
  }
  default_tags {
    tags = local.tags
  }
}

provider "aws" {
  alias               = "backup"
  region              = "us-east-2"
  allowed_account_ids = [local.account_id]
  assume_role {
    role_arn = "arn:aws:iam::444444444444:role/thyron-terraform-deploy"
  }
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

  tenant_id  = "00000000-0000-4000-8000-000000000001"
  licence_id = "00000000-0000-4000-8000-000000000002"

  allowed_data_locations          = ["us-east-1"]
  allowed_processing_locations    = ["us-east-1"]
  allowed_backup_locations        = ["us-east-2"]
  allowed_access_locations        = ["us"]
  allowed_ai_processing_locations = ["us"]

  data_storage_locations  = ["us-east-1"]
  processing_locations    = ["us-east-1"]
  backup_locations        = ["us-east-2"]
  access_locations        = ["us"]
  ai_processing_locations = ["us"]

  customer_managed_keys_required = false
  key_mode                       = "vendor_managed"

  name          = "thyron-ded-example"
  bucket_prefix = "thyron-ded-example-444444444444"
  cidr_block    = "10.50.0.0/16"
  tags          = local.tags
}

output "deployment_registration" {
  value = module.deployment.deployment_registration
}
