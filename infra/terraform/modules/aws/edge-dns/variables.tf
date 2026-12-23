# AWS reference implementation of the edge (Route 53 health checks and
# records). It builds what modules/edge-contract decided; it is a reference,
# not a decision: the owner has not chosen the cloud or DNS provider.

variable "zone_id" {
  description = "Hosted zone that holds the staff and customer host names."
  type        = string
}

variable "health_checks" {
  description = "modules/edge-contract output health_checks."
  type = map(object({
    plane             = string
    region            = string
    deployment_code   = string
    host              = string
    path              = string
    port              = number
    interval_seconds  = number
    failure_threshold = number
  }))
}

variable "staff_routes" {
  description = "modules/edge-contract output staff_routes."
  type = list(object({
    hostname     = string
    region       = string
    origin       = string
    health_check = string
  }))
}

variable "customer_routes" {
  description = "modules/edge-contract output customer_routes."
  type = list(object({
    hostname        = string
    deployment_code = string
    region          = string
    origin          = string
    health_check    = string
  }))
}

variable "staff_routing" {
  description = "latency (nearest healthy region; region codes are AWS region names) or weighted (any healthy region)."
  type        = string
  default     = "latency"
  validation {
    condition     = contains(["latency", "weighted"], var.staff_routing)
    error_message = "staff_routing must be latency or weighted."
  }
}

variable "staff_ttl" {
  description = "Seconds a staff answer may be cached: short, so a failed region leaves quickly."
  type        = number
  default     = 60
}

variable "customer_ttl" {
  type    = number
  default = 300
}

variable "tags" {
  type    = map(string)
  default = {}
}
