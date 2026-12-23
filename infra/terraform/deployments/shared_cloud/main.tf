# Technical mode: shared_cloud. See infra/README.md.

data "aws_region" "primary" {}

data "aws_region" "backup" {
  provider = aws.backup
}

data "aws_caller_identity" "current" {}

# The providers' regions must be the locations the deployment declares.
resource "terraform_data" "placement" {
  input = {
    primary = data.aws_region.primary.name
    backup  = data.aws_region.backup.name
  }

  lifecycle {
    precondition {
      condition     = contains(var.data_storage_locations, data.aws_region.primary.name)
      error_message = "the primary region is not one of data_storage_locations."
    }
    precondition {
      condition     = contains(var.processing_locations, data.aws_region.primary.name)
      error_message = "the primary region is not one of processing_locations."
    }
    precondition {
      condition     = contains(var.backup_locations, data.aws_region.backup.name)
      error_message = "the backup region is not one of backup_locations."
    }
  }
}

module "contract" {
  source = "../../modules/deployment-contract"

  technical_mode       = "shared_cloud"
  tenant_id            = null
  licence_id           = null
  global_deployment_id = var.global_deployment_id

  # A national data plane (infra/terraform/national_data_plane) names its
  # country, deployment and data region; THYRON's own environments do not yet.
  country_code    = var.country_code
  deployment_code = var.deployment_code
  data_region     = var.data_region

  allowed_data_locations          = var.allowed_data_locations
  allowed_processing_locations    = var.allowed_processing_locations
  allowed_backup_locations        = var.allowed_backup_locations
  allowed_access_locations        = var.allowed_access_locations
  allowed_ai_processing_locations = var.allowed_ai_processing_locations

  data_storage_locations  = var.data_storage_locations
  processing_locations    = var.processing_locations
  backup_locations        = var.backup_locations
  access_locations        = var.access_locations
  ai_processing_locations = var.ai_processing_locations

  customer_managed_keys_required = false
  customer_key_references        = module.data_plane.customer_key_references
}

module "data_plane" {
  source = "../../modules/aws/data-plane"
  providers = {
    aws        = aws
    aws.backup = aws.backup
  }

  name                    = var.name
  bucket_prefix           = var.bucket_prefix
  cidr_block              = var.cidr_block
  public_ingress          = var.public_ingress
  app_egress              = var.app_egress
  key_mode                = "vendor_managed"
  key_administrator_arns  = var.key_administrator_arns
  cluster_admin_role_arns = var.cluster_admin_role_arns
  kubernetes_version      = var.kubernetes_version
  endpoint_public_access  = var.endpoint_public_access
  public_access_cidrs     = var.public_access_cidrs
  node_instance_types     = var.node_instance_types
  node_min_size           = var.node_min_size
  node_max_size           = var.node_max_size
  high_availability       = var.high_availability
  database_instance_class = var.database_instance_class
  backup_retention_days   = var.backup_retention_days
  backup_locations        = var.backup_locations
  redis_node_type         = var.redis_node_type
  evidence_retention_days = var.evidence_retention_days
  alert_subscriptions     = var.alert_subscriptions
  tags                    = merge(var.tags, { "thyron.io/technical-mode" = "shared_cloud" })
}
