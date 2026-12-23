# Run with: terraform init -backend=false && terraform test (Contabo mocked).
# Plans only: the backup buckets are protected from destruction.

mock_provider "contabo" {
  mock_resource "contabo_instance" {
    defaults = { id = "100" }
  }
  mock_data "contabo_object_storage" {
    defaults = { id = "os-a", region = "LOCATION-A", s3_url = "https://storage-a.example.invalid/" }
  }
}

override_data {
  target = data.contabo_object_storage.backup
  values = { id = "os-b", region = "LOCATION-B", s3_url = "https://storage-b.example.invalid" }
}

variables {
  name                     = "thyron-test"
  region                   = "region-a"
  contabo_region           = "LOCATION-A"
  image_id                 = "image-1"
  ssh_key_secret_ids       = [1]
  admin_cidrs              = ["198.51.100.0/28"]
  product_id               = "P3"
  role                     = "writer"
  data_volume_gb           = 100
  object_storage_id        = "os-a"
  backup_object_storage_id = "os-b"
  s3_signing_region        = "signing-region"
  bucket_prefix            = "thyron-test"
}

run "two_repositories_in_two_locations" {
  command = plan
  assert {
    condition     = [for r in output.backup_repositories : r.endpoint] == ["storage-a.example.invalid", "storage-b.example.invalid"]
    error_message = "pgBackRest uses the region's location and the backup location (host names only)"
  }
  assert {
    condition     = output.backup_copy_regions == tolist(["LOCATION-B"]) && output.replicates_from == null
    error_message = "the writer copies its backups to the backup location"
  }
  assert {
    condition     = alltrue([for u in output.user_data : strcontains(u, "archive_command = 'pgbackrest --stanza=thyron archive-push %p'") && strcontains(u, "repo1-retention-full=35")])
    error_message = "continuous archiving for point-in-time recovery, with the retention given"
  }
  assert {
    condition     = contabo_object_storage_bucket.backup["primary"].public_sharing == false && contabo_object_storage_bucket.backup["copy"].public_sharing == false
    error_message = "backup buckets are never shared"
  }
}

run "backups_in_the_same_location_are_refused" {
  command = plan
  override_data {
    target = data.contabo_object_storage.backup
    values = { id = "os-c", region = "LOCATION-A", s3_url = "https://storage-a.example.invalid" }
  }
  expect_failures = [contabo_object_storage_bucket.backup]
}

run "a_replica_needs_an_address" {
  command = plan
  variables {
    role                      = "replica"
    writer_database_reference = "not-an-address"
  }
  expect_failures = [var.writer_database_reference]
}
