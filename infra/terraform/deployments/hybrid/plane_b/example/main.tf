# Example root for the Plane B side of one hybrid customer, applied by the
# customer in its own account. Copy, replace the placeholders, then:
#   terraform init -backend-config=backend.hcl && terraform plan

locals {
  account_id = "666666666666"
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

module "plane_b" {
  source = "../"
  providers = {
    aws        = aws
    aws.backup = aws.backup
  }

  tenant_id  = "00000000-0000-4000-8000-000000000005"
  licence_id = "00000000-0000-4000-8000-000000000006"

  allowed_data_locations          = ["us-east-1"]
  allowed_processing_locations    = ["us-east-1"]
  allowed_backup_locations        = ["us-west-2"]
  allowed_access_locations        = ["us"]
  allowed_ai_processing_locations = ["us"]

  data_storage_locations  = ["us-east-1"]
  processing_locations    = ["us-east-1"]
  backup_locations        = ["us-west-2"]
  access_locations        = ["us"]
  ai_processing_locations = ["us"]

  key_mode                = "customer_provided"
  customer_key_arn        = "arn:aws:kms:us-east-1:666666666666:key/00000000-0000-0000-0000-000000000000"
  customer_backup_key_arn = "arn:aws:kms:us-west-2:666666666666:key/00000000-0000-0000-0000-000000000000"

  control_plane_account_id   = "333333333333"
  control_plane_service_name = "com.amazonaws.vpce.us-east-1.vpce-svc-00000000000000000"

  name          = "thyron-plane-b"
  bucket_prefix = "thyron-plane-b-666666666666"
  cidr_block    = "10.70.0.0/16"
  tags          = local.tags
}

output "deployment_registration" {
  value = module.plane_b.deployment_registration
}
