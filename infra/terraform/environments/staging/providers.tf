provider "aws" {
  region              = "us-east-1"
  allowed_account_ids = [var.account_id]
  assume_role {
    role_arn     = var.deploy_role_arn
    session_name = "thyron-terraform-staging"
  }
  default_tags {
    tags = local.tags
  }
}

# Backups and replicas (NFR-DR-01: copied to a second region).
provider "aws" {
  alias               = "backup"
  region              = "us-west-2"
  allowed_account_ids = [var.account_id]
  assume_role {
    role_arn     = var.deploy_role_arn
    session_name = "thyron-terraform-staging"
  }
  default_tags {
    tags = local.tags
  }
}
