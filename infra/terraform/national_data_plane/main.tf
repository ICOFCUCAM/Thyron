# One country's data plane, THYRON-operated and shared by that country's
# tenants (technical mode shared_cloud, one per country). See infra/README.md
# ("National data plane").
#   terraform init -backend-config=backend.hcl
#   terraform plan -var-file=<country>.tfvars

locals {
  tags = {
    "thyron.io/plane"      = "data"
    "thyron.io/country"    = var.country_code
    "thyron.io/deployment" = var.deployment_code
    "thyron.io/managed-by" = "terraform"
  }
}

module "shared_cloud" {
  source = "../deployments/shared_cloud"
  providers = {
    aws        = aws
    aws.backup = aws.backup
  }

  global_deployment_id = var.global_deployment_id
  country_code         = var.country_code
  deployment_code      = var.deployment_code
  data_region          = var.data_region

  allowed_data_locations          = var.allowed_data_locations
  allowed_processing_locations    = var.allowed_processing_locations
  allowed_backup_locations        = var.allowed_backup_locations
  allowed_access_locations        = var.allowed_access_locations
  allowed_ai_processing_locations = var.allowed_ai_processing_locations

  # The country's data is stored and processed in its data region only, and
  # backed up only to the backup region (the contract checks both lists).
  data_storage_locations  = [var.data_region]
  processing_locations    = [var.data_region]
  backup_locations        = [var.backup_region]
  access_locations        = var.access_locations
  ai_processing_locations = var.ai_processing_locations

  name                    = var.name
  bucket_prefix           = var.bucket_prefix
  cidr_block              = var.cidr_block
  cluster_admin_role_arns = var.cluster_admin_role_arns
  node_min_size           = var.node_min_size
  node_max_size           = var.node_max_size
  high_availability       = true
  database_instance_class = var.database_instance_class
  redis_node_type         = var.redis_node_type
  alert_subscriptions     = var.alert_subscriptions
  tags                    = local.tags
}
