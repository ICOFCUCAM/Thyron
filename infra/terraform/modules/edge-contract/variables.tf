# Provider-neutral contract of THYRON's edge and DNS routing (M16; design in
# docs/architecture/edge-and-dns-routing.md, rule K20 on the routing file).
#
#   Staff     -> any healthy region of the global control plane. Every
#                control-plane region is an origin, gated by a health check of
#                its API's /health/ready; an unhealthy region leaves the rotation.
#   Customers -> the data plane of their home region, and only it. A customer
#                host name has exactly one origin and no failover: a data plane
#                is never served from another region (ADR-0040). A request that
#                reaches the wrong data plane is answered 421
#                residency.wrong_region with Thyron-Home-Region; the edge passes
#                that answer back unchanged and never retries it elsewhere.

variable "control_plane_regions" {
  description = "CONTROL_PLANE_REGIONS: every region of the global control plane."
  type        = list(string)
  validation {
    condition     = length(var.control_plane_regions) >= 2 && length(distinct(var.control_plane_regions)) == length(var.control_plane_regions)
    error_message = "control_plane_regions must list at least two distinct regions."
  }
}

variable "staff" {
  description = "Staff host names and one origin per control-plane region (keyed by region)."
  type = object({
    hostnames = list(string)
    origins = map(object({
      host              = string
      health_check_host = string
    }))
  })
  validation {
    condition     = length(var.staff.hostnames) > 0
    error_message = "staff.hostnames must name at least one host name."
  }
  validation {
    condition     = toset(keys(var.staff.origins)) == toset(var.control_plane_regions)
    error_message = "staff.origins must have exactly one origin for each region of control_plane_regions: staff reach every healthy control-plane region and no other."
  }
}

variable "data_planes" {
  description = "Customer routing, keyed by deployment code (THYRON_DEPLOYMENT_CODE): the data plane's region, its host names and its one origin."
  type = map(object({
    region    = string
    hostnames = list(string)
    origin = object({
      host              = string
      health_check_host = string
    })
  }))
  validation {
    condition     = alltrue([for code, p in var.data_planes : can(regex("^[a-z0-9][a-z0-9-]{1,62}$", code)) && can(regex("^[a-z0-9][a-z0-9-]{1,40}$", p.region))])
    error_message = "data_planes keys must be deployment codes and each region a region code."
  }
  validation {
    condition     = alltrue([for p in var.data_planes : length(p.hostnames) > 0])
    error_message = "every data plane names at least one host name."
  }
  validation {
    condition     = length(flatten([for p in var.data_planes : p.hostnames])) == length(distinct(flatten([for p in var.data_planes : p.hostnames])))
    error_message = "a customer host name routes to one data plane only: no host name may appear under two data planes."
  }
  validation {
    condition     = length(setintersection(toset(var.staff.hostnames), toset(flatten([for p in var.data_planes : p.hostnames])))) == 0
    error_message = "a host name cannot serve both staff and customers: staff host names route to the control plane only."
  }
  validation {
    condition = alltrue([for h in concat(var.staff.hostnames, flatten([for p in var.data_planes : p.hostnames])) :
    can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,}$", h))])
    error_message = "host names must be lower-case DNS names."
  }
}

variable "health_check" {
  description = "How every origin is checked. The path is the API's readiness endpoint."
  type = object({
    path              = string
    port              = number
    interval_seconds  = number
    failure_threshold = number
  })
  validation {
    condition     = var.health_check.path == "/health/ready"
    error_message = "health_check.path must be /health/ready (the API's readiness probe: it answers only when the database is reachable)."
  }
  validation {
    condition     = var.health_check.port == 443
    error_message = "health checks use HTTPS on port 443."
  }
  validation {
    condition     = contains([10, 30], var.health_check.interval_seconds) && var.health_check.failure_threshold >= 1 && var.health_check.failure_threshold <= 10
    error_message = "health_check.interval_seconds must be 10 or 30 and failure_threshold between 1 and 10."
  }
}

variable "misdirected_requests" {
  description = "What the edge does with a 421 from an origin. Only pass_through is allowed: the caller gets the refusal and its Thyron-Home-Region header unchanged."
  type        = string
  validation {
    condition     = var.misdirected_requests == "pass_through"
    error_message = "misdirected_requests must be pass_through: the edge never retries a 421 on another origin (a tenant is served only in its home region)."
  }
}
