# The global control plane, one region per stack (M16; ADR-0040 decision 1).
# Apply the writer region first; each other region then takes the writer's
# database_reference as writer_database_reference. See infra/README.md
# ("Global control plane: Terraform") and docs/runbooks/control-plane-region-down.md.

data "aws_region" "primary" {}

data "aws_region" "backup" {
  provider = aws.backup
}

# The providers' regions must be the regions the contract placed this stack in.
resource "terraform_data" "placement" {
  input = {
    region = data.aws_region.primary.name
    backup = data.aws_region.backup.name
  }

  lifecycle {
    precondition {
      condition     = data.aws_region.primary.name == var.region
      error_message = "the aws provider's region is not this stack's region."
    }
    precondition {
      condition     = data.aws_region.backup.name == var.backup_region
      error_message = "the backup provider's region is not this stack's backup_region."
    }
  }
}

module "contract" {
  source = "../../modules/control-plane-contract"

  control_plane_regions         = var.control_plane_regions
  control_plane_regions_setting = var.control_plane_regions_setting
  region                        = var.region
  writer_region                 = var.writer_region
  backup_region                 = var.backup_region
  writer_database_reference     = var.writer_database_reference
}

# Provider implementation (AWS reference): the module interface is the
# contract's role and the outputs listed in modules/control-plane-contract/README.md.
module "region" {
  source = "../../modules/aws/control-plane-region"
  providers = {
    aws        = aws
    aws.backup = aws.backup
  }

  name                      = var.name
  region                    = var.region
  backup_region             = var.backup_region
  role                      = module.contract.role
  writer_database_reference = var.writer_database_reference
  cidr_block                = var.cidr_block
  key_administrator_arns    = var.key_administrator_arns
  cluster_admin_role_arns   = var.cluster_admin_role_arns
  node_min_size             = var.node_min_size
  node_max_size             = var.node_max_size
  database_instance_class   = var.database_instance_class
  backup_retention_days     = var.backup_retention_days
  alert_subscriptions       = var.alert_subscriptions
  tags                      = merge(var.tags, { "thyron.io/plane" = "control", "thyron.io/region" = var.region })
}
