# Run with: terraform init -backend=false && terraform test
# Plans only, with Contabo mocked: this proves the contract and placement
# checks and the wiring, not that Contabo accepts them.

mock_provider "contabo" {
  mock_resource "contabo_instance" {
    defaults = { id = "100" }
  }
  mock_data "contabo_object_storage" {
    defaults = { region = "LOCATION-A", s3_url = "https://storage-a.example.invalid" }
  }
}

override_data {
  target = module.data_plane.module.postgres.data.contabo_object_storage.backup
  values = { region = "LOCATION-B", s3_url = "https://storage-b.example.invalid" }
}

override_data {
  target = module.data_plane.module.object_storage.data.contabo_object_storage.backup
  values = { region = "LOCATION-B", s3_url = "https://storage-b.example.invalid" }
}

variables {
  allowed_data_locations       = ["region-a"]
  allowed_processing_locations = ["region-a"]
  allowed_backup_locations     = ["region-b"]
  allowed_access_locations     = ["region-a"]
  data_storage_locations       = ["region-a"]
  processing_locations         = ["region-a"]
  backup_locations             = ["region-b"]
  access_locations             = ["region-a"]

  region                   = "region-a"
  backup_region            = "region-b"
  contabo_region           = "LOCATION-A"
  object_storage_id        = "os-a"
  backup_object_storage_id = "os-b"
  s3_signing_region        = "signing-region"
  evidence_store = {
    bucket           = "thyron-test-evidence"
    region           = "signing-region"
    endpoint         = "https://evidence.example.invalid"
    force_path_style = true
    kms_key_id       = "key-1"
    location         = "region-a"
  }

  name                  = "thyron-test-shared"
  bucket_prefix         = "thyron-test-shared"
  image_id              = "image-1"
  ssh_key_secret_ids    = [1]
  admin_cidrs           = ["198.51.100.0/28"]
  k8s_server_product_id = "P1"
  k8s_agent_product_id  = "P2"
  k3s_version           = "v1.31.4+k3s1"
  k3s_sha256            = "0000000000000000000000000000000000000000000000000000000000000000"
  database_product_id   = "P3"
  database_volume_gb    = 100
  database_host_name    = "db.example.invalid"
  redis_product_id      = "P4"
}

run "registers_the_declared_locations" {
  command = plan
  assert {
    condition     = output.deployment_registration.technical_mode == "shared_cloud" && output.deployment_registration.customer_managed_keys == false
    error_message = "a Contabo data plane is a shared-cloud deployment with THYRON-managed keys"
  }
  assert {
    condition     = output.evidence_store_settings.EVIDENCE_S3_ENDPOINT == "https://evidence.example.invalid" && output.evidence_store_settings.EVIDENCE_S3_FORCE_PATH_STYLE == "true"
    error_message = "the API is pointed at the checked evidence store"
  }
  assert {
    condition     = output.content_bucket == "thyron-test-shared-content"
    error_message = "the content bucket is the deployment's"
  }
}

run "evidence_outside_the_data_locations_is_refused" {
  command = plan
  variables {
    evidence_store = {
      bucket           = "thyron-test-evidence"
      region           = "signing-region"
      endpoint         = "https://evidence.example.invalid"
      force_path_style = true
      location         = "region-z"
    }
  }
  expect_failures = [terraform_data.placement]
}

run "backup_in_the_primary_region_is_refused" {
  command = plan
  variables {
    backup_region = "region-a"
  }
  expect_failures = [terraform_data.placement]
}
