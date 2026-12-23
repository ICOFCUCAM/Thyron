# Run with: terraform init -backend=false && terraform test
# The AWS provider is mocked: this proves the records the stack asks for.

mock_provider "aws" {}

variables {
  # Placeholder region codes are not AWS region names, which latency routing
  # needs; the weighted policy is tested here, latency only by validate.
  staff_routing = "weighted"
  zone_id       = "Z0000000000000000000"
  routing = {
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
}

run "staff_records_per_region_and_one_record_per_customer_host" {
  command = apply
  assert {
    condition     = length(module.dns.staff_records) == 2
    error_message = "one staff record per control-plane region"
  }
  assert {
    condition     = toset(module.dns.customer_records) == toset(["app.xx.thyron.example.invalid", "api.xx.thyron.example.invalid"])
    error_message = "one customer record per host name"
  }
  assert {
    condition     = length(module.dns.health_check_ids) == 3
    error_message = "one health check per origin"
  }
}
