variable "account_id" {
  description = "AWS account of the staging environment. Each environment has its own account."
  type        = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "account_id must be a 12-digit AWS account ID."
  }
}

variable "deploy_role_arn" {
  description = "Role the release pipeline assumes in the staging account."
  type        = string
}

variable "cluster_admin_role_arns" {
  description = "Just-in-time administrator roles (NFR-SE-09)."
  type        = list(string)
  default     = []
}

variable "alert_subscriptions" {
  type = list(object({
    protocol = string
    endpoint = string
  }))
  default = []
}
