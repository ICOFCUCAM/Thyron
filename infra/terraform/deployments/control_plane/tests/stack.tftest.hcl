# Run with: terraform init -backend=false && terraform test
# The AWS provider is mocked (no account, no network): this proves how the
# stack wires the writer and the replicas, not that AWS accepts them.

mock_provider "aws" {
  mock_data "aws_region" {
    defaults = { name = "region-a" }
  }
  mock_data "aws_availability_zones" {
    defaults = { names = ["region-a-1", "region-a-2", "region-a-3"] }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "666666666666" }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws" }
  }
}

mock_provider "aws" {
  alias = "backup"
  mock_data "aws_region" {
    defaults = { name = "region-b" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
}

variables {
  control_plane_regions         = ["region-a", "region-b"]
  control_plane_regions_setting = "region-a,region-b"
  region                        = "region-a"
  writer_region                 = "region-a"
  backup_region                 = "region-b"
  name                          = "thyron-cp-region-a"
  cidr_block                    = "10.60.0.0/16"
}

run "writer_region_builds_the_writer_and_copies_its_backups" {
  command = plan
  assert {
    condition     = module.region.database_role == "writer"
    error_message = "region-a holds the writer"
  }
  assert {
    condition     = module.region.backup_copy_regions == ["region-b"]
    error_message = "the writer's backups are copied to the backup region"
  }
  assert {
    condition     = module.region.replicates_from == null
    error_message = "the writer replicates nothing"
  }
  assert {
    condition     = output.core_api_settings.THYRON_REGION == "region-a"
    error_message = "the overlay settings name this region"
  }
}

run "replica_region_builds_a_cross_region_replica" {
  command = plan
  variables {
    writer_region             = "region-b"
    writer_database_reference = "arn:aws:rds:region-b:666666666666:db:thyron-cp-region-b"
  }
  assert {
    condition     = module.region.database_role == "replica"
    error_message = "region-a holds a replica when region-b is the writer"
  }
  assert {
    condition     = module.region.backup_copy_regions == [] && module.region.replicates_from == "arn:aws:rds:region-b:666666666666:db:thyron-cp-region-b"
    error_message = "the replica replicates the writer, and only the writer copies backups"
  }
}

run "provider_in_another_region_is_refused" {
  command = plan
  variables {
    region        = "region-b"
    backup_region = "region-a"
    writer_region = "region-b"
  }
  # The mocked provider is in region-a, the stack is declared for region-b.
  expect_failures = [terraform_data.placement]
}
