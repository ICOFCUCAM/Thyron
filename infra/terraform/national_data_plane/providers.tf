# Both regions come from the inputs; no region is written here.
provider "aws" {
  region              = var.data_region
  allowed_account_ids = [var.account_id]
  assume_role {
    role_arn     = var.deploy_role_arn
    session_name = "thyron-terraform-${var.deployment_code}"
  }
  default_tags {
    tags = local.tags
  }
}

provider "aws" {
  alias               = "backup"
  region              = var.backup_region
  allowed_account_ids = [var.account_id]
  assume_role {
    role_arn     = var.deploy_role_arn
    session_name = "thyron-terraform-${var.deployment_code}"
  }
  default_tags {
    tags = local.tags
  }
}
