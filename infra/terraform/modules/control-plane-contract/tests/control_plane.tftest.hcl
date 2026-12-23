# Run with: terraform init -backend=false && terraform test
# Uses only Terraform's built-in provider. Region codes are placeholders.

variables {
  control_plane_regions         = ["region-a", "region-b"]
  control_plane_regions_setting = "region-a,region-b"
  region                        = "region-a"
  writer_region                 = "region-a"
  backup_region                 = "region-b"
}

run "writer_region" {
  command = plan
  assert {
    condition     = output.role == "writer"
    error_message = "the writer region holds the writer"
  }
  assert {
    condition     = output.replica_regions == ["region-b"]
    error_message = "every other region holds a replica"
  }
  assert {
    condition     = output.core_api_settings.CONTROL_PLANE_REGIONS == "region-a,region-b" && output.core_api_settings.THYRON_PLANE == "control"
    error_message = "the overlay settings name the control plane and its regions"
  }
}

run "replica_region" {
  command = plan
  variables {
    region                    = "region-b"
    backup_region             = "region-a"
    writer_database_reference = "writer-of-region-a"
  }
  assert {
    condition     = output.role == "replica"
    error_message = "a region other than the writer's holds a replica"
  }
}

run "three_regions_in_another_order" {
  command = plan
  variables {
    control_plane_regions         = ["region-c", "region-a", "region-b"]
    control_plane_regions_setting = "region-a, region-b, region-c"
    region                        = "region-c"
    writer_region                 = "region-b"
    backup_region                 = "region-a"
    writer_database_reference     = "writer-of-region-b"
  }
  assert {
    condition     = output.replica_regions == ["region-c", "region-a"]
    error_message = "two replicas"
  }
}

run "one_region_is_refused" {
  command = plan
  variables {
    control_plane_regions         = ["region-a"]
    control_plane_regions_setting = "region-a"
    backup_region                 = "region-a"
  }
  expect_failures = [var.control_plane_regions]
}

run "repeated_region_is_refused" {
  command = plan
  variables {
    control_plane_regions         = ["region-a", "region-a"]
    control_plane_regions_setting = "region-a"
  }
  expect_failures = [var.control_plane_regions]
}

run "list_differing_from_the_overlays_is_refused" {
  command = plan
  variables {
    control_plane_regions_setting = "region-a,region-c"
  }
  expect_failures = [var.control_plane_regions_setting]
}

run "region_outside_the_list_is_refused" {
  command = plan
  variables {
    region = "region-c"
  }
  expect_failures = [var.region]
}

run "writer_outside_the_list_is_refused" {
  command = plan
  variables {
    writer_region             = "region-c"
    writer_database_reference = "writer-of-region-c"
  }
  expect_failures = [var.writer_region]
}

run "backup_in_its_own_region_is_refused" {
  command = plan
  variables {
    backup_region = "region-a"
  }
  expect_failures = [var.backup_region]
}

run "backup_outside_the_control_plane_is_refused" {
  command = plan
  variables {
    backup_region = "region-z"
  }
  expect_failures = [var.backup_region]
}

run "replica_without_writer_is_refused" {
  command = plan
  variables {
    region        = "region-b"
    backup_region = "region-a"
  }
  expect_failures = [var.writer_database_reference]
}

run "writer_with_a_source_is_refused" {
  command = plan
  variables {
    writer_database_reference = "writer-of-region-b"
  }
  expect_failures = [var.writer_database_reference]
}
