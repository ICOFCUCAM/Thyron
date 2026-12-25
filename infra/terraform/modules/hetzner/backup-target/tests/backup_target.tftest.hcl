# Run with: terraform init -backend=false && terraform test (MinIO mocked).
# Plans only: the buckets are protected from destruction.

mock_provider "minio" {}

variables {
  region           = "hetzner-test-1"
  hetzner_location = "loc1"
  bucket_prefix    = "thyron-test"
  purposes         = ["pgbackrest", "content"]
}

run "private_buckets_and_the_target" {
  command = plan
  assert {
    condition     = alltrue([for b in minio_s3_bucket.this : b.acl == "private" && b.object_locking == false])
    error_message = "the copies' buckets are private"
  }
  assert {
    condition     = output.backup_copy_target.endpoint == "loc1.your-objectstorage.com" && output.backup_copy_target.signing_region == "loc1" && output.backup_copy_target.provider == "hetzner"
    error_message = "the endpoint and signing region are the location's"
  }
  assert {
    condition     = output.backup_copy_target.buckets == { content = "thyron-test-content-copy", pgbackrest = "thyron-test-pgbackrest-copy" }
    error_message = "one bucket per purpose"
  }
}

run "an_unknown_purpose_is_refused" {
  command = plan
  variables {
    purposes = ["evidence"]
  }
  expect_failures = [var.purposes]
}

run "a_location_is_required" {
  command = plan
  variables {
    hetzner_location = ""
  }
  expect_failures = [var.hetzner_location]
}
