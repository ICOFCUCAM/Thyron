# Example root for the global control plane in region-a. There is one root
# like this per region of CONTROL_PLANE_REGIONS (rule T8). Every value is a
# placeholder: the owner chooses the provider regions (an open decision), and
# region-a and region-b stand for them here as in the Kubernetes overlays
# infra/k8s/overlays/control-plane-region-a and -b. Copy, replace, then:
#   terraform init -backend-config=backend.hcl && terraform plan

locals {
  account_id = "666666666666"
  regions    = ["region-a", "region-b"]
  tags       = { "thyron.io/plane" = "control", "thyron.io/managed-by" = "terraform" }
}

provider "aws" {
  region              = "region-a"
  allowed_account_ids = [local.account_id]
  assume_role {
    role_arn = "arn:aws:iam::666666666666:role/thyron-terraform-deploy"
  }
  default_tags {
    tags = local.tags
  }
}

# Backup copies and the key replica, in another control-plane region.
provider "aws" {
  alias               = "backup"
  region              = "region-b"
  allowed_account_ids = [local.account_id]
  assume_role {
    role_arn = "arn:aws:iam::666666666666:role/thyron-terraform-deploy"
  }
  default_tags {
    tags = local.tags
  }
}

module "control_plane" {
  source = "../../"
  providers = {
    aws        = aws
    aws.backup = aws.backup
  }

  control_plane_regions         = local.regions
  control_plane_regions_setting = "region-a,region-b"
  region                        = "region-a"
  writer_region                 = "region-a"
  backup_region                 = "region-b"
  writer_database_reference     = null # region-a holds the writer

  name       = "thyron-cp-region-a"
  cidr_block = "10.60.0.0/16"
  tags       = local.tags
}

output "core_api_settings" {
  value = module.control_plane.core_api_settings
}

output "database_reference" {
  value = module.control_plane.database_reference
}

output "database_endpoint" {
  value = module.control_plane.database_endpoint
}

output "data_subnet_cidrs" {
  value = module.control_plane.data_subnet_cidrs
}
