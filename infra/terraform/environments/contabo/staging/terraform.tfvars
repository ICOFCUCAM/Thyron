# Placeholders only. Real values come from the release pipeline's variables.
region                   = "region-a"
backup_region            = "region-b"
contabo_region           = "REPLACE-contabo-region"
object_storage_id        = "REPLACE-object-storage-region-a"
backup_object_storage_id = "REPLACE-object-storage-region-b"
s3_signing_region        = "REPLACE-s3-signing-region"
evidence_store = {
  bucket           = "thyron-staging-shared-evidence"
  region           = "REPLACE-s3-signing-region"
  endpoint         = "https://evidence-store.example.invalid"
  force_path_style = true
  location         = "region-a"
}
image_id              = "REPLACE-ubuntu-24-04-image-id"
ssh_key_secret_ids    = [1000001]
admin_cidrs           = ["198.51.100.0/28"]
k3s_version           = "v1.31.4+k3s1"
k3s_sha256            = "0000000000000000000000000000000000000000000000000000000000000000"
k8s_server_product_id = "REPLACE-product"
k8s_agent_product_id  = "REPLACE-product"
database_product_id   = "REPLACE-product"
redis_product_id      = "REPLACE-product"
database_host_name    = "db.staging.example.invalid"
