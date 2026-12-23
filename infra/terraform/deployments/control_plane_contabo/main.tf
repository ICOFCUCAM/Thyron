# The global control plane on Contabo, one region per stack (M19, D-37; the
# provider-neutral contract of M16, ADR-0041 decision 1). The AWS reference
# stack is deployments/control_plane; this one meets the same contract.
# Apply the writer region first; each other region then takes the writer's
# database_reference as writer_database_reference. See
# infra/terraform/modules/contabo/README.md and docs/runbooks/contabo/.

module "contract" {
  source = "../../modules/control-plane-contract"

  control_plane_regions         = var.control_plane_regions
  control_plane_regions_setting = var.control_plane_regions_setting
  region                        = var.region
  writer_region                 = var.writer_region
  backup_region                 = var.backup_region
  writer_database_reference     = var.writer_database_reference
}

module "region" {
  source = "../../modules/contabo/control-plane-region"

  name                      = var.name
  region                    = var.region
  backup_region             = var.backup_region
  role                      = module.contract.role
  writer_database_reference = var.writer_database_reference
  contabo_region            = var.contabo_region
  image_id                  = var.image_id
  ssh_key_secret_ids        = var.ssh_key_secret_ids
  admin_cidrs               = var.admin_cidrs
  peer_cidrs                = var.peer_cidrs
  period_months             = var.period_months
  k8s_server_product_id     = var.k8s_server_product_id
  k8s_agent_product_id      = var.k8s_agent_product_id
  k8s_agent_count           = var.k8s_agent_count
  k3s_version               = var.k3s_version
  k3s_sha256                = var.k3s_sha256
  database_product_id       = var.database_product_id
  database_volume_gb        = var.database_volume_gb
  database_host_name        = var.database_host_name
  backup_retention_days     = var.backup_retention_days
  object_storage_id         = var.object_storage_id
  backup_object_storage_id  = var.backup_object_storage_id
  s3_signing_region         = var.s3_signing_region
  bucket_prefix             = var.bucket_prefix
}
