variable "name" {
  description = "Link name, e.g. thyron-hybrid-<customer code>."
  type        = string
}

variable "control_plane_vpc_id" {
  description = "Existing THYRON control-plane network (Plane A), for example the shared cloud's."
  type        = string
}

variable "control_plane_subnet_ids" {
  description = "Plane A application-tier subnets."
  type        = list(string)
}

variable "customer_account_id" {
  description = "The customer's Plane B AWS account, the only principal allowed to connect."
  type        = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.customer_account_id))
    error_message = "customer_account_id must be a 12-digit AWS account ID."
  }
}

variable "tags" {
  type    = map(string)
  default = {}
}
