# THYRON staging environment on Contabo (D-37): the shared cloud (multi-tenant)
# on deployments/shared_cloud_contabo. The AWS reference environment is
# environments/staging; an environment uses one of the two, never both.

locals {
  locations = [var.region]
}

module "shared_cloud" {
  source = "../../../deployments/shared_cloud_contabo"

  allowed_data_locations          = local.locations
  allowed_processing_locations    = local.locations
  allowed_backup_locations        = [var.backup_region]
  allowed_access_locations        = local.locations
  allowed_ai_processing_locations = []

  data_storage_locations  = local.locations
  processing_locations    = local.locations
  backup_locations        = [var.backup_region]
  access_locations        = local.locations
  ai_processing_locations = []

  region                   = var.region
  backup_region            = var.backup_region
  contabo_region           = var.contabo_region
  object_storage_id        = var.object_storage_id
  backup_object_storage_id = var.backup_object_storage_id
  s3_signing_region        = var.s3_signing_region
  evidence_store           = var.evidence_store

  name                  = "thyron-staging-shared"
  bucket_prefix         = "thyron-staging-shared"
  image_id              = var.image_id
  ssh_key_secret_ids    = var.ssh_key_secret_ids
  admin_cidrs           = var.admin_cidrs
  k3s_version           = var.k3s_version
  k3s_sha256            = var.k3s_sha256
  k8s_server_product_id = var.k8s_server_product_id
  k8s_agent_product_id  = var.k8s_agent_product_id
  k8s_agent_count       = 3
  database_product_id   = var.database_product_id
  database_volume_gb    = 100
  database_host_name    = var.database_host_name
  redis_product_id      = var.redis_product_id
}
