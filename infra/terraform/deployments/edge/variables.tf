# The edge's routing comes from one file (routing.yaml in the root that calls
# this stack), which rule K20 also checks against the Kubernetes overlays.

variable "routing" {
  description = "The decoded routing file: control_plane_regions, staff, data_planes, health_check, misdirected_requests."
  type = object({
    control_plane_regions = list(string)
    staff = object({
      hostnames = list(string)
      origins = map(object({
        host              = string
        health_check_host = string
      }))
    })
    data_planes = map(object({
      region    = string
      hostnames = list(string)
      origin = object({
        host              = string
        health_check_host = string
      })
    }))
    health_check = object({
      path              = string
      port              = number
      interval_seconds  = number
      failure_threshold = number
    })
    misdirected_requests = string
  })
}

variable "zone_id" {
  description = "The DNS zone of the host names."
  type        = string
}

variable "tags" {
  type    = map(string)
  default = {}
}

variable "staff_routing" {
  description = "How the AWS reference chooses among healthy control-plane regions: latency or weighted."
  type        = string
  default     = "latency"
}
