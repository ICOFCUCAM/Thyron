variable "name" {
  type = string
}

variable "vpc_id" {
  description = "Plane A (THYRON control plane) network."
  type        = string
}

variable "subnet_ids" {
  description = "Plane A application-tier subnets for the internal load balancer."
  type        = list(string)
}

variable "allowed_principal_arns" {
  description = "The customer Plane B account (or role) allowed to create an endpoint to this service. Exactly one customer per service."
  type        = list(string)
  validation {
    condition     = length(var.allowed_principal_arns) == 1 && alltrue([for p in var.allowed_principal_arns : can(regex("^arn:aws[a-z-]*:iam::[0-9]{12}:(root|role/.+)$", p))])
    error_message = "allowed_principal_arns must hold exactly one IAM account root or role ARN (one customer per link service)."
  }
}

variable "target_port" {
  description = "Port of the control-plane gateway that terminates mutual TLS."
  type        = number
  default     = 8443
}

variable "tags" {
  type    = map(string)
  default = {}
}
