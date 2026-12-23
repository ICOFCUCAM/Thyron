# Run with: terraform init -backend=false && terraform test
# Placeholder regions and host names only.

variables {
  control_plane_regions = ["region-a", "region-b"]
  staff = {
    hostnames = ["console.internal.thyron.example.invalid"]
    origins = {
      region-a = { host = "console.region-a.internal.thyron.example.invalid", health_check_host = "api.region-a.internal.thyron.example.invalid" }
      region-b = { host = "console.region-b.internal.thyron.example.invalid", health_check_host = "api.region-b.internal.thyron.example.invalid" }
    }
  }
  data_planes = {
    xx-shared-1 = {
      region    = "data-region-1"
      hostnames = ["app.xx.thyron.example.invalid", "api.xx.thyron.example.invalid"]
      origin    = { host = "ingress.xx-shared-1.thyron.example.invalid", health_check_host = "api.xx.thyron.example.invalid" }
    }
  }
  health_check         = { path = "/health/ready", port = 443, interval_seconds = 30, failure_threshold = 3 }
  misdirected_requests = "pass_through"
}

run "routes" {
  command = plan
  assert {
    condition     = length(output.staff_routes) == 2 && toset([for r in output.staff_routes : r.region]) == toset(["region-a", "region-b"])
    error_message = "the staff host name has one record per control-plane region"
  }
  assert {
    condition     = length(output.customer_routes) == 2 && alltrue([for r in output.customer_routes : r.origin == "ingress.xx-shared-1.thyron.example.invalid" && r.region == "data-region-1"])
    error_message = "every customer host name goes to its home data plane only"
  }
  assert {
    condition     = length(output.health_checks) == 3 && alltrue([for c in output.health_checks : c.path == "/health/ready"])
    error_message = "one readiness check per origin"
  }
}

run "staff_origin_missing_for_a_region_is_refused" {
  command = plan
  variables {
    control_plane_regions = ["region-a", "region-b", "region-c"]
  }
  expect_failures = [var.staff]
}

run "health_path_other_than_readiness_is_refused" {
  command = plan
  variables {
    health_check = { path = "/health/live", port = 443, interval_seconds = 30, failure_threshold = 3 }
  }
  expect_failures = [var.health_check]
}

run "retrying_a_misdirected_request_is_refused" {
  command = plan
  variables {
    misdirected_requests = "retry_other_origin"
  }
  expect_failures = [var.misdirected_requests]
}

run "customer_host_on_two_data_planes_is_refused" {
  command = plan
  variables {
    data_planes = {
      xx-shared-1 = {
        region    = "data-region-1"
        hostnames = ["app.thyron.example.invalid"]
        origin    = { host = "ingress.xx-shared-1.thyron.example.invalid", health_check_host = "api.xx.thyron.example.invalid" }
      }
      yy-shared-1 = {
        region    = "data-region-2"
        hostnames = ["app.thyron.example.invalid"]
        origin    = { host = "ingress.yy-shared-1.thyron.example.invalid", health_check_host = "api.yy.thyron.example.invalid" }
      }
    }
  }
  expect_failures = [var.data_planes]
}

run "staff_host_serving_customers_is_refused" {
  command = plan
  variables {
    staff = {
      hostnames = ["api.xx.thyron.example.invalid"]
      origins = {
        region-a = { host = "console.region-a.internal.thyron.example.invalid", health_check_host = "api.region-a.internal.thyron.example.invalid" }
        region-b = { host = "console.region-b.internal.thyron.example.invalid", health_check_host = "api.region-b.internal.thyron.example.invalid" }
      }
    }
  }
  expect_failures = [var.data_planes]
}
