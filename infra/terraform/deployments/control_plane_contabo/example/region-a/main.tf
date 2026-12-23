# Example root for the global control plane on Contabo in region-a. There is
# one root like this per region of CONTROL_PLANE_REGIONS (rules T8 and T11).
# Every value is a placeholder: the owner chooses the regions; region-a and
# region-b stand for them as in infra/k8s/overlays/control-plane-region-a and -b.
# Contabo credentials come from the environment (CNTB_OAUTH2_CLIENT_ID,
# CNTB_OAUTH2_CLIENT_SECRET, CNTB_OAUTH2_USER, CNTB_OAUTH2_PASS), never from a file.
# Copy, replace, then:
#   terraform init -backend-config=backend.hcl && terraform plan

locals {
  regions = ["region-a", "region-b"]
}

provider "contabo" {}

module "control_plane" {
  source = "../../"

  control_plane_regions         = local.regions
  control_plane_regions_setting = "region-a,region-b"
  region                        = "region-a"
  writer_region                 = "region-a"
  backup_region                 = "region-b"
  writer_database_reference     = null # region-a holds the writer

  contabo_region           = "REPLACE-contabo-region-a"
  object_storage_id        = "REPLACE-object-storage-region-a"
  backup_object_storage_id = "REPLACE-object-storage-region-b"
  s3_signing_region        = "REPLACE-s3-signing-region"

  name                  = "thyron-cp-region-a"
  bucket_prefix         = "thyron-cp-region-a"
  image_id              = "REPLACE-ubuntu-24-04-image-id"
  ssh_key_secret_ids    = [1000001]
  admin_cidrs           = ["198.51.100.0/28"]
  peer_cidrs            = [] # second apply: the region-b stack's public_cidrs
  k8s_server_product_id = "REPLACE-product"
  k8s_agent_product_id  = "REPLACE-product"
  k3s_version           = "v1.31.4+k3s1"
  k3s_sha256            = "0000000000000000000000000000000000000000000000000000000000000000"
  database_product_id   = "REPLACE-product"
  database_volume_gb    = 200
  database_host_name    = "db.region-a.control-plane.example.invalid"
}

output "core_api_settings" {
  value = module.control_plane.core_api_settings
}

output "database_reference" {
  value = module.control_plane.database_reference
}

output "public_cidrs" {
  value = module.control_plane.public_cidrs
}

output "data_subnet_cidrs" {
  value = module.control_plane.data_subnet_cidrs
}

output "bootstrap_inventory" {
  value = module.control_plane.bootstrap_inventory
}
