locals {
  health_checks = merge(
    { for region, o in var.staff.origins : "control-plane-${region}" => {
      plane = "control", region = region, deployment_code = null, host = o.health_check_host
    } },
    { for code, p in var.data_planes : "data-plane-${code}" => {
      plane = "data", region = p.region, deployment_code = code, host = p.origin.health_check_host
    } },
  )

  # Staff: every host name has one record per control-plane region, each gated by that region's check.
  staff_routes = flatten([for h in var.staff.hostnames : [for region, o in var.staff.origins : {
    hostname     = h
    region       = region
    origin       = o.host
    health_check = "control-plane-${region}"
  }]])

  # Customers: every host name has exactly one origin, its home data plane, and no failover.
  customer_routes = flatten([for code, p in var.data_planes : [for h in p.hostnames : {
    hostname        = h
    deployment_code = code
    region          = p.region
    origin          = p.origin.host
    health_check    = "data-plane-${code}"
  }]])
}

resource "terraform_data" "contract" {
  input = {
    staff     = local.staff_routes
    customers = local.customer_routes
  }
}
