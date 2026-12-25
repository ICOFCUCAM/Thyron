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

run "the_copy_at_a_second_provider" {
  command = plan
  variables {
    backup_object_storage_id = null
    backup_copy_target = {
      provider       = "hetzner"
      region         = "hetzner-test-1"
      location       = "loc1"
      endpoint       = "loc1.your-objectstorage.com"
      signing_region = "loc1"
      buckets        = { pgbackrest = "thyron-test-pgbackrest-copy", content = "thyron-test-content-copy" }
    }
  }
  assert {
    condition     = output.backup_repositories[1] == { endpoint = "loc1.your-objectstorage.com", bucket = "thyron-test-pgbackrest-copy", signing_region = "loc1" }
    error_message = "the second repository is the second provider's bucket, signed for its location"
  }
  assert {
    condition     = output.backup_repositories[0].endpoint == "storage-a.example.invalid" && output.backup_copy_regions == tolist(["loc1"]) && output.backup_copy_provider == "hetzner"
    error_message = "the first repository stays in the region's own location"
  }
  assert {
    condition     = keys(contabo_object_storage_bucket.backup) == ["primary"]
    error_message = "no Contabo copy bucket when the copy is at another provider"
  }
  assert {
    condition     = alltrue([for u in output.user_data : strcontains(u, "repo2-s3-endpoint=loc1.your-objectstorage.com") && strcontains(u, "repo2-s3-region=loc1") && strcontains(u, "repo2-cipher-type=aes-256-cbc")])
    error_message = "pgBackRest encrypts the second provider's repository too"
  }
}

run "both_copies_are_refused" {
  command = plan
  variables {
    backup_copy_target = {
      provider       = "hetzner"
      region         = "hetzner-test-1"
      location       = "loc1"
      endpoint       = "loc1.your-objectstorage.com"
      signing_region = "loc1"
      buckets        = { pgbackrest = "thyron-test-pgbackrest-copy" }
    }
  }
  expect_failures = [terraform_data.backup_copy]
}

run "a_copy_target_needs_a_database_bucket" {
  command = plan
  variables {
    backup_object_storage_id = null
    backup_copy_target = {
      provider       = "hetzner"
      region         = "hetzner-test-1"
      location       = "loc1"
      endpoint       = "loc1.your-objectstorage.com"
      signing_region = "loc1"
      buckets        = { content = "thyron-test-content-copy" }
    }
  }
  expect_failures = [terraform_data.backup_copy]
}
