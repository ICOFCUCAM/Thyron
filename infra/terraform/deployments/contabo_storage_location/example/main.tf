# Example root: one Contabo object storage location. Placeholders only; the
# owner chooses the locations. Credentials from CNTB_OAUTH2_* in the environment.
provider "contabo" {}

module "storage" {
  source = "../"

  contabo_region           = "REPLACE-contabo-object-storage-region"
  display_name             = "thyron-location-a"
  total_purchased_space_tb = 1
}

output "object_storage_id" {
  value = module.storage.object_storage_id
}

output "s3_url" {
  value = module.storage.s3_url
}
