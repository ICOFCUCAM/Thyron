# Technical mode shared_cloud on Contabo (M19, D-37): the AWS reference is
# deployments/shared_cloud; this stack meets the same deployment contract.
# With country_code, deployment_code and data_region it is a country's
# THYRON-operated data plane, for a country whose rules allow Contabo; a
# country that does not keeps its data plane in its own data centre (the
# sovereign installation, infra/k8s/overlays/on-premises).

# The placement must be the locations the deployment declares.
resource "terraform_data" "placement" {
  input = {
    region         = var.region
    backup_region  = var.backup_region
    backup_copy    = var.backup_copy_target == null ? "contabo" : var.backup_copy_target.provider
    evidence       = var.evidence_store.location
    contabo_region = var.contabo_region
  }

  lifecycle {
    precondition {
      condition     = contains(var.data_storage_locations, var.region) && contains(var.processing_locations, var.region)
      error_message = "region must be one of data_storage_locations and processing_locations."
    }
    precondition {
      condition     = contains(var.backup_locations, var.backup_region) && var.backup_region != var.region
      error_message = "backup_region must be one of backup_locations and differ from region."
    }
    precondition {
      condition     = (var.backup_object_storage_id == null) != (var.backup_copy_target == null)
      error_message = "give exactly one of backup_object_storage_id (copies at Contabo) and backup_copy_target (copies at a second provider)."
    }
    precondition {
      condition     = var.backup_copy_target == null || try(var.backup_copy_target.region == var.backup_region, false)
      error_message = "backup_copy_target must be the backup region: its region must equal backup_region, one of backup_locations."
    }
    precondition {
      condition     = contains(var.data_storage_locations, var.evidence_store.location)
      error_message = "the evidence store's location must be one of data_storage_locations: evidence is customer data."
    }
  }
}

module "contract" {
  source = "../../modules/deployment-contract"

  technical_mode       = "shared_cloud"
  tenant_id            = null
  licence_id           = null
  global_deployment_id = var.global_deployment_id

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
  source = "../../modules/contabo/data-plane"

  name                     = var.name
  region                   = var.region
  contabo_region           = var.contabo_region
  image_id                 = var.image_id
  ssh_key_secret_ids       = var.ssh_key_secret_ids
  admin_cidrs              = var.admin_cidrs
  period_months            = var.period_months
  k8s_server_product_id    = var.k8s_server_product_id
  k8s_agent_product_id     = var.k8s_agent_product_id
  k8s_agent_count          = var.k8s_agent_count
  k3s_version              = var.k3s_version
  k3s_sha256               = var.k3s_sha256
  public_ingress           = var.public_ingress
  database_product_id      = var.database_product_id
  database_volume_gb       = var.database_volume_gb
  database_host_name       = var.database_host_name
  backup_retention_days    = var.backup_retention_days
  redis_product_id         = var.redis_product_id
  object_storage_id        = var.object_storage_id
  backup_object_storage_id = var.backup_object_storage_id
  backup_copy_target       = var.backup_copy_target
  s3_signing_region        = var.s3_signing_region
  bucket_prefix            = var.bucket_prefix
  evidence_store           = var.evidence_store
}
