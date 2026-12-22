# THYRON dev environment: the shared cloud (multi-tenant), US-hosted for the
# initial launch (NFR-DRS-04).

locals {
  tags = {
    "thyron.io/environment" = "dev"
    "thyron.io/managed-by"  = "terraform"
  }
}

module "shared_cloud" {
  source = "../../deployments/shared_cloud"
  providers = {
    aws        = aws
    aws.backup = aws.backup
  }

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

  name                    = "thyron-dev-shared"
  bucket_prefix           = "thyron-dev-shared-111111111111"
  cidr_block              = "10.10.0.0/16"
  cluster_admin_role_arns = var.cluster_admin_role_arns
  node_min_size           = 2
  node_max_size           = 4
  high_availability       = false
  database_instance_class = "db.t4g.large"
  redis_node_type         = "cache.t4g.medium"
  alert_subscriptions     = var.alert_subscriptions
  tags                    = local.tags
}
