variable "name" {
  type = string
}

variable "kms_key_arn" {
  type = string
}

variable "log_retention_days" {
  description = "Application and audit-forwarding log retention."
  type        = number
  default     = 400
}

variable "alert_subscriptions" {
  description = "Alert routes (protocol and endpoint), e.g. the on-call paging service's HTTPS endpoint."
  type = list(object({
    protocol = string
    endpoint = string
  }))
  default = []
  validation {
    condition     = alltrue([for s in var.alert_subscriptions : contains(["https", "email"], s.protocol)])
    error_message = "alert subscriptions use https or email."
  }
}

variable "tags" {
  type    = map(string)
  default = {}
}
