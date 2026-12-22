variable "name" {
  type = string
}

variable "vpc_id" {
  description = "Plane B (customer private data plane) network."
  type        = string
}

variable "subnet_ids" {
  description = "Plane B application-tier subnets."
  type        = list(string)
}

variable "client_cidrs" {
  description = "Plane B application-tier ranges whose workloads open the connection."
  type        = list(string)
}

variable "service_name" {
  description = "Plane A endpoint service name (output of the link-service module)."
  type        = string
  validation {
    condition     = can(regex("^com\\.amazonaws\\.vpce\\.[a-z0-9-]+\\.vpce-svc-[0-9a-f]+$", var.service_name))
    error_message = "service_name must be a PrivateLink endpoint service name."
  }
}

variable "tags" {
  type    = map(string)
  default = {}
}
